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
  galleryHtmlPath: string;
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

function safeJsonForHtml(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function toPosixRel(rel: string | null): string | null {
  return rel ? rel.replace(/\\/g, '/') : null;
}

function buildKeepsakeGalleryHtml(entries: ExportManifestEntry[], exportedAt: string): string {
  const payload = entries
    .filter((entry) => entry.localRawPath || entry.localWebPath || entry.localThumbPath)
    .map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      status: entry.status,
      isFeatured: entry.isFeatured,
      caption: entry.caption,
      table: entry.tableLabel ?? entry.tableCode ?? (entry.isFeatured ? 'Featured' : 'Unassigned'),
      createdAt: entry.createdAt,
      rawPath: toPosixRel(entry.localRawPath),
      webPath: toPosixRel(entry.localWebPath),
      thumbPath: toPosixRel(entry.localThumbPath),
    }));

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Wedding Keepsake Gallery</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f6f3ee;
      --card: #ffffff;
      --ink: #1f1b18;
      --muted: #645a50;
      --line: #ded7cd;
      --accent: #0e7c86;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--ink);
    }
    header {
      position: sticky;
      top: 0;
      z-index: 10;
      background: rgba(246, 243, 238, 0.94);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--line);
      padding: 16px 24px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    h1 {
      margin: 0;
      font-family: Georgia, "Times New Roman", serif;
      font-size: 1.5rem;
    }
    .meta {
      color: var(--muted);
      font-size: 0.9rem;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    input, select, button {
      font: inherit;
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid var(--line);
      background: var(--card);
      color: var(--ink);
    }
    button { cursor: pointer; }
    button.active {
      background: var(--accent);
      color: #ffffff;
      border-color: var(--accent);
    }
    main {
      max-width: 1400px;
      margin: 0 auto;
      padding: 24px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 16px;
    }
    .tile {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 12px;
      overflow: hidden;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      padding: 0;
      text-align: left;
      transition: transform 0.15s ease, box-shadow 0.15s ease;
    }
    .tile:hover {
      transform: translateY(-2px);
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.08);
    }
    .thumb {
      position: relative;
      aspect-ratio: 4 / 3;
      width: 100%;
      background: #141414;
      overflow: hidden;
    }
    .thumb img, .thumb video {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .badge {
      position: absolute;
      top: 8px;
      right: 8px;
      background: rgba(0, 0, 0, 0.72);
      color: #ffffff;
      font-size: 0.75rem;
      padding: 2px 8px;
      border-radius: 999px;
      text-transform: uppercase;
    }
    .tile-body {
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .tile-table {
      font-size: 0.8rem;
      font-weight: 600;
      color: var(--accent);
    }
    .tile-caption {
      font-size: 0.85rem;
      color: var(--muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .empty {
      text-align: center;
      color: var(--muted);
      padding: 48px 16px;
    }
    .lightbox[hidden] { display: none; }
    .lightbox {
      position: fixed;
      inset: 0;
      z-index: 50;
      background: rgba(12, 12, 16, 0.94);
      color: #ffffff;
      display: flex;
      flex-direction: column;
      padding: 16px 24px;
    }
    .lightbox-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding-bottom: 12px;
    }
    .lightbox-stage {
      flex: 1;
      min-height: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 16px;
    }
    .lightbox-stage img, .lightbox-stage video {
      max-width: 100%;
      max-height: 100%;
      border-radius: 8px;
    }
    .lightbox-btn {
      background: rgba(255, 255, 255, 0.14);
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.25);
    }
    .lightbox-footer {
      padding-top: 12px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      font-size: 0.95rem;
    }
    .lightbox-footer a { color: #7dd3fc; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Wedding Keepsake Gallery</h1>
      <div class="meta" id="summary">Exported ${exportedAt}</div>
    </div>
    <div class="controls">
      <select id="tableFilter" aria-label="Filter by table"></select>
      <button type="button" data-kind="all" class="active">All</button>
      <button type="button" data-kind="photo">Photos</button>
      <button type="button" data-kind="video">Videos</button>
      <input id="searchBox" type="search" placeholder="Search caption or table...">
    </div>
  </header>

  <main>
    <div class="grid" id="grid"></div>
    <p class="empty" id="empty" hidden>No matching memories found.</p>
  </main>

  <div class="lightbox" id="lightbox" hidden>
    <div class="lightbox-top">
      <div id="lbTitle"></div>
      <div class="controls">
        <button type="button" class="lightbox-btn" id="lbPrev">Prev</button>
        <button type="button" class="lightbox-btn" id="lbNext">Next</button>
        <button type="button" class="lightbox-btn" id="lbClose">Close</button>
      </div>
    </div>
    <div class="lightbox-stage" id="lbStage"></div>
    <div class="lightbox-footer">
      <span id="lbCaption"></span>
      <a id="lbDownload" target="_blank" rel="noopener">Open original file</a>
    </div>
  </div>

  <script id="gallery-data" type="application/json">${safeJsonForHtml(payload)}</script>
  <script>
    (() => {
      const allItems = JSON.parse(document.getElementById('gallery-data').textContent || '[]');
      const grid = document.getElementById('grid');
      const empty = document.getElementById('empty');
      const summary = document.getElementById('summary');
      const tableFilter = document.getElementById('tableFilter');
      const searchBox = document.getElementById('searchBox');
      const kindButtons = [...document.querySelectorAll('button[data-kind]')];

      const tables = [...new Set(allItems.map((i) => i.table))].sort((a, b) => a.localeCompare(b));
      const allOpt = document.createElement('option');
      allOpt.value = '';
      allOpt.textContent = 'All tables (' + allItems.length + ')';
      tableFilter.appendChild(allOpt);
      for (const name of tables) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        tableFilter.appendChild(opt);
      }

      let activeKind = 'all';
      let visible = allItems;
      let activeIndex = -1;

      function applyFilters() {
        const tableVal = tableFilter.value;
        const query = searchBox.value.trim().toLowerCase();
        visible = allItems.filter((item) => {
          if (activeKind !== 'all' && item.kind !== activeKind) return false;
          if (tableVal && item.table !== tableVal) return false;
          if (query) {
            const hay = (item.table + ' ' + (item.caption || '')).toLowerCase();
            if (!hay.includes(query)) return false;
          }
          return true;
        });
        summary.textContent = visible.length + ' of ' + allItems.length + ' memories';
        renderGrid();
      }

      function renderGrid() {
        grid.textContent = '';
        empty.hidden = visible.length > 0;
        visible.forEach((item, index) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'tile';
          btn.addEventListener('click', () => openLightbox(index));

          const thumb = document.createElement('div');
          thumb.className = 'thumb';
          if (item.kind === 'photo') {
            const img = document.createElement('img');
            img.loading = 'lazy';
            img.src = item.thumbPath || item.rawPath;
            img.alt = item.caption || item.table;
            thumb.appendChild(img);
          } else {
            if (item.thumbPath) {
              const img = document.createElement('img');
              img.loading = 'lazy';
              img.src = item.thumbPath;
              img.alt = item.caption || item.table;
              thumb.appendChild(img);
            } else {
              const vid = document.createElement('video');
              vid.preload = 'metadata';
              vid.muted = true;
              vid.src = item.webPath || item.rawPath;
              thumb.appendChild(vid);
            }
            const badge = document.createElement('span');
            badge.className = 'badge';
            badge.textContent = 'Video';
            thumb.appendChild(badge);
          }
          btn.appendChild(thumb);

          const body = document.createElement('div');
          body.className = 'tile-body';
          const tbl = document.createElement('span');
          tbl.className = 'tile-table';
          tbl.textContent = item.table;
          body.appendChild(tbl);

          if (item.caption) {
            const cap = document.createElement('span');
            cap.className = 'tile-caption';
            cap.textContent = item.caption;
            body.appendChild(cap);
          }
          btn.appendChild(body);
          grid.appendChild(btn);
        });
      }

      const lightbox = document.getElementById('lightbox');
      const lbStage = document.getElementById('lbStage');
      const lbTitle = document.getElementById('lbTitle');
      const lbCaption = document.getElementById('lbCaption');
      const lbDownload = document.getElementById('lbDownload');

      function openLightbox(index) {
        if (visible.length === 0) return;
        activeIndex = (index + visible.length) % visible.length;
        const item = visible[activeIndex];
        lbStage.textContent = '';
        if (item.kind === 'photo') {
          const img = document.createElement('img');
          img.src = item.rawPath || item.thumbPath;
          img.alt = item.caption || item.table;
          lbStage.appendChild(img);
        } else {
          const vid = document.createElement('video');
          vid.src = item.webPath || item.rawPath;
          vid.controls = true;
          vid.autoplay = true;
          vid.playsInline = true;
          if (item.thumbPath) vid.poster = item.thumbPath;
          lbStage.appendChild(vid);
        }
        lbTitle.textContent = item.table + ' · ' + new Date(item.createdAt).toLocaleString();
        lbCaption.textContent = item.caption || '';
        const original = item.rawPath || item.webPath;
        lbDownload.href = original || '#';
        lbDownload.hidden = !original;
        lightbox.hidden = false;
      }

      function closeLightbox() {
        lightbox.hidden = true;
        lbStage.textContent = '';
      }

      kindButtons.forEach((btn) => {
        btn.addEventListener('click', () => {
          activeKind = btn.getAttribute('data-kind') || 'all';
          kindButtons.forEach((b) => b.classList.toggle('active', b === btn));
          applyFilters();
        });
      });
      tableFilter.addEventListener('change', applyFilters);
      searchBox.addEventListener('input', applyFilters);
      document.getElementById('lbClose').addEventListener('click', closeLightbox);
      document.getElementById('lbPrev').addEventListener('click', () => openLightbox(activeIndex - 1));
      document.getElementById('lbNext').addEventListener('click', () => openLightbox(activeIndex + 1));
      document.addEventListener('keydown', (e) => {
        if (lightbox.hidden) return;
        if (e.key === 'Escape') closeLightbox();
        else if (e.key === 'ArrowLeft') openLightbox(activeIndex - 1);
        else if (e.key === 'ArrowRight') openLightbox(activeIndex + 1);
      });

      applyFilters();
    })();
  </script>
</body>
</html>
`;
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

  const exportedAt = new Date().toISOString();
  const manifestJsonPath = join(opts.outDir, 'manifest.json');
  const manifestCsvPath = join(opts.outDir, 'manifest.csv');
  const galleryHtmlPath = join(opts.outDir, 'index.html');
  await writeFileAtomic(
    manifestJsonPath,
    `${JSON.stringify(
      {
        exportedAt,
        statusFilter,
        totalRows: rows.length,
        entries,
      },
      null,
      2,
    )}\n`,
  );
  await writeFileAtomic(manifestCsvPath, buildManifestCsv(entries));
  await writeFileAtomic(galleryHtmlPath, buildKeepsakeGalleryHtml(entries, exportedAt));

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
    galleryHtmlPath,
    entries,
  };
}
