// Create the seating tables and print the link behind each QR code.
//
//   pnpm seed:tables --count 25
//   pnpm seed:tables --count 20 --extra "Head table" --extra "Kids table"
//   pnpm seed:tables --list
//   pnpm seed:tables --count 25 --base-url https://wall.example.com --csv ./table-links.csv
//
// Safe to re-run: existing tables keep their codes, so printed QR cards stay valid.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { openDatabase } from '../db';
import { runMigrations } from '../db/migrate';
import { buildTableUrl, listTables, MAX_TABLES, seedTables, toCsv, type TableRow } from '../tables';

const USAGE = `Usage: pnpm seed:tables [options]

  -n, --count <N>        Ensure "Table 1" .. "Table N" exist (max ${MAX_TABLES})
      --extra <name>     Also ensure a named table exists, e.g. "Head table" (repeatable)
      --list             Only list existing tables and their links (changes nothing)
      --base-url <url>   Origin the QR codes point to (default: this machine's LAN address, port 5173)
      --csv <file>       Also write label,code,url to a CSV file
  -h, --help             Show this help

Existing tables are never changed, so it is safe to re-run (for example to add more tables).
The database is DATABASE_PATH (default ./data/wedding.db).`;

function fail(message: string): never {
  console.error(`Error: ${message}\n\n${USAGE}`);
  process.exit(2);
}

function lanAddress(): string | undefined {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return undefined;
}

let args;
try {
  args = parseArgs({
    options: {
      count: { type: 'string', short: 'n' },
      extra: { type: 'string', multiple: true },
      list: { type: 'boolean' },
      'base-url': { type: 'string' },
      csv: { type: 'string' },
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

const wantsChange = args.count !== undefined || (args.extra?.length ?? 0) > 0;
if (!args.list && !wantsChange) fail('give --count and/or --extra, or use --list');
if (args.list && wantsChange) fail('--list only lists; do not combine it with --count or --extra');

const dbPath = process.env.DATABASE_PATH ?? './data/wedding.db';
const db = openDatabase(dbPath);
runMigrations(db);

let rows: { row: TableRow; status: 'new' | 'kept' }[];
try {
  if (args.list) {
    rows = listTables(db).map((row) => ({ row, status: 'kept' as const }));
  } else {
    const count = args.count === undefined ? 0 : Number(args.count);
    const result = seedTables(db, { count, extras: args.extra });
    const order = new Map([...result.existing, ...result.created].map((t, i) => [t.id, i]));
    rows = [
      ...result.existing.map((row) => ({ row, status: 'kept' as const })),
      ...result.created.map((row) => ({ row, status: 'new' as const })),
    ].sort((a, b) => (order.get(a.row.id) ?? 0) - (order.get(b.row.id) ?? 0));
    console.log(`${result.created.length} created, ${result.existing.length} already existed.\n`);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

const baseUrl = args['base-url'] ?? `http://${lanAddress() ?? 'localhost'}:5173`;
const table = rows.map(({ row, status }) => ({
  label: row.label,
  code: row.code,
  url: buildTableUrl(baseUrl, row.code),
  status,
}));

if (table.length === 0) {
  console.log('No tables yet. Create some with: pnpm seed:tables --count 25');
} else {
  const w = (key: 'label' | 'code') => Math.max(...table.map((t) => t[key].length));
  for (const t of table) {
    console.log(`${t.status.padEnd(4)}  ${t.label.padEnd(w('label'))}  ${t.code.padEnd(w('code'))}  ${t.url}`);
  }
  console.log(`\nDatabase: ${path.resolve(dbPath)}`);
  console.log(`Links use ${baseUrl}. For real cards, pass the final public address with --base-url.`);
}

if (args.csv) {
  fs.writeFileSync(args.csv, toCsv(table));
  console.log(`Wrote ${table.length} rows to ${path.resolve(args.csv)}`);
}

db.close();
