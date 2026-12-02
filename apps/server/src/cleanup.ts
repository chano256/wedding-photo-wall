import type { DB } from './db';
import type { Logger } from './logger';
import type { Storage } from './storage';
import { errorMessage } from './util';

export const DEFAULT_STALE_UPLOAD_MS = 30 * 60_000;
export const DEFAULT_CLEANUP_INTERVAL_MS = 5 * 60_000;
export const DEFAULT_CLEANUP_BATCH_SIZE = 100;

export interface StaleUploadCleanupOptions {
  db: DB;
  storage: Pick<Storage, 'remove'>;
  logger: Logger;
  now?: () => number;
  staleAfterMs?: number;
  intervalMs?: number;
  batchSize?: number;
  onError?: (error: unknown) => void;
}

export interface StaleUploadCleanupResult {
  expired: number;
  failed: number;
}

export interface StaleUploadCleanup {
  start(): void;
  stop(): Promise<void>;
  runOnce(): Promise<StaleUploadCleanupResult>;
}

/**
 * Periodically expires abandoned `uploading` rows (e.g. guest closed tab mid-upload)
 * and deletes their orphaned raw objects from storage.
 */
export function createStaleUploadCleanup(options: StaleUploadCleanupOptions): StaleUploadCleanup {
  const {
    db,
    storage,
    logger,
    now = Date.now,
    staleAfterMs = DEFAULT_STALE_UPLOAD_MS,
    intervalMs = DEFAULT_CLEANUP_INTERVAL_MS,
    batchSize = DEFAULT_CLEANUP_BATCH_SIZE,
    onError,
  } = options;

  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeRun: Promise<StaleUploadCleanupResult> | null = null;

  const execute = async (): Promise<StaleUploadCleanupResult> => {
    const cutoff = now() - staleAfterMs;
    const staleRows = db
      .prepare(
        `SELECT id, raw_key
           FROM media
          WHERE status = 'uploading' AND created_at < ?
          ORDER BY created_at ASC
          LIMIT ?`,
      )
      .all(cutoff, batchSize) as { id: string; raw_key: string }[];

    if (staleRows.length === 0) return { expired: 0, failed: 0 };

    const claimStmt = db.prepare("UPDATE media SET status = 'rejected' WHERE id = ? AND status = 'uploading'");
    const rollbackStmt = db.prepare("UPDATE media SET status = 'uploading' WHERE id = ? AND status = 'rejected'");

    let expired = 0;
    let failed = 0;

    for (const row of staleRows) {
      // Atomically claim the row first so a concurrent /complete never loses its file.
      const claimed = claimStmt.run(row.id);
      if (claimed.changes !== 1) continue;

      try {
        await storage.remove(row.raw_key);
        expired += 1;
      } catch (error) {
        rollbackStmt.run(row.id);
        failed += 1;
        logger.warn(
          { mediaId: row.id, rawKey: row.raw_key, error: errorMessage(error) },
          'failed to delete stale upload object; rolled back status for retry',
        );
      }
    }

    if (expired > 0) {
      logger.info({ expired, staleAfterMs }, 'expired stale uploading rows');
    }
    if (failed > 0) {
      logger.warn({ failed }, 'stale upload cleanup had storage failures');
    }
    return { expired, failed };
  };

  const runOnce = async (): Promise<StaleUploadCleanupResult> => {
    if (activeRun) return { expired: 0, failed: 0 };
    const promise = execute().catch((error) => {
      logger.error({ error: errorMessage(error) }, 'stale upload cleanup failed');
      onError?.(error);
      return { expired: 0, failed: 0 };
    });
    activeRun = promise;
    try {
      return await promise;
    } finally {
      activeRun = null;
    }
  };

  const scheduleNext = () => {
    if (!running || intervalMs <= 0) return;
    timer = setTimeout(() => {
      timer = null;
      void runOnce().finally(() => {
        if (running) scheduleNext();
      });
    }, intervalMs);
    timer.unref?.();
  };

  return {
    runOnce,

    start() {
      if (running || intervalMs <= 0) return;
      running = true;
      void runOnce().finally(() => {
        if (running) scheduleNext();
      });
    },

    async stop() {
      running = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (activeRun) {
        await activeRun;
      }
    },
  };
}
