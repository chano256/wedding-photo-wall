import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type { MediaKind, MediaStatus } from '@wedding/shared';
import { formatBackupTimestamp } from './backup';
import type { DB } from './db';
import type { Logger } from './logger';
import type { Storage } from './storage';
import { errorMessage } from './util';

export const EXPORT_STATUS_FILTERS = ['kept', 'approved', 'all'] as const;
export type ExportStatusFilter = (typeof EXPORT_STATUS_FILTERS)[number];

export interface ExportOptions {
  db: DB;
  storage: Storage;
  outDir: string;
  /** Which media statuses to include. Defaults to 'kept' (approved + hidden + pending). */
  status?: ExportStatusFilter;
  /** Also download web_key (when distinct from raw_key) and thumb_key derivatives. */
  includeDerivatives?: boolean;
  /** Re-download files and overwrite wedding.db even if they already exist in outDir. */
  overwrite?: boolean;
  /** Write a hot SQLite snapshot (wedding.db) into outDir. Defaults to true. */
  includeDb?: boolean;
  log?: Logger;
}

export interface ExportFailure {
  mediaId: string;
  key: string;
  role: 'raw' | 'web' | 'thumb';
  error: string;
}

export interface ExportManifestEntry {
  id: string;
  kind: MediaKind;
  status: MediaStatus;
  isFeatured: boolean;
  caption: string | null;
  tableCode: string | null;
  tableLabel: string | null;
  contentType: string;
  sizeBytes: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  createdAt: number;
  approvedAt: number | null;
  rawKey: string;
  webKey: string | null;
  thumbKey: string | null;
  localRawPath: string | null;
  localWebPath: string | null;
  localThumbPath: string | null;
}

export interface ExportResult {
  outDir: string;
  statusFilter: ExportStatusFilter;
  totalRows: number;
  downloadedFiles: number;
  skippedFiles: number;
  missingKeys: number;
  failures: ExportFailure[];
  dbPath: string | null;
  manifestJsonPath: string;
  manifestCsvPath: string;
  entries: ExportManifestEntry[];
}

interface MediaExportRow {
  id: string;
  kind: MediaKind;
  status: MediaStatus;
  is_featured: number;
  caption: string | null;
  table_code: string | null;
  table_label: string | null;
  content_type: string;
  raw_key: string;
  web_key: string | null;
  thumb_key: string | null;
  size_bytes: number;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  created_at: number;
  approved_at: number | null;
}

const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
};

/** Sanitize a table code or label into a single safe directory name without path separators. */
export function sanitizeFolderName(input: string | null | undefined): string {
  const cleaned = (input ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'unassigned';
  return cleaned;
}

function extensionFor(key: string, contentType?: string): string {
  const fromKey = extname(key).toLowerCase();
  if (/^\.[a-z0-9]{1,8}$/.test(fromKey)) return fromKey;
  if (contentType && CONTENT_TYPE_EXTENSIONS[contentType]) {
    return CONTENT_TYPE_EXTENSIONS[contentType];
  }
  return '.bin';
}

async function nonEmptyFileExists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  try {
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, filePath);
  } finally {
    await rm(tmpPath, { force: true });
  }
}

async function downloadAtomic(
  storage: Storage,
  key: string,
  destPath: string,
  overwrite: boolean,
): Promise<'downloaded' | 'skipped'> {
  if (!overwrite && (await nonEmptyFileExists(destPath))) {
    return 'skipped';
  }
  await mkdir(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp`;
  try {
    await storage.downloadToFile(key, tmpPath);
    await rename(tmpPath, destPath);
    return 'downloaded';
  } finally {
    await rm(tmpPath, { force: true });
  }
}

function escapeCsvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  const text = String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function buildManifestCsv(entries: ExportManifestEntry[]): string {
  const headers = [
    'id',
    'kind',
    'status',
    'isFeatured',
    'caption',
    'tableCode',
    'tableLabel',
    'contentType',
    'sizeBytes',
    'durationMs',
    'width',
    'height',
    'createdAt',
    'approvedAt',
    'rawKey',
    'webKey',
    'thumbKey',
    'localRawPath',
    'localWebPath',
    'localThumbPath',
  ];
  const lines = [headers.join(',')];
  for (const entry of entries) {
    lines.push(
      [
        entry.id,
        entry.kind,
        entry.status,
        entry.isFeatured,
        entry.caption,
        entry.tableCode,
        entry.tableLabel,
        entry.contentType,
        entry.sizeBytes,
        entry.durationMs,
        entry.width,
        entry.height,
        entry.createdAt,
        entry.approvedAt,
        entry.rawKey,
        entry.webKey,
        entry.thumbKey,
        entry.localRawPath,
        entry.localWebPath,
        entry.localThumbPath,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

function statusesForFilter(filter: ExportStatusFilter): readonly MediaStatus[] | null {
  switch (filter) {
    case 'kept':
      return ['approved', 'hidden', 'pending'];
    case 'approved':
      return ['approved'];
    case 'all':
      return null;
  }
}

function queryExportRows(db: DB, filter: ExportStatusFilter): MediaExportRow[] {
  const statuses = statusesForFilter(filter);
  const whereClause = statuses
    ? `WHERE m.status IN (${statuses.map(() => '?').join(', ')})`
    : '';
  const sql = `
    SELECT
      m.id,
      m.kind,
      m.status,
      m.is_featured,
      m.caption,
      t.code AS table_code,
      t.label AS table_label,
      m.content_type,
      m.raw_key,
      m.web_key,
      m.thumb_key,
      m.size_bytes,
      m.duration_ms,
      m.width,
      m.height,
      m.created_at,
      m.approved_at
    FROM media m
    LEFT JOIN seating_tables t ON t.id = m.seating_table_id
    ${whereClause}
    ORDER BY m.created_at ASC, m.id ASC
  `;
  const stmt = db.prepare<unknown[], MediaExportRow>(sql);
  return statuses ? stmt.all(...statuses) : stmt.all();
}

function isMissingKeyError(error: unknown, msg: string): boolean {
  const name = error instanceof Error ? error.name : '';
  return (
    name === 'NoSuchKey' ||
    name === 'NotFound' ||
    msg.includes('HTTP 404') ||
    /not found|no such key|missing|NoSuchKey/i.test(msg)
  );
}

/**
 * Export media files from storage alongside JSON/CSV metadata manifests and an atomic SQLite
 * database snapshot. Downloads are written atomically via `.tmp` files and resumed safely unless
 * `overwrite` is true.
 */
export async function exportMedia(opts: ExportOptions): Promise<ExportResult> {
  const statusFilter: ExportStatusFilter = opts.status ?? 'kept';
  const includeDerivatives = opts.includeDerivatives ?? false;
  const overwrite = opts.overwrite ?? false;
  const includeDb = opts.includeDb ?? true;

  await mkdir(opts.outDir, { recursive: true });

  const rows = queryExportRows(opts.db, statusFilter);
  const failures: ExportFailure[] = [];
  const entries: ExportManifestEntry[] = [];
  let downloadedFiles = 0;
  let skippedFiles = 0;
  let missingKeys = 0;

  async function fetchInto(
    mediaId: string,
    role: 'raw' | 'web' | 'thumb',
    key: string,
    relPath: string,
  ): Promise<string | null> {
    try {
      const outcome = await downloadAtomic(opts.storage, key, join(opts.outDir, relPath), overwrite);
      if (outcome === 'downloaded') downloadedFiles += 1;
      else skippedFiles += 1;
      return relPath;
    } catch (error) {
      const msg = errorMessage(error);
      if (isMissingKeyError(error, msg)) {
        missingKeys += 1;
      }
      failures.push({ mediaId, key, role, error: msg });
      opts.log?.warn({ mediaId, role, key, error: msg }, 'export download failed');
      return null;
    }
  }

  for (const row of rows) {
    const group = sanitizeFolderName(row.table_code ?? row.table_label);
    const stem = `${formatBackupTimestamp(row.created_at)}_${sanitizeFolderName(row.id)}`;

    const rawRel = join('originals', group, `${stem}${extensionFor(row.raw_key, row.content_type)}`);
    const localRawPath = await fetchInto(row.id, 'raw', row.raw_key, rawRel);

    let localWebPath: string | null = null;
    let localThumbPath: string | null = null;
    if (includeDerivatives) {
      if (row.web_key && row.web_key !== row.raw_key) {
        const webRel = join('web', group, `${stem}${extensionFor(row.web_key)}`);
        localWebPath = await fetchInto(row.id, 'web', row.web_key, webRel);
      }
      if (row.thumb_key) {
        const thumbRel = join('thumbs', group, `${stem}${extensionFor(row.thumb_key, 'image/jpeg')}`);
        localThumbPath = await fetchInto(row.id, 'thumb', row.thumb_key, thumbRel);
      }
    }

    entries.push({
      id: row.id,
      kind: row.kind,
      status: row.status,
      isFeatured: row.is_featured === 1,
      caption: row.caption,
      tableCode: row.table_code,
      tableLabel: row.table_label,
      contentType: row.content_type,
      sizeBytes: row.size_bytes,
      durationMs: row.duration_ms,
      width: row.width,
      height: row.height,
      createdAt: row.created_at,
      approvedAt: row.approved_at,
      rawKey: row.raw_key,
      webKey: row.web_key,
      thumbKey: row.thumb_key,
      localRawPath,
      localWebPath,
      localThumbPath,
    });
  }

  let dbPath: string | null = null;
  if (includeDb) {
    const targetDb = join(opts.outDir, 'wedding.db');
    if (overwrite || !(await nonEmptyFileExists(targetDb))) {
      const tmpDb = `${targetDb}.tmp`;
      try {
        await opts.db.backup(tmpDb);
        await rename(tmpDb, targetDb);
      } finally {
        await rm(tmpDb, { force: true });
      }
    }
    dbPath = targetDb;
  }

  const manifestJsonPath = join(opts.outDir, 'manifest.json');
  const manifestCsvPath = join(opts.outDir, 'manifest.csv');
  await writeFileAtomic(
    manifestJsonPath,
    `${JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        statusFilter,
        totalRows: rows.length,
        entries,
      },
      null,
      2,
    )}\n`,
  );
  await writeFileAtomic(manifestCsvPath, buildManifestCsv(entries));

  opts.log?.info(
    {
      outDir: opts.outDir,
      statusFilter,
      totalRows: rows.length,
      downloadedFiles,
      skippedFiles,
      failures: failures.length,
    },
    'media export complete',
  );

  return {
    outDir: opts.outDir,
    statusFilter,
    totalRows: rows.length,
    downloadedFiles,
    skippedFiles,
    missingKeys,
    failures,
    dbPath,
    manifestJsonPath,
    manifestCsvPath,
    entries,
  };
}
