// Create an online SQLite `.backup` snapshot (and optionally upload it to object storage).
//
//   pnpm db:backup
//   pnpm db:backup --dir ./backups --keep 20
//   pnpm db:backup --upload
//   docker compose exec app node dist/db-backup.js --upload
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDatabaseBackup, DEFAULT_BACKUP_RETENTION_COUNT } from '../backup';
import { loadConfig } from '../config';
import { openDatabase } from '../db';
import { createLogger } from '../logger';
import { createStorage } from '../storage';

const USAGE = `Usage: pnpm db:backup [options]

      --dir <path>    Directory for local snapshots (default: BACKUP_DIR or <dirname(DATABASE_PATH)>/backups)
      --keep <n>      Number of local snapshots to retain (default: ${DEFAULT_BACKUP_RETENTION_COUNT})
      --upload        Also upload the snapshot to S3 under backups/ (needs S3_* env vars)
  -h, --help          Show this help

The database is DATABASE_PATH (default ./data/wedding.db).`;

function fail(message: string): never {
  console.error(`Error: ${message}\n\n${USAGE}`);
  process.exit(2);
}

let args;
try {
  args = parseArgs({
    options: {
      dir: { type: 'string' },
      keep: { type: 'string' },
      upload: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
  }).values;
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

if (args.help) {
  console.log(USAGE);
  process.exit(0);
}

const keep = args.keep === undefined ? DEFAULT_BACKUP_RETENTION_COUNT : Number(args.keep);
if (!Number.isInteger(keep) || keep < 1 || keep > 200) {
  fail('--keep must be a whole number between 1 and 200');
}

const dbPath = process.env.DATABASE_PATH ?? './data/wedding.db';
if (dbPath !== ':memory:' && !fs.existsSync(dbPath)) {
  fail(`no database at ${path.resolve(dbPath)}. Start the server once, or create tables first.`);
}

const backupDir =
  args.dir ?? process.env.BACKUP_DIR ?? path.join(path.dirname(path.resolve(dbPath)), 'backups');
const storage = args.upload ? createStorage(loadConfig()) : undefined;
const logger = createLogger('silent');
const db = openDatabase(dbPath);

try {
  const backup = createDatabaseBackup({
    db,
    storage,
    logger,
    backupDir,
    retentionCount: keep,
    uploadToS3: Boolean(args.upload),
  });
  const result = await backup.runOnce();
  if (!result) {
    console.error('Database backup failed.');
    process.exitCode = 1;
  } else {
    console.log(`Backup written: ${result.localPath} (${result.bytes} bytes, pruned ${result.pruned})`);
    if (result.s3Keys.length > 0) {
      console.log(`Uploaded to storage: ${result.s3Keys.join(', ')}`);
    }
    if (result.s3Error) {
      console.error(`Storage upload failed: ${result.s3Error}`);
      process.exitCode = 1;
    }
  }
} finally {
  db.close();
}
