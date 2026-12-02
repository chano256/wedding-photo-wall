import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LIMITS } from '@wedding/shared';
import type { DB } from './db';
import type { Logger } from './logger';
import type { Storage } from './storage';
import { errorMessage } from './util';
import { createFfmpegVideoProcessor, InvalidVideoError, type VideoProcessor } from './video/ffmpeg';

/** Match the client duration slack so a phone's "10.03s" clip is not rejected post-upload. */
export const MAX_VIDEO_DURATION_SECONDS = LIMITS.maxVideoSeconds + 0.5;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_POLL_INTERVAL_MS = 1000;

export const webObjectKey = (id: string) => `web/${id}.mp4`;
export const thumbObjectKey = (id: string) => `thumb/${id}.jpg`;

export interface VideoWorkerOptions {
  db: DB;
  storage: Storage;
  logger: Logger;
  processor?: VideoProcessor;
  now?: () => number;
  pollIntervalMs?: number;
  maxAttempts?: number;
  retryDelayMs?: (attempt: number) => number;
  tempDir?: string;
  onError?: (error: unknown, context: Record<string, unknown>) => void;
}

export interface VideoWorker {
  start(): void;
  stop(): Promise<void>;
  runOnce(): Promise<boolean>;
  reclaimStaleJobs(): number;
}

interface ClaimedJob {
  id: number;
  mediaId: string;
  attempts: number;
}

interface MediaRow {
  id: string;
  kind: string;
  status: string;
  is_featured: number;
  raw_key: string;
}

export function createVideoWorker(options: VideoWorkerOptions): VideoWorker {
  const {
    db,
    storage,
    logger,
    processor = createFfmpegVideoProcessor(),
    now = Date.now,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    retryDelayMs = (attempt) => attempt * 5_000,
    tempDir = os.tmpdir(),
    onError,
  } = options;

  let running = false;
  let inFlight = false;
  let loopPromise: Promise<void> | null = null;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeSleep: (() => void) | null = null;

  const waitPoll = () =>
    new Promise<void>((resolve) => {
      if (!running) {
        resolve();
        return;
      }
      wakeSleep = resolve;
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        wakeSleep = null;
        resolve();
      }, pollIntervalMs);
    });

  const reclaimStaleJobs = (): number => {
    const t = now();
    const { requeued, failed } = db.transaction(() => {
      const requeuedRes = db
        .prepare(
          `UPDATE jobs
              SET state = 'queued', run_after = 0, updated_at = ?
            WHERE type = 'process_video' AND state = 'running' AND attempts < ?`,
        )
        .run(t, maxAttempts);
      const failedRes = db
        .prepare(
          `UPDATE jobs
              SET state = 'failed',
                  error = COALESCE(error, 'worker restarted after max attempts'),
                  updated_at = ?
            WHERE type = 'process_video' AND state = 'running' AND attempts >= ?`,
        )
        .run(t, maxAttempts);
      return { requeued: requeuedRes.changes, failed: failedRes.changes };
    })();

    const total = requeued + failed;
    if (total > 0) {
      logger.warn({ requeued, failed }, 'reclaimed stale video processing jobs on startup');
    }
    return total;
  };

  const claimNextJob = (): ClaimedJob | null =>
    db.transaction(() => {
      const t = now();
      const row = db
        .prepare(
          `SELECT id, media_id, attempts
             FROM jobs
            WHERE type = 'process_video' AND state = 'queued' AND run_after <= ?
            ORDER BY run_after ASC, id ASC
            LIMIT 1`,
        )
        .get(t) as { id: number; media_id: string; attempts: number } | undefined;

      if (!row) return null;

      const updated = db
        .prepare(
          `UPDATE jobs
              SET state = 'running', attempts = attempts + 1, updated_at = ?
            WHERE id = ? AND state = 'queued'`,
        )
        .run(t, row.id);

      if (updated.changes !== 1) return null;
      return { id: row.id, mediaId: row.media_id, attempts: row.attempts + 1 };
    })();

  const processJob = async (job: ClaimedJob) => {
    const media = db
      .prepare('SELECT id, kind, status, is_featured, raw_key FROM media WHERE id = ?')
      .get(job.mediaId) as MediaRow | undefined;

    if (!media || media.status !== 'processing') {
      db.prepare("UPDATE jobs SET state = 'done', error = NULL, updated_at = ? WHERE id = ?").run(now(), job.id);
      return;
    }

    const workDir = await fs.mkdtemp(path.join(tempDir, 'wedding-video-'));
    try {
      const ext = path.extname(media.raw_key) || '.mp4';
      const rawPath = path.join(workDir, `raw${ext}`);
      const webPath = path.join(workDir, 'web.mp4');
      const thumbPath = path.join(workDir, 'thumb.jpg');

      await storage.downloadToFile(media.raw_key, rawPath);

      const probe = await processor.probe(rawPath);
      if (probe.durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
        throw new InvalidVideoError(
          'too_long',
          `video duration ${probe.durationSeconds.toFixed(2)}s exceeds ${MAX_VIDEO_DURATION_SECONDS}s`,
        );
      }
      if (!Number.isFinite(probe.width) || probe.width <= 0 || !Number.isFinite(probe.height) || probe.height <= 0) {
        throw new InvalidVideoError('invalid_dimensions', 'invalid video dimensions');
      }

      const transcoded = await processor.transcode(rawPath, webPath);
      const seekSeconds = Math.min(0.5, probe.durationSeconds / 2);
      await processor.extractThumbnail(webPath, thumbPath, seekSeconds);

      const webKey = webObjectKey(media.id);
      const thumbKey = thumbObjectKey(media.id);
      const [webBytes, thumbBytes] = await Promise.all([fs.readFile(webPath), fs.readFile(thumbPath)]);
      await storage.putObject(webKey, webBytes, 'video/mp4');
      await storage.putObject(thumbKey, thumbBytes, 'image/jpeg');

      const finishedAt = now();
      const nextStatus = media.is_featured === 1 ? 'approved' : 'pending';
      const approvedAt = nextStatus === 'approved' ? finishedAt : null;
      const durationMs = Math.round(probe.durationSeconds * 1000);

      db.transaction(() => {
        db.prepare(
          `UPDATE media
              SET status = ?,
                  web_key = ?,
                  thumb_key = ?,
                  width = ?,
                  height = ?,
                  duration_ms = ?,
                  approved_at = COALESCE(approved_at, ?)
            WHERE id = ? AND status = 'processing'`,
        ).run(nextStatus, webKey, thumbKey, transcoded.width, transcoded.height, durationMs, approvedAt, media.id);

        db.prepare("UPDATE jobs SET state = 'done', error = NULL, updated_at = ? WHERE id = ?").run(
          finishedAt,
          job.id,
        );
      })();

      logger.info(
        {
          jobId: job.id,
          mediaId: media.id,
          status: nextStatus,
          durationMs,
          width: transcoded.width,
          height: transcoded.height,
        },
        'video processed',
      );
    } catch (error) {
      if (error instanceof InvalidVideoError) {
        try {
          await storage.remove(media.raw_key);
        } catch (removeError) {
          logger.warn(
            { jobId: job.id, mediaId: media.id, error: errorMessage(removeError) },
            'could not delete rejected video object',
          );
        }
        const finishedAt = now();
        const reasonText = `rejected: ${error.reason}: ${error.message}`;
        db.transaction(() => {
          db.prepare("UPDATE media SET status = 'rejected' WHERE id = ? AND status = 'processing'").run(media.id);
          db.prepare("UPDATE jobs SET state = 'done', error = ?, updated_at = ? WHERE id = ?").run(
            reasonText,
            finishedAt,
            job.id,
          );
        })();
        logger.warn({ jobId: job.id, mediaId: media.id, reason: error.reason }, 'video rejected');
        return;
      }

      const msg = errorMessage(error);
      const t = now();
      if (job.attempts < maxAttempts) {
        const runAfter = t + retryDelayMs(job.attempts);
        db.prepare("UPDATE jobs SET state = 'queued', error = ?, run_after = ?, updated_at = ? WHERE id = ?").run(
          msg,
          runAfter,
          t,
          job.id,
        );
        logger.warn(
          { jobId: job.id, mediaId: media.id, attempt: job.attempts, maxAttempts, error: msg },
          'video job failed; will retry',
        );
      } else {
        db.prepare("UPDATE jobs SET state = 'failed', error = ?, updated_at = ? WHERE id = ?").run(msg, t, job.id);
        logger.error(
          { jobId: job.id, mediaId: media.id, attempt: job.attempts, error: msg },
          'video job failed permanently',
        );
        onError?.(error, { jobId: job.id, mediaId: media.id, attempts: job.attempts });
      }
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch((cleanupError) => {
        logger.warn({ workDir, error: errorMessage(cleanupError) }, 'failed to clean video temp dir');
      });
    }
  };

  const runOnce = async (): Promise<boolean> => {
    if (inFlight) return false;
    inFlight = true;
    try {
      const job = claimNextJob();
      if (!job) return false;
      await processJob(job);
      return true;
    } finally {
      inFlight = false;
    }
  };

  return {
    reclaimStaleJobs,
    runOnce,

    start() {
      if (running) return;
      running = true;
      reclaimStaleJobs();
      loopPromise = (async () => {
        while (running) {
          try {
            const worked = await runOnce();
            if (!running) break;
            if (!worked) await waitPoll();
          } catch (error) {
            logger.error({ error: errorMessage(error) }, 'unexpected error in video worker loop');
            onError?.(error, { source: 'video_worker_loop' });
            if (!running) break;
            await waitPoll();
          }
        }
      })();
    },

    async stop() {
      running = false;
      if (sleepTimer) {
        clearTimeout(sleepTimer);
        sleepTimer = null;
      }
      wakeSleep?.();
      wakeSleep = null;
      if (loopPromise) {
        await loopPromise;
        loopPromise = null;
      }
    },
  };
}
