import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { newMediaId } from '../src/ids';
import { createLogger } from '../src/logger';
import { seedTables } from '../src/tables';
import {
  buildThumbnailArgs,
  buildTranscodeArgs,
  classifyProbeError,
  InvalidVideoError,
  parseProbeOutput,
  type ProbeResult,
  type TranscodeResult,
  type VideoProcessor,
} from '../src/video/ffmpeg';
import { createVideoWorker, MAX_VIDEO_DURATION_SECONDS } from '../src/worker';
import { freshDb } from './helpers';
import { MemoryStorage, SAMPLE_BYTES } from './memory-storage';

const T0 = 1_800_000_000_000;
const logger = createLogger('silent');

describe('ffmpeg probe & command builders', () => {
  it('parses a standard MP4 stream', () => {
    const stdout = JSON.stringify({
      format: { duration: '6.42' },
      streams: [
        { codec_type: 'audio', duration: '6.40' },
        { codec_type: 'video', width: 1920, height: 1080 },
      ],
    });
    expect(parseProbeOutput(stdout)).toEqual({ durationSeconds: 6.42, width: 1920, height: 1080 });
  });

  it('swaps dimensions for rotated iPhone MOV clips (side_data_list or tags.rotate)', () => {
    const sideData = JSON.stringify({
      format: { duration: '4.5' },
      streams: [
        {
          codec_type: 'video',
          width: 1920,
          height: 1080,
          side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }],
        },
      ],
    });
    expect(parseProbeOutput(sideData)).toEqual({ durationSeconds: 4.5, width: 1080, height: 1920 });

    const tagRotate = JSON.stringify({
      format: { duration: '3.2' },
      streams: [{ codec_type: 'video', width: 1280, height: 720, tags: { rotate: '270' } }],
    });
    expect(parseProbeOutput(tagRotate)).toEqual({ durationSeconds: 3.2, width: 720, height: 1280 });
  });

  it('reads WebM tag DURATION and skips attached_pic cover streams', () => {
    const stdout = JSON.stringify({
      streams: [
        { codec_type: 'video', width: 600, height: 600, disposition: { attached_pic: 1 } },
        { codec_type: 'video', width: 1280, height: 720, tags: { DURATION: '00:00:08.250000000' } },
      ],
    });
    expect(parseProbeOutput(stdout)).toEqual({ durationSeconds: 8.25, width: 1280, height: 720 });
  });

  it('throws InvalidVideoError on corrupt JSON, missing video stream, invalid dimensions, or missing duration', () => {
    expect(() => parseProbeOutput('not json')).toThrowError(InvalidVideoError);
    expect(() => parseProbeOutput(JSON.stringify({ streams: [{ codec_type: 'audio' }], format: { duration: '5' } }))).toThrowError(
      new InvalidVideoError('no_video_stream', 'File contains no video stream'),
    );
    expect(() =>
      parseProbeOutput(JSON.stringify({ format: { duration: '5' }, streams: [{ codec_type: 'video', width: 0, height: 720 }] })),
    ).toThrowError(InvalidVideoError);
    expect(() =>
      parseProbeOutput(JSON.stringify({ streams: [{ codec_type: 'video', width: 1280, height: 720 }] })),
    ).toThrowError(InvalidVideoError);
  });

  it('classifies missing binary or killed process as transient Error, and non-zero exit as InvalidVideoError', () => {
    const enoent = Object.assign(new Error('spawn ffprobe ENOENT'), { code: 'ENOENT' });
    expect(classifyProbeError(enoent)).not.toBeInstanceOf(InvalidVideoError);

    const killed = Object.assign(new Error('timeout'), { killed: true, signal: 'SIGKILL' });
    expect(classifyProbeError(killed)).not.toBeInstanceOf(InvalidVideoError);

    const badFile = Object.assign(new Error('Command failed'), { code: 1, stderr: 'Invalid data found when processing input\nmore' });
    const classified = classifyProbeError(badFile);
    expect(classified).toBeInstanceOf(InvalidVideoError);
    expect(classified.message).toContain('Invalid data found');
  });

  it('builds H.264 720p faststart muted transcode args and thumbnail args', () => {
    const transcode = buildTranscodeArgs('/tmp/in.mov', '/tmp/out.mp4');
    expect(transcode).toContain('libx264');
    expect(transcode).toContain('yuv420p');
    expect(transcode).toContain('+faststart');
    expect(transcode).toContain('-an');
    expect(transcode).toContain("scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2");
    expect(transcode.at(-1)).toBe('/tmp/out.mp4');

    const thumb = buildThumbnailArgs('/tmp/out.mp4', '/tmp/thumb.jpg', 0.5);
    expect(thumb).toContain('-ss');
    expect(thumb).toContain('0.500');
    expect(thumb).toContain('-frames:v');
    expect(thumb).toContain('1');
    expect(thumb.at(-1)).toBe('/tmp/thumb.jpg');
  });
});

describe('createVideoWorker', () => {
  const tempRoots: string[] = [];

  afterEach(async () => {
    for (const dir of tempRoots.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function setup(processor: VideoProcessor) {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wedding-worker-test-'));
    tempRoots.push(tempDir);
    const db = freshDb();
    const storage = new MemoryStorage();
    const clock = { now: T0 };
    const tableId = seedTables(db, { count: 1 }).created[0]!.id;

    function enqueueVideo(opts: { featured?: boolean; contentType?: string; ext?: string; bytes?: Uint8Array; state?: string; attempts?: number } = {}) {
      const id = newMediaId(clock.now);
      const ext = opts.ext ?? 'mp4';
      const rawKey = `raw/${id}.${ext}`;
      const featured = opts.featured ? 1 : 0;
      db.prepare(
        `INSERT INTO media (id, seating_table_id, device_id, kind, status, is_featured, content_type, raw_key, size_bytes, created_at)
         VALUES (?, ?, ?, 'video', 'processing', ?, ?, ?, ?, ?)`,
      ).run(
        id,
        featured ? null : tableId,
        featured ? null : 'dev-1',
        featured,
        opts.contentType ?? 'video/mp4',
        rawKey,
        (opts.bytes ?? SAMPLE_BYTES.mp4).length,
        clock.now,
      );
      const jobRes = db
        .prepare("INSERT INTO jobs (media_id, type, state, attempts, created_at, updated_at) VALUES (?, 'process_video', ?, ?, ?, ?)")
        .run(id, opts.state ?? 'queued', opts.attempts ?? 0, clock.now, clock.now);
      storage.objects.set(rawKey, {
        body: opts.bytes ?? SAMPLE_BYTES.mp4,
        contentType: opts.contentType ?? 'video/mp4',
      });
      return { id, rawKey, jobId: Number(jobRes.lastInsertRowid) };
    }

    const mediaRow = (id: string) =>
      db
        .prepare('SELECT status, raw_key, web_key, thumb_key, width, height, duration_ms, approved_at FROM media WHERE id = ?')
        .get(id) as {
        status: string;
        raw_key: string;
        web_key: string | null;
        thumb_key: string | null;
        width: number | null;
        height: number | null;
        duration_ms: number | null;
        approved_at: number | null;
      };

    const jobRow = (jobId: number) =>
      db.prepare('SELECT state, attempts, error, run_after FROM jobs WHERE id = ?').get(jobId) as {
        state: string;
        attempts: number;
        error: string | null;
        run_after: number;
      };

    const worker = createVideoWorker({
      db,
      storage,
      logger,
      processor,
      now: () => clock.now,
      tempDir,
      pollIntervalMs: 20,
      retryDelayMs: (attempt) => attempt * 1000,
    });

    return { db, storage, clock, tempDir, worker, enqueueVideo, mediaRow, jobRow };
  }

  function makeFakeProcessor(overrides: Partial<{
    probe: (inputPath: string) => Promise<ProbeResult>;
    transcode: (inputPath: string, outputPath: string) => Promise<TranscodeResult>;
    extractThumbnail: (inputPath: string, outputPath: string, seekSeconds: number) => Promise<void>;
  }> = {}): VideoProcessor {
    return {
      probe:
        overrides.probe ??
        (async () => ({
          durationSeconds: 6.5,
          width: 1920,
          height: 1080,
        })),
      transcode:
        overrides.transcode ??
        (async (_inputPath, outputPath) => {
          await fs.writeFile(outputPath, SAMPLE_BYTES.mp4);
          return { width: 1280, height: 720 };
        }),
      extractThumbnail:
        overrides.extractThumbnail ??
        (async (_inputPath, outputPath) => {
          await fs.writeFile(outputPath, SAMPLE_BYTES.jpeg);
        }),
    };
  }

  it('transcodes a valid guest video, uploads web & thumb files, marks pending, and cleans temp files', async () => {
    const t = await setup(makeFakeProcessor());
    const { id, rawKey, jobId } = t.enqueueVideo({ ext: 'mov', contentType: 'video/quicktime', bytes: SAMPLE_BYTES.mov });

    t.clock.now += 1500;
    const worked = await t.worker.runOnce();
    expect(worked).toBe(true);

    expect(t.mediaRow(id)).toEqual({
      status: 'pending',
      raw_key: rawKey,
      web_key: `web/${id}.mp4`,
      thumb_key: `thumb/${id}.jpg`,
      width: 1280,
      height: 720,
      duration_ms: 6500,
      approved_at: null,
    });
    expect(t.jobRow(jobId)).toEqual({ state: 'done', attempts: 1, error: null, run_after: 0 });
    expect(t.storage.objects.get(`web/${id}.mp4`)?.contentType).toBe('video/mp4');
    expect(t.storage.objects.get(`thumb/${id}.jpg`)?.contentType).toBe('image/jpeg');
    expect(t.storage.objects.has(rawKey)).toBe(true);
    expect(await fs.readdir(t.tempDir)).toEqual([]);
  });

  it('transitions valid featured videos straight to approved with approved_at set', async () => {
    const t = await setup(makeFakeProcessor());
    const { id, jobId } = t.enqueueVideo({ featured: true });

    t.clock.now += 2000;
    await t.worker.runOnce();

    expect(t.mediaRow(id)).toMatchObject({
      status: 'approved',
      web_key: `web/${id}.mp4`,
      thumb_key: `thumb/${id}.jpg`,
      approved_at: T0 + 2000,
    });
    expect(t.jobRow(jobId).state).toBe('done');
  });

  it('accepts borderline 10.4s clips and rejects clips over 10.5s while deleting raw_key', async () => {
    const durations = [10.4, MAX_VIDEO_DURATION_SECONDS + 0.1, 15];
    let idx = 0;
    let transcodeCalls = 0;
    const t = await setup(
      makeFakeProcessor({
        probe: async () => ({ durationSeconds: durations[idx++]!, width: 1080, height: 1920 }),
        transcode: async (_in, out) => {
          transcodeCalls += 1;
          await fs.writeFile(out, SAMPLE_BYTES.mp4);
          return { width: 406, height: 720 };
        },
      }),
    );

    const ok = t.enqueueVideo();
    await t.worker.runOnce();
    expect(t.mediaRow(ok.id).status).toBe('pending');
    expect(t.mediaRow(ok.id).duration_ms).toBe(10400);
    expect(transcodeCalls).toBe(1);

    for (const _over of [1, 2]) {
      const over = t.enqueueVideo();
      await t.worker.runOnce();
      expect(t.mediaRow(over.id).status).toBe('rejected');
      expect(t.mediaRow(over.id).web_key).toBeNull();
      expect(t.mediaRow(over.id).thumb_key).toBeNull();
      expect(t.jobRow(over.jobId).state).toBe('done');
      expect(t.jobRow(over.jobId).error).toContain('too_long');
      expect(t.storage.objects.has(over.rawKey)).toBe(false);
      expect(t.storage.objects.has(`web/${over.id}.mp4`)).toBe(false);
      expect(t.storage.objects.has(`thumb/${over.id}.jpg`)).toBe(false);
    }
    expect(transcodeCalls).toBe(1);
    expect(await fs.readdir(t.tempDir)).toEqual([]);
  });

  it('rejects corrupt files on InvalidVideoError, deletes raw_key, marks job done, and cleans temp dir', async () => {
    const t = await setup(
      makeFakeProcessor({
        probe: async () => {
          throw new InvalidVideoError('corrupt', 'moov atom not found');
        },
      }),
    );
    const { id, rawKey, jobId } = t.enqueueVideo();

    await t.worker.runOnce();

    expect(t.mediaRow(id).status).toBe('rejected');
    expect(t.jobRow(jobId)).toMatchObject({ state: 'done', attempts: 1 });
    expect(t.jobRow(jobId).error).toContain('corrupt');
    expect(t.storage.objects.has(rawKey)).toBe(false);
    expect(await fs.readdir(t.tempDir)).toEqual([]);
  });

  it('retries transient errors with backoff and marks failed after 3 attempts without deleting raw_key', async () => {
    const t = await setup(makeFakeProcessor());
    const { id, rawKey, jobId } = t.enqueueVideo();

    t.storage.failDownload = true;
    await t.worker.runOnce();
    expect(t.jobRow(jobId)).toMatchObject({ state: 'queued', attempts: 1, run_after: T0 + 1000 });
    expect(t.mediaRow(id).status).toBe('processing');

    // Too early for retry backoff
    expect(await t.worker.runOnce()).toBe(false);

    // Attempt 2 fails
    t.clock.now += 1000;
    await t.worker.runOnce();
    expect(t.jobRow(jobId)).toMatchObject({ state: 'queued', attempts: 2, run_after: T0 + 1000 + 2000 });

    // Attempt 3 succeeds when storage recovers
    t.clock.now += 2000;
    t.storage.failDownload = false;
    await t.worker.runOnce();
    expect(t.jobRow(jobId)).toMatchObject({ state: 'done', attempts: 3, error: null });
    expect(t.mediaRow(id).status).toBe('pending');

    // Separate job that fails all 3 attempts ends in failed and preserves rawKey
    const perm = t.enqueueVideo();
    t.storage.failPut = true;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await t.worker.runOnce();
      t.clock.now += attempt * 1000;
    }
    expect(t.jobRow(perm.jobId)).toMatchObject({ state: 'failed', attempts: 3 });
    expect(t.mediaRow(perm.id).status).toBe('processing');
    expect(t.storage.objects.has(perm.rawKey)).toBe(true);
    expect(await fs.readdir(t.tempDir)).toEqual([]);
    void rawKey;
  });

  it('reclaims stale running jobs on startup and enforces concurrency = 1 with clean stop()', async () => {
    let active = 0;
    let maxActive = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstSeen = false;

    const t = await setup(
      makeFakeProcessor({
        transcode: async (_in, out) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          if (!firstSeen) {
            firstSeen = true;
            await firstGate;
          }
          await fs.writeFile(out, SAMPLE_BYTES.mp4);
          active -= 1;
          return { width: 1280, height: 720 };
        },
      }),
    );

    const stale = t.enqueueVideo({ state: 'running', attempts: 1 });
    const exhausted = t.enqueueVideo({ state: 'running', attempts: 3 });
    const second = t.enqueueVideo();

    t.worker.start();
    // Wait until the first reclaimed job enters transcode
    while (!firstSeen) await new Promise((r) => setTimeout(r, 5));

    // Concurrent manual runOnce must be a no-op while active
    expect(await t.worker.runOnce()).toBe(false);
    expect(t.jobRow(exhausted.jobId).state).toBe('failed');

    const stopping = t.worker.stop();
    releaseFirst();
    await stopping;

    expect(maxActive).toBe(1);
    expect(t.jobRow(stale.jobId).state).toBe('done');
    expect(t.mediaRow(stale.id).status).toBe('pending');
    // Second job remained queued because stop() was requested while the first ran
    expect(t.jobRow(second.jobId).state).toBe('queued');
  });
});
