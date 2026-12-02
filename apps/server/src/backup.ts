import fs from 'node:fs/promises';
import path from 'node:path';
import type { DB } from './db';
import type { Logger } from './logger';
import type { Storage } from './storage';
import { errorMessage } from './util';

export const DEFAULT_BACKUP_INTERVAL_MS = 5 * 60_000;
export const DEFAULT_BACKUP_RETENTION_COUNT = 12;
export const BACKUP_FILE_PATTERN = /^wedding-\d{8}-\d{6}(?:-\d+)?\.db$/;

export interface BackupResult {
  localPath: string;
  bytes: number;
  pruned: number;
  s3Keys: string[];
  s3Error?: string;
}

export interface DatabaseBackupOptions {
  db: DB;
  storage?: Pick<Storage, 'putObject'>;
  logger: Logger;
  backupDir: string;
  intervalMs?: number;
  retentionCount?: number;
  uploadToS3?: boolean;
  now?: () => number;
  onError?: (error: unknown) => void;
}

export interface DatabaseBackup {
  start(): void;
  stop(): Promise<void>;
  runOnce(): Promise<BackupResult | null>;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Format epoch milliseconds as `YYYYMMDD-HHmmss` in UTC. */
export function formatBackupTimestamp(ms: number): string {
  const d = new Date(ms);
  return (
    `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}-` +
    `${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`
  );
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Periodically creates consistent SQLite online `.backup()` snapshots on local disk, prunes
 * old snapshots beyond `retentionCount`, and optionally mirrors them to object storage.
 */
export function createDatabaseBackup(options: DatabaseBackupOptions): DatabaseBackup {
  const {
    db,
    storage,
    logger,
    backupDir,
    intervalMs = DEFAULT_BACKUP_INTERVAL_MS,
    retentionCount = DEFAULT_BACKUP_RETENTION_COUNT,
    uploadToS3 = false,
    now = Date.now,
    onError,
  } = options;

  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeRun: Promise<BackupResult | null> | null = null;

  const execute = async (): Promise<BackupResult> => {
    await fs.mkdir(backupDir, { recursive: true });

    const t = now();
    const stamp = formatBackupTimestamp(t);
    let filename = `wedding-${stamp}.db`;
    if (await fileExists(path.join(backupDir, filename))) {
      filename = `wedding-${stamp}-${t}.db`;
    }

    const finalPath = path.join(backupDir, filename);
    const tmpPath = path.join(backupDir, `.${filename}.tmp`);

    try {
      await db.backup(tmpPath);
      await fs.rename(tmpPath, finalPath);
    } catch (error) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }

    const stat = await fs.stat(finalPath);
    const entries = await fs.readdir(backupDir);
    const matching = entries
      .filter((name) => BACKUP_FILE_PATTERN.test(name))
      // Strip `.db` before comparing so `...-123` sorts newer than `...` (`.` > `-` in ASCII).
      .sort((a, b) => b.slice(0, -3).localeCompare(a.slice(0, -3)));

    const toDelete = matching.slice(Math.max(1, retentionCount));
    let pruned = 0;
    for (const oldFile of toDelete) {
      await fs.rm(path.join(backupDir, oldFile), { force: true }).catch(() => undefined);
      pruned += 1;
    }

    const s3Keys: string[] = [];
    let s3Error: string | undefined;
    if (uploadToS3 && storage) {
      try {
        const body = await fs.readFile(finalPath);
        const datedKey = `backups/${filename}`;
        const latestKey = 'backups/latest.db';
        await storage.putObject(datedKey, body, 'application/octet-stream');
        await storage.putObject(latestKey, body, 'application/octet-stream');
        s3Keys.push(datedKey, latestKey);
      } catch (error) {
        s3Error = errorMessage(error);
        logger.error({ localPath: finalPath, error: s3Error }, 'failed to upload SQLite backup to storage');
        onError?.(error);
      }
    }

    logger.info({ localPath: finalPath, bytes: stat.size, pruned, s3Keys }, 'database backup complete');
    return { localPath: finalPath, bytes: stat.size, pruned, s3Keys, ...(s3Error ? { s3Error } : {}) };
  };

  const runOnce = async (): Promise<BackupResult | null> => {
    if (activeRun) return null;
    const promise = execute().catch((error) => {
      logger.error({ error: errorMessage(error) }, 'database backup failed');
      onError?.(error);
      return null;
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
      scheduleNext();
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
