import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db';
import { resolveMigrationsDir, runMigrations } from '../src/db/migrate';
import { freshDb } from './helpers';

const tableNames = (db: ReturnType<typeof freshDb>) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(
    (r) => r.name,
  );

function insertTable(db: ReturnType<typeof freshDb>, code = 'tbl-0001') {
  return Number(db.prepare('INSERT INTO seating_tables (code, label) VALUES (?, ?)').run(code, 'Table 1').lastInsertRowid);
}

function insertMedia(
  db: ReturnType<typeof freshDb>,
  over: Partial<{ id: string; table: number | null; kind: string; status: string; featured: number }> = {},
) {
  return db
    .prepare(
      `INSERT INTO media (id, seating_table_id, kind, status, is_featured, content_type, raw_key)
       VALUES (@id, @table, @kind, @status, @featured, 'image/jpeg', 'raw/x')`,
    )
    .run({ id: 'm1', table: null, kind: 'photo', status: 'pending', featured: 0, ...over });
}

describe('migrations', () => {
  it('creates the expected tables', () => {
    expect(tableNames(freshDb())).toEqual(
      expect.arrayContaining(['seating_tables', 'media', 'settings', 'jobs', 'users', 'schema_migrations']),
    );
  });

  it('is idempotent', () => {
    const db = freshDb();
    const second = runMigrations(db);
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toBeGreaterThan(0);
  });

  it('seeds settings that match the shared defaults', () => {
    const rows = freshDb().prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    expect(Object.fromEntries(rows.map((r) => [r.key, r.value]))).toEqual(DEFAULT_SETTINGS);
  });

  it('uses WAL and foreign keys on file-backed databases', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedding-db-'));
    const db = openDatabase(path.join(dir, 'nested', 'test.db'));
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.close();
  });

  it('refuses to run when an applied migration was edited', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedding-mig-'));
    fs.cpSync(resolveMigrationsDir(), dir, { recursive: true });
    const db = openDatabase(':memory:');
    runMigrations(db, dir);
    fs.appendFileSync(path.join(dir, '001_init.sql'), '\n-- sneaky edit\n');
    expect(() => runMigrations(db, dir)).toThrow(/modified after being applied/);
  });

  it('rolls back a failing migration completely', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedding-mig-'));
    fs.writeFileSync(path.join(dir, '001_bad.sql'), 'CREATE TABLE ok_table (id INTEGER); SELECT * FROM does_not_exist;');
    const db = openDatabase(':memory:');
    expect(() => runMigrations(db, dir)).toThrow();
    expect(tableNames(db as never)).not.toContain('ok_table');
  });
});

describe('schema constraints', () => {
  it('rejects unknown media status and kind', () => {
    const db = freshDb();
    const t = insertTable(db);
    expect(() => insertMedia(db, { table: t, status: 'bogus' })).toThrow();
    expect(() => insertMedia(db, { table: t, kind: 'gif' })).toThrow();
  });

  it('requires a table for guest media but not for featured media', () => {
    const db = freshDb();
    expect(() => insertMedia(db, { table: null, featured: 0 })).toThrow();
    expect(() => insertMedia(db, { id: 'f1', table: null, featured: 1 })).not.toThrow();
  });

  it('enforces foreign keys and blocks deleting a table that has media', () => {
    const db = freshDb();
    expect(() => insertMedia(db, { table: 999 })).toThrow();
    const t = insertTable(db);
    insertMedia(db, { table: t });
    expect(() => db.prepare('DELETE FROM seating_tables WHERE id = ?').run(t)).toThrow();
  });

  it('cascades job deletion with its media', () => {
    const db = freshDb();
    const t = insertTable(db);
    insertMedia(db, { table: t, kind: 'video', status: 'processing' });
    db.prepare("INSERT INTO jobs (media_id, type) VALUES ('m1', 'process_video')").run();
    db.prepare("DELETE FROM media WHERE id = 'm1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM jobs').get()).toEqual({ n: 0 });
  });

  it('fills created_at with epoch milliseconds', () => {
    const db = freshDb();
    const t = insertTable(db);
    insertMedia(db, { table: t });
    const row = db.prepare('SELECT created_at FROM media').get() as { created_at: number };
    expect(row.created_at).toBeGreaterThan(Date.now() - 60_000);
    expect(row.created_at).toBeLessThanOrEqual(Date.now() + 1000);
  });
});
