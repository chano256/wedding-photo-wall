import { randomInt } from 'node:crypto';
import { LIMITS } from '@wedding/shared';
import type { DB } from './db';

/**
 * Table codes end up in the QR on a printed card (/t/<code>), so they must be:
 *  - unguessable (nobody should be able to enumerate tables or upload to a table they are not at),
 *  - easy to read and retype if a QR fails (no 0/o, 1/l/i lookalikes),
 *  - safe in URLs (lowercase letters and digits only).
 * 31 symbols ^ 8 characters is roughly 8.5e11 possibilities.
 */
export const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const CODE_LENGTH = 8;
/** Hard ceiling; the wedding plans for at most 200 guests. */
export const MAX_TABLES = LIMITS.maxTables;
const MAX_LABEL_LENGTH = 60;
const MAX_CODE_ATTEMPTS = 20;

export interface TableRow {
  id: number;
  code: string;
  label: string;
}

export interface SeedOptions {
  /** Ensure "Table 1" .. "Table <count>" exist. 0 is allowed when only extras are wanted. */
  count: number;
  /** Additional named tables, e.g. "Head table", "Kids table". */
  extras?: string[];
}

export interface SeedResult {
  created: TableRow[];
  /** Already existed; their codes are never changed because QR cards may be printed. */
  existing: TableRow[];
}

export function generateTableCode(length: number = CODE_LENGTH): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    // randomInt is uniform (no modulo bias) and cryptographically strong.
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

export function listTables(db: DB): TableRow[] {
  return db.prepare('SELECT id, code, label FROM seating_tables ORDER BY id').all() as TableRow[];
}

export function buildTableUrl(baseUrl: string, code: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/t/${code}`;
}

export function toCsv(rows: { label: string; code: string; url: string }[]): string {
  const cell = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  const lines = rows.map((r) => [r.label, r.code, r.url].map(cell).join(','));
  return ['label,code,url', ...lines].join('\n') + '\n';
}

export function wantedLabels(options: SeedOptions): string[] {
  const { count, extras = [] } = options;
  if (!Number.isInteger(count) || count < 0 || count > MAX_TABLES) {
    throw new Error(`count must be a whole number between 0 and ${MAX_TABLES}`);
  }
  const labels = Array.from({ length: count }, (_, i) => `Table ${i + 1}`);
  for (const raw of extras) {
    const label = raw.trim();
    if (!label) throw new Error('extra table names cannot be empty');
    if (label.length > MAX_LABEL_LENGTH) throw new Error(`extra table names are limited to ${MAX_LABEL_LENGTH} characters`);
    if (!labels.includes(label)) labels.push(label);
  }
  if (labels.length === 0) throw new Error('nothing to create: give a count and/or at least one extra name');
  if (labels.length > MAX_TABLES) throw new Error(`at most ${MAX_TABLES} tables are supported`);
  return labels;
}

const isUniqueViolation = (error: unknown, column: string): boolean => {
  const e = error as { code?: string; message?: string };
  return e?.code === 'SQLITE_CONSTRAINT_UNIQUE' && (e.message ?? '').includes(column);
};

/**
 * Idempotent: makes sure every wanted label has a table. Existing tables keep their codes
 * (so already-printed QR cards stay valid); only missing labels are created. Safe to re-run,
 * e.g. `--count 20` and later `--count 25` adds Tables 21-25 and nothing else.
 */
export function seedTables(db: DB, options: SeedOptions, makeCode: () => string = generateTableCode): SeedResult {
  const labels = wantedLabels(options);
  const find = db.prepare('SELECT id, code, label FROM seating_tables WHERE label = ?');
  const insert = db.prepare('INSERT INTO seating_tables (code, label) VALUES (?, ?)');

  const run = db.transaction((): SeedResult => {
    const created: TableRow[] = [];
    const existing: TableRow[] = [];

    for (const label of labels) {
      const found = find.get(label) as TableRow | undefined;
      if (found) {
        existing.push(found);
        continue;
      }

      let row: TableRow | undefined;
      for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS && !row; attempt++) {
        const code = makeCode();
        try {
          const info = insert.run(code, label);
          row = { id: Number(info.lastInsertRowid), code, label };
        } catch (error) {
          if (!isUniqueViolation(error, 'seating_tables.code')) throw error;
          // Astronomically unlikely code collision: draw another code.
        }
      }
      if (!row) throw new Error(`could not generate a unique code for "${label}"`);
      created.push(row);
    }
    return { created, existing };
  });

  return run();
}

/**
 * Append `count` new numbered tables ("Table N") without touching any existing table codes.
 * Starts numbering after the highest existing "Table <N>" (or total count if all were renamed),
 * so adding 2 more tables after renaming "Table 1" to "VIP" creates "Table 11" and "Table 12".
 */
export function createTables(
  db: DB,
  count: number,
  makeCode: () => string = generateTableCode,
): TableRow[] {
  if (!Number.isInteger(count) || count < 1 || count > MAX_TABLES) {
    throw new Error(`count must be a whole number between 1 and ${MAX_TABLES}`);
  }

  const insert = db.prepare('INSERT INTO seating_tables (code, label) VALUES (?, ?)');

  const run = db.transaction((): TableRow[] => {
    const existing = listTables(db);
    if (existing.length + count > MAX_TABLES) {
      throw new Error(`at most ${MAX_TABLES} tables are supported`);
    }

    const usedLabels = new Set(existing.map((t) => t.label.toLowerCase()));
    let nextNumber = existing.length;
    for (const t of existing) {
      const m = /^table\s+(\d+)$/i.exec(t.label.trim());
      if (m) {
        const n = Number(m[1]);
        if (Number.isSafeInteger(n) && n > nextNumber) nextNumber = n;
      }
    }

    const created: TableRow[] = [];
    for (let i = 0; i < count; i++) {
      let label: string;
      do {
        nextNumber += 1;
        label = `Table ${nextNumber}`;
      } while (usedLabels.has(label.toLowerCase()));
      usedLabels.add(label.toLowerCase());

      let row: TableRow | undefined;
      for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS && !row; attempt++) {
        const code = makeCode();
        try {
          const info = insert.run(code, label);
          row = { id: Number(info.lastInsertRowid), code, label };
        } catch (error) {
          if (!isUniqueViolation(error, 'seating_tables.code')) throw error;
        }
      }
      if (!row) throw new Error(`could not generate a unique code for "${label}"`);
      created.push(row);
    }

    return created;
  });

  return run();
}
