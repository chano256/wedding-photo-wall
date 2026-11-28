import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DB } from './index';

export interface MigrationResult {
  applied: string[];
  alreadyApplied: number;
}

/**
 * Finds the migrations directory in both layouts:
 *  - source (tsx / vitest):  src/db/migrations   (this file lives in src/db)
 *  - bundled (node dist):    dist/migrations     (copied by the tsup build)
 */
export function resolveMigrationsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.join(here, 'migrations'), path.join(here, 'db', 'migrations')];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  throw new Error(`Migrations directory not found. Looked in: ${candidates.join(', ')}`);
}

const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');

/**
 * Plain-SQL, forward-only migrations: files named NNN_description.sql, applied in order,
 * each inside a transaction. Applied files are checksummed; editing one after it has been
 * applied is an error (write a new migration instead).
 */
export function runMigrations(db: DB, dir: string = resolveMigrationsDir()): MigrationResult {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const files = fs
    .readdirSync(dir)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();

  const recorded = new Map(
    (db.prepare('SELECT name, checksum FROM schema_migrations').all() as { name: string; checksum: string }[]).map(
      (row) => [row.name, row.checksum],
    ),
  );

  const applied: string[] = [];
  let alreadyApplied = 0;

  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const checksum = sha256(sql);
    const existing = recorded.get(file);

    if (existing !== undefined) {
      if (existing !== checksum) {
        throw new Error(
          `Migration ${file} was modified after being applied. Create a new migration instead of editing it.`,
        );
      }
      alreadyApplied++;
      continue;
    }

    db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (name, checksum, applied_at) VALUES (?, ?, ?)').run(
        file,
        checksum,
        Date.now(),
      );
    })();
    applied.push(file);
  }

  return { applied, alreadyApplied };
}
