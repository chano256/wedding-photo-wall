import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { exportMedia, sanitizeFolderName } from '../src/export';
import { newMediaId } from '../src/ids';
import { createLogger } from '../src/logger';
import { seedTables } from '../src/tables';
import { freshDb } from './helpers';
import { MemoryStorage, SAMPLE_BYTES } from './memory-storage';

const T0 = Date.UTC(2026, 11, 2, 18, 5, 30);
const logger = createLogger('silent');

async function listAllFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listAllFiles(full)));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe('sanitizeFolderName', () => {
  it('sanitizes table codes/labels and blocks traversal names', () => {
    expect(sanitizeFolderName('table-01')).toBe('table-01');
    expect(sanitizeFolderName('Head Table / VIP')).toBe('Head_Table_VIP');
    expect(sanitizeFolderName('../etc/passwd')).toBe('etc_passwd');
    expect(sanitizeFolderName('..')).toBe('unassigned');
    expect(sanitizeFolderName('')).toBe('unassigned');
    expect(sanitizeFolderName(null)).toBe('unassigned');
  });
});

describe('exportMedia', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wedding-export-test-'));
    tempDirs.push(dir);
    return dir;
  }

  function setupFixture() {
    const db = freshDb();
    const storage = new MemoryStorage();
    const tables = seedTables(db, { count: 2 }).created;
    const table1 = tables[0]!;
    const table2 = tables[1]!;

    function insertItem(opts: {
      id?: string;
      status: string;
      kind?: 'photo' | 'video';
      tableId?: number | null;
      featured?: boolean;
      caption?: string | null;
      rawKey?: string;
      webKey?: string | null;
      thumbKey?: string | null;
      createdAt?: number;
      approvedAt?: number | null;
      body?: Buffer;
      contentType?: string;
    }) {
      const createdAt = opts.createdAt ?? T0;
      const id = opts.id ?? newMediaId(createdAt);
      const kind = opts.kind ?? 'photo';
      const contentType = opts.contentType ?? (kind === 'video' ? 'video/mp4' : 'image/jpeg');
      const rawKey = opts.rawKey ?? `raw/${id}.${kind === 'video' ? 'mp4' : 'jpg'}`;
      const body = opts.body ?? (kind === 'video' ? SAMPLE_BYTES.mp4 : SAMPLE_BYTES.jpeg);
      db.prepare(
        `INSERT INTO media (
          id, seating_table_id, device_id, kind, status, is_featured, caption,
          content_type, raw_key, web_key, thumb_key, size_bytes, duration_ms, width, height,
          created_at, approved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        opts.tableId === undefined ? table1.id : opts.tableId,
        opts.featured ? null : 'dev-1',
        kind,
        opts.status,
        opts.featured ? 1 : 0,
        opts.caption ?? null,
        contentType,
        rawKey,
        opts.webKey ?? null,
        opts.thumbKey ?? null,
        body.length,
        kind === 'video' ? 4200 : null,
        1280,
        720,
        createdAt,
        opts.approvedAt ?? (opts.status === 'approved' ? createdAt + 1000 : null),
      );
      storage.objects.set(rawKey, { body, contentType });
      if (opts.webKey && opts.webKey !== rawKey) {
        storage.objects.set(opts.webKey, { body: Buffer.from(`web-${id}`), contentType: 'video/mp4' });
      }
      if (opts.thumbKey) {
        storage.objects.set(opts.thumbKey, { body: SAMPLE_BYTES.jpeg, contentType: 'image/jpeg' });
      }
      return { id, rawKey };
    }

    const approvedPhoto = insertItem({
      id: 'm_01_approved_photo',
      status: 'approved',
      caption: 'Cheers, "newlyweds"!\nBest night ever',
      rawKey: 'raw/m_01_approved_photo.jpg',
      webKey: 'raw/m_01_approved_photo.jpg',
      thumbKey: 'thumb/m_01_approved_photo.jpg',
      createdAt: T0,
    });

    const hiddenVideo = insertItem({
      id: 'm_02_hidden_video',
      status: 'hidden',
      kind: 'video',
      tableId: table2.id,
      rawKey: 'raw/m_02_hidden_video.mov',
      webKey: 'web/m_02_hidden_video.mp4',
      thumbKey: 'thumb/m_02_hidden_video.jpg',
      contentType: 'video/quicktime',
      createdAt: T0 + 1000,
    });

    const pendingFeatured = insertItem({
      id: 'm_03_pending_featured',
      status: 'pending',
      tableId: null,
      featured: true,
      createdAt: T0 + 2000,
    });

    const rejected = insertItem({
      id: 'm_04_rejected',
      status: 'rejected',
      createdAt: T0 + 3000,
    });

    const uploading = insertItem({
      id: 'm_05_uploading',
      status: 'uploading',
      createdAt: T0 + 4000,
    });

    return {
      db,
      storage,
      table1,
      table2,
      approvedPhoto,
      hiddenVideo,
      pendingFeatured,
      rejected,
      uploading,
    };
  }

  it('defaults to kept status, exports originals grouped by table, manifests, and wedding.db', async () => {
    const f = setupFixture();
    const outDir = await makeTempDir();
    try {
      const result = await exportMedia({ db: f.db, storage: f.storage, outDir, log: logger });

      expect(result.statusFilter).toBe('kept');
      expect(result.totalRows).toBe(3);
      expect(result.downloadedFiles).toBe(3);
      expect(result.skippedFiles).toBe(0);
      expect(result.failures).toEqual([]);
      expect(result.dbPath).toBe(path.join(outDir, 'wedding.db'));

      expect(result.entries.map((e) => e.id)).toEqual([
        f.approvedPhoto.id,
        f.hiddenVideo.id,
        f.pendingFeatured.id,
      ]);
      expect(result.entries[0]?.localRawPath).toBe(
        path.join('originals', f.table1.code, `20261202-180530_${f.approvedPhoto.id}.jpg`),
      );
      expect(result.entries[1]?.localRawPath).toBe(
        path.join('originals', f.table2.code, `20261202-180531_${f.hiddenVideo.id}.mov`),
      );
      expect(result.entries[2]?.localRawPath).toBe(
        path.join('originals', 'unassigned', `20261202-180532_${f.pendingFeatured.id}.jpg`),
      );

      // Verify offline keepsake gallery (index.html)
      expect(result.galleryHtmlPath).toBe(path.join(outDir, 'index.html'));
      const galleryHtml = await fs.readFile(result.galleryHtmlPath, 'utf8');
      expect(galleryHtml).toContain('Wedding Keepsake Gallery');
      expect(galleryHtml).toContain(path.join('originals', f.table1.code, `20261202-180530_${f.approvedPhoto.id}.jpg`).replace(/\\/g, '/'));
      expect(galleryHtml).not.toContain('</script><');

      // Verify manifest.json
      const manifestRaw = await fs.readFile(result.manifestJsonPath, 'utf8');
      const manifest = JSON.parse(manifestRaw) as { totalRows: number; entries: Array<{ id: string }> };
      expect(manifest.totalRows).toBe(3);
      expect(manifest.entries.map((e) => e.id)).toEqual([
        f.approvedPhoto.id,
        f.hiddenVideo.id,
        f.pendingFeatured.id,
      ]);

      // Verify manifest.csv preserves multiline quoted caption safely
      const csv = await fs.readFile(result.manifestCsvPath, 'utf8');
      expect(csv).toContain('"Cheers, ""newlyweds""!\nBest night ever"');
      expect(csv).not.toContain(f.rejected.id);
      expect(csv).not.toContain(f.uploading.id);

      // Verify wedding.db snapshot can be reopened
      const snapshotDb = new Database(result.dbPath!, { readonly: true });
      try {
        const count = snapshotDb.prepare('SELECT COUNT(*) AS n FROM media').get() as { n: number };
        expect(count.n).toBe(5);
      } finally {
        snapshotDb.close();
      }
    } finally {
      f.db.close();
    }
  });

  it('supports approved and all status filters and optional derivatives', async () => {
    const f = setupFixture();
    const outApproved = await makeTempDir();
    const outAll = await makeTempDir();
    try {
      const approvedRes = await exportMedia({
        db: f.db,
        storage: f.storage,
        outDir: outApproved,
        status: 'approved',
        includeDb: false,
        log: logger,
      });
      expect(approvedRes.totalRows).toBe(1);
      expect(approvedRes.entries[0]?.id).toBe(f.approvedPhoto.id);
      expect(approvedRes.dbPath).toBeNull();

      const allRes = await exportMedia({
        db: f.db,
        storage: f.storage,
        outDir: outAll,
        status: 'all',
        includeDerivatives: true,
        log: logger,
      });
      expect(allRes.totalRows).toBe(5);
      // 5 raw + 1 distinct web (m_02_hidden_video) + 2 thumbs (m_01, m_02) = 8 files
      expect(allRes.downloadedFiles).toBe(8);
      const hiddenEntry = allRes.entries.find((e) => e.id === f.hiddenVideo.id)!;
      expect(hiddenEntry.localWebPath).toBe(
        path.join('web', f.table2.code, `20261202-180531_${f.hiddenVideo.id}.mp4`),
      );
      expect(hiddenEntry.localThumbPath).toBe(
        path.join('thumbs', f.table2.code, `20261202-180531_${f.hiddenVideo.id}.jpg`),
      );
      const photoEntry = allRes.entries.find((e) => e.id === f.approvedPhoto.id)!;
      expect(photoEntry.localWebPath).toBeNull(); // skipped because web_key === raw_key
      expect(photoEntry.localThumbPath).toBe(
        path.join('thumbs', f.table1.code, `20261202-180530_${f.approvedPhoto.id}.jpg`),
      );
    } finally {
      f.db.close();
    }
  });

  it('resumes by skipping existing files unless overwrite is enabled', async () => {
    const f = setupFixture();
    const outDir = await makeTempDir();
    try {
      const first = await exportMedia({ db: f.db, storage: f.storage, outDir, log: logger });
      expect(first.downloadedFiles).toBe(3);

      const second = await exportMedia({ db: f.db, storage: f.storage, outDir, log: logger });
      expect(second.downloadedFiles).toBe(0);
      expect(second.skippedFiles).toBe(3);

      const third = await exportMedia({
        db: f.db,
        storage: f.storage,
        outDir,
        overwrite: true,
        log: logger,
      });
      expect(third.downloadedFiles).toBe(3);
      expect(third.skippedFiles).toBe(0);
    } finally {
      f.db.close();
    }
  });

  it('records per-file failures without aborting export or leaving .tmp files', async () => {
    const f = setupFixture();
    const outDir = await makeTempDir();
    try {
      const origDownload = f.storage.downloadToFile.bind(f.storage);
      f.storage.downloadToFile = async (key, dest) => {
        if (key === f.hiddenVideo.rawKey) {
          throw new Error('simulated network reset (HTTP 503)');
        }
        return origDownload(key, dest);
      };
      f.storage.objects.delete(f.pendingFeatured.rawKey);

      const res = await exportMedia({ db: f.db, storage: f.storage, outDir, log: logger });

      expect(res.downloadedFiles).toBe(1);
      expect(res.failures).toHaveLength(2);
      expect(res.missingKeys).toBe(1);
      expect(res.entries[0]?.localRawPath).not.toBeNull();
      expect(res.entries[1]?.localRawPath).toBeNull();
      expect(res.entries[2]?.localRawPath).toBeNull();

      const files = await listAllFiles(outDir);
      expect(files.some((file) => file.endsWith('.tmp'))).toBe(false);
    } finally {
      f.db.close();
    }
  });
});
