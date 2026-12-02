import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { BACKUP_FILE_PATTERN, createDatabaseBackup, formatBackupTimestamp } from '../src/backup';
import { openDatabase } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { createLogger } from '../src/logger';
import { seedTables } from '../src/tables';
import { MemoryStorage } from './memory-storage';

const T0 = Date.UTC(2026, 11, 2, 6, 30, 0);
const logger = createLogger('silent');

describe('formatBackupTimestamp', () => {
  it('formats UTC timestamps compactly for filenames', () => {
    expect(formatBackupTimestamp(T0)).toBe('20261202-063000');
  });
});

describe('createDatabaseBackup', () => {
  const tempRoots: string[] = [];

  afterEach(async () => {
    for (const dir of tempRoots.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function setup(opts: { retentionCount?: number; uploadToS3?: boolean; intervalMs?: number } = {}) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wedding-backup-test-'));
    tempRoots.push(root);
    const dbPath = path.join(root, 'wedding.db');
    const backupDir = path.join(root, 'backups');
    const db = openDatabase(dbPath);
    runMigrations(db);
    const tables = seedTables(db, { count: 2 }).created;
    const storage = new MemoryStorage();
    const clock = { now: T0 };

    const backup = createDatabaseBackup({
      db,
      storage,
      logger,
      backupDir,
      retentionCount: opts.retentionCount ?? 12,
      uploadToS3: opts.uploadToS3 ?? false,
      intervalMs: opts.intervalMs ?? 5 * 60_000,
      now: () => clock.now,
    });

    return { root, dbPath, backupDir, db, tables, storage, clock, backup };
  }

  it('writes a valid reopenable SQLite snapshot with live table rows', async () => {
    const t = await setup();
    try {
      const result = await t.backup.runOnce();
      expect(result).not.toBeNull();
      expect(path.basename(result!.localPath)).toMatch(BACKUP_FILE_PATTERN);
      expect(result!.bytes).toBeGreaterThan(0);
      expect(result!.pruned).toBe(0);
      expect(result!.s3Keys).toEqual([]);

      const snapshot = new Database(result!.localPath, { readonly: true });
      const labels = snapshot.prepare('SELECT label FROM seating_tables ORDER BY id').all() as { label: string }[];
      snapshot.close();
      expect(labels.map((r) => r.label)).toEqual(['Table 1', 'Table 2']);
    } finally {
      t.db.close();
    }
  });

  it('prunes older local snapshots beyond retentionCount without leaving temp files', async () => {
    const t = await setup({ retentionCount: 2 });
    try {
      for (let i = 0; i < 4; i++) {
        t.clock.now = T0 + i * 10_000;
        await t.backup.runOnce();
      }
      const files = (await fs.readdir(t.backupDir)).sort();
      expect(files).toEqual(['wedding-20261202-063020.db', 'wedding-20261202-063030.db']);
    } finally {
      t.db.close();
    }
  });

  it('uploads timestamped and latest snapshots to storage and preserves local snapshot if S3 fails', async () => {
    const t = await setup({ uploadToS3: true });
    try {
      const ok = await t.backup.runOnce();
      expect(ok?.s3Keys).toEqual(['backups/wedding-20261202-063000.db', 'backups/latest.db']);
      expect(ok?.s3Error).toBeUndefined();
      expect(t.storage.objects.get('backups/latest.db')?.contentType).toBe('application/octet-stream');
      expect(t.storage.objects.get('backups/wedding-20261202-063000.db')?.body.length).toBe(ok?.bytes);

      t.clock.now += 5000;
      t.storage.failPut = true;
      const failedUpload = await t.backup.runOnce();
      expect(failedUpload?.s3Keys).toEqual([]);
      expect(failedUpload?.s3Error).toContain('storage down');
      const localFiles = await fs.readdir(t.backupDir);
      expect(localFiles).toContain('wedding-20261202-063005.db');
    } finally {
      t.db.close();
    }
  });

  it('runs periodically when started and stops cleanly', async () => {
    const t = await setup({ intervalMs: 15 });
    try {
      t.backup.start();
      while ((await fs.readdir(t.backupDir).catch(() => [])).filter((f) => BACKUP_FILE_PATTERN.test(f)).length === 0) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await t.backup.stop();
    } finally {
      t.db.close();
    }
  });
});
