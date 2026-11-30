// List what guests have uploaded, and optionally print links to look at the files.
// Until the admin page exists (Phase 3) this is how you inspect uploads.
//
//   pnpm media:list                    # newest 50 uploads
//   pnpm media:list --urls             # also print a link per file (valid for 1 hour)
//   pnpm media:list --status pending   # only uploads waiting for approval
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { loadConfig } from '../config';
import { createStorage } from '../storage';

const USAGE = `Usage: pnpm media:list [options]

      --urls            Print a temporary link for each file (open it in a browser to view the file)
      --status <name>   Only this status: uploading, processing, pending, approved, hidden, rejected
      --limit <n>       How many rows to show (default 50)
  -h, --help            Show this help

The database is DATABASE_PATH (default ./data/wedding.db). --urls needs the S3_* settings from .env.`;

function fail(message: string): never {
  console.error(`Error: ${message}\n\n${USAGE}`);
  process.exit(2);
}

let args;
try {
  args = parseArgs({
    options: {
      urls: { type: 'boolean' },
      status: { type: 'string' },
      limit: { type: 'string' },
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

const limit = args.limit === undefined ? 50 : Number(args.limit);
if (!Number.isInteger(limit) || limit < 1) fail('--limit must be a positive whole number');

const dbPath = process.env.DATABASE_PATH ?? './data/wedding.db';
if (!fs.existsSync(dbPath)) fail(`no database at ${path.resolve(dbPath)}. Start the server once, or create tables first.`);
const db = new Database(dbPath, { readonly: true });

interface Row {
  id: string;
  label: string | null;
  kind: string;
  status: string;
  size_bytes: number | null;
  raw_key: string;
  created_at: number;
}

const rows = db
  .prepare(
    `SELECT m.id, t.label, m.kind, m.status, m.size_bytes, m.raw_key, m.created_at
       FROM media m LEFT JOIN seating_tables t ON t.id = m.seating_table_id
      ${args.status ? 'WHERE m.status = @status' : ''}
      ORDER BY m.created_at DESC LIMIT @limit`,
  )
  .all({ ...(args.status ? { status: args.status } : {}), limit }) as Row[];
db.close();

if (rows.length === 0) {
  console.log(args.status ? `No uploads with status "${args.status}".` : 'No uploads yet.');
  process.exit(0);
}

const STUCK_AFTER_MS = 5 * 60_000;
const kb = (bytes: number | null) => (bytes == null ? '' : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

console.table(
  rows.map((r) => ({
    id: r.id,
    table: r.label ?? '(featured)',
    kind: r.kind,
    // An upload that started but never finished: the page closed or lost its connection mid-way.
    status: r.status === 'uploading' && Date.now() - r.created_at > STUCK_AFTER_MS ? 'uploading (abandoned?)' : r.status,
    size: kb(r.size_bytes),
    when: new Date(r.created_at).toLocaleString(),
  })),
);

if (args.urls) {
  const storage = createStorage(loadConfig());
  console.log('\nLinks (valid for 1 hour; open in a browser on this machine):');
  for (const r of rows) {
    console.log(`\n${r.id}  ${r.kind}  ${r.status}\n${await storage.presignGet(r.raw_key, 3600)}`);
  }
}
