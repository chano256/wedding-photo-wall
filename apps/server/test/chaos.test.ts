import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AdminMediaList, DisplayPlaylist } from '@wedding/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminConfig } from '../src/admin/config';
import { createApp } from '../src/app';
import { createDatabaseBackup } from '../src/backup';
import { createStaleUploadCleanup } from '../src/cleanup';
import { openDatabase } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { createLogger } from '../src/logger';
import { seedTables } from '../src/tables';
import { InvalidVideoError, type VideoProcessor } from '../src/video/ffmpeg';
import { createVideoWorker } from '../src/worker';
import { MemoryStorage, SAMPLE_BYTES } from './memory-storage';

const T0 = 1_800_000_000_000;
const PASSCODE = 'chaos-test-passcode-12';
const ADMIN: AdminConfig = {
  enabled: true,
  passcode: PASSCODE,
  sessionSecret: Buffer.from('c'.repeat(32)),
  sessionTtlMs: 12 * 3_600_000,
};
const logger = createLogger('silent');

describe('chaos scenarios (real SQLite file + MemoryStorage)', () => {
  const tempRoots: string[] = [];

  afterEach(async () => {
    for (const dir of tempRoots.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function makeEnv() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wedding-chaos-test-'));
    tempRoots.push(dir);
    const dbPath = path.join(dir, 'wedding.db');
    const backupDir = path.join(dir, 'backups');
    const workerTmp = path.join(dir, 'worker-tmp');
    await fs.mkdir(workerTmp, { recursive: true });

    const storage = new MemoryStorage();
    const clock = { now: T0 };

    const db0 = openDatabase(dbPath);
    runMigrations(db0);
    const tableCode = seedTables(db0, { count: 1 }).created[0]!.code;
    db0.close();

    const bootServer = () => {
      const db = openDatabase(dbPath);
      const app = createApp({
        config: { WEB_DIST_DIR: undefined, APP_VERSION: 'chaos-test' },
        db,
        storage,
        logger,
        admin: ADMIN,
        clock: () => clock.now,
        uploads: { now: () => clock.now },
      });
      return { db, app };
    };

    return { dir, dbPath, backupDir, workerTmp, storage, clock, tableCode, bootServer };
  }

  const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0];

  it('recovers from server crash mid-upload and cleans up abandoned uploads on restart', async () => {
    const env = await makeEnv();

    // Server instance #1: guest A completes PUT before crash; guest B abandons mid-PUT.
    const s1 = env.bootServer();
    const initA = await s1.app.request('/api/uploads/init', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tableCode: env.tableCode, kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500 }),
    });
    const cookieA = cookieOf(initA)!;
    const { mediaId: idA } = (await initA.json()) as { mediaId: string };
    const keyA = (s1.db.prepare('SELECT raw_key FROM media WHERE id = ?').get(idA) as { raw_key: string }).raw_key;
    await env.storage.putObject(keyA, SAMPLE_BYTES.jpeg, 'image/jpeg');

    const initB = await s1.app.request('/api/uploads/init', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tableCode: env.tableCode, kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500 }),
    });
    const { mediaId: idB } = (await initB.json()) as { mediaId: string };
    const keyB = (s1.db.prepare('SELECT raw_key FROM media WHERE id = ?').get(idB) as { raw_key: string }).raw_key;
    await env.storage.putObject(keyB, SAMPLE_BYTES.jpeg, 'image/jpeg');
    // Backdate guest B's abandoned upload past stale threshold.
    s1.db.prepare('UPDATE media SET created_at = ? WHERE id = ?').run(T0 - 40 * 60_000, idB);

    // Simulate crash by closing instance #1 before /complete.
    s1.db.close();

    // Server instance #2 boots on the same SQLite DB.
    const s2 = env.bootServer();
    try {
      // Guest A retries /complete -> succeeds without duplicating the row.
      const retryRes = await s2.app.request(`/api/uploads/${idA}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieA },
        body: '{}',
      });
      expect(retryRes.status).toBe(200);
      expect(await retryRes.json()).toEqual({ mediaId: idA, status: 'pending' });
      expect((s2.db.prepare('SELECT COUNT(*) AS n FROM media').get() as { n: number }).n).toBe(2);

      // Cleanup removes guest B's abandoned upload while leaving guest A's pending upload intact.
      const cleanup = createStaleUploadCleanup({
        db: s2.db,
        storage: env.storage,
        logger,
        now: () => env.clock.now,
        staleAfterMs: 30 * 60_000,
      });
      expect(await cleanup.runOnce()).toEqual({ expired: 1, failed: 0 });
      expect((s2.db.prepare('SELECT status FROM media WHERE id = ?').get(idB) as { status: string }).status).toBe(
        'rejected',
      );
      expect(env.storage.objects.has(keyB)).toBe(false);
      expect(env.storage.objects.has(keyA)).toBe(true);
    } finally {
      s2.db.close();
    }
  });

  it('reclaims and finishes a video job after worker restart mid-transcode', async () => {
    const env = await makeEnv();
    const s1 = env.bootServer();

    const init = await s1.app.request('/api/uploads/init', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tableCode: env.tableCode, kind: 'video', contentType: 'video/mp4', sizeBytes: 1000 }),
    });
    const cookie = cookieOf(init)!;
    const { mediaId } = (await init.json()) as { mediaId: string };
    const rawKey = `raw/${mediaId}.mp4`;
    await env.storage.putObject(rawKey, SAMPLE_BYTES.mp4, 'video/mp4');
    expect(
      (
        await s1.app.request(`/api/uploads/${mediaId}/complete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: '{}',
        })
      ).status,
    ).toBe(200);

    // Simulate worker #1 crashing mid-transcode after claiming the job.
    s1.db.prepare("UPDATE jobs SET state = 'running', attempts = 1, updated_at = ? WHERE media_id = ?").run(
      T0,
      mediaId,
    );
    s1.db.close();

    // Worker #2 boots on the same SQLite DB.
    const s2 = env.bootServer();
    try {
      const processor: VideoProcessor = {
        probe: async () => ({ durationSeconds: 5.2, width: 1280, height: 720 }),
        transcode: async (_in, out) => {
          await fs.writeFile(out, SAMPLE_BYTES.mp4);
          return { width: 1280, height: 720 };
        },
        extractThumbnail: async (_in, out) => {
          await fs.writeFile(out, SAMPLE_BYTES.jpeg);
        },
      };
      const worker = createVideoWorker({
        db: s2.db,
        storage: env.storage,
        logger,
        processor,
        tempDir: env.workerTmp,
        now: () => env.clock.now,
      });

      expect(worker.reclaimStaleJobs()).toBe(1);
      expect(await worker.runOnce()).toBe(true);

      const media = s2.db.prepare('SELECT status, web_key, thumb_key FROM media WHERE id = ?').get(mediaId) as {
        status: string;
        web_key: string | null;
        thumb_key: string | null;
      };
      const job = s2.db.prepare('SELECT state, attempts FROM jobs WHERE media_id = ?').get(mediaId) as {
        state: string;
        attempts: number;
      };
      expect(media).toEqual({
        status: 'pending',
        web_key: `web/${mediaId}.mp4`,
        thumb_key: `thumb/${mediaId}.jpg`,
      });
      expect(job).toEqual({ state: 'done', attempts: 2 });
      expect(env.storage.objects.has(`web/${mediaId}.mp4`)).toBe(true);
      expect(env.storage.objects.has(`thumb/${mediaId}.jpg`)).toBe(true);
    } finally {
      s2.db.close();
    }
  });

  it('handles storage quota full (507) on completion, video worker, and SQLite S3 backups', async () => {
    const env = await makeEnv();
    const s = env.bootServer();
    try {
      // 1. Upload completion returns 503 retryable when storage fails, then succeeds once recovered.
      const init = await s.app.request('/api/uploads/init', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tableCode: env.tableCode, kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500 }),
      });
      const cookie = cookieOf(init)!;
      const { mediaId } = (await init.json()) as { mediaId: string };
      await env.storage.putObject(`raw/${mediaId}.jpg`, SAMPLE_BYTES.jpeg, 'image/jpeg');

      env.storage.failHead = true;
      const unavailable = await s.app.request(`/api/uploads/${mediaId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: '{}',
      });
      expect(unavailable.status).toBe(503);

      env.storage.failHead = false;
      const recovered = await s.app.request(`/api/uploads/${mediaId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: '{}',
      });
      expect(recovered.status).toBe(200);

      // 2. Video worker fails cleanly after 3 attempts on storage put failure and preserves raw_key.
      const vInit = await s.app.request('/api/uploads/init', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tableCode: env.tableCode, kind: 'video', contentType: 'video/mp4', sizeBytes: 500 }),
      });
      const vCookie = cookieOf(vInit)!;
      const { mediaId: vId } = (await vInit.json()) as { mediaId: string };
      await env.storage.putObject(`raw/${vId}.mp4`, SAMPLE_BYTES.mp4, 'video/mp4');
      await s.app.request(`/api/uploads/${vId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: vCookie },
        body: '{}',
      });

      const workerErrors: unknown[] = [];
      const worker = createVideoWorker({
        db: s.db,
        storage: env.storage,
        logger,
        tempDir: env.workerTmp,
        now: () => env.clock.now,
        retryDelayMs: (a) => a * 1000,
        onError: (e) => workerErrors.push(e),
        processor: {
          probe: async () => ({ durationSeconds: 4, width: 1280, height: 720 }),
          transcode: async (_i, o) => {
            await fs.writeFile(o, SAMPLE_BYTES.mp4);
            return { width: 1280, height: 720 };
          },
          extractThumbnail: async (_i, o) => {
            await fs.writeFile(o, SAMPLE_BYTES.jpeg);
          },
        },
      });
      env.storage.failPut = true;
      for (let i = 1; i <= 3; i++) {
        expect(await worker.runOnce()).toBe(true);
        env.clock.now += i * 1000;
      }
      expect(workerErrors).toHaveLength(1);
      expect((s.db.prepare('SELECT state FROM jobs WHERE media_id = ?').get(vId) as { state: string }).state).toBe(
        'failed',
      );
      expect(env.storage.objects.has(`raw/${vId}.mp4`)).toBe(true);

      // 3. Database backup keeps local snapshot when S3 upload fails.
      const backupErrors: unknown[] = [];
      const backup = createDatabaseBackup({
        db: s.db,
        storage: env.storage,
        logger,
        backupDir: env.backupDir,
        uploadToS3: true,
        now: () => env.clock.now,
        onError: (e) => backupErrors.push(e),
      });
      const bRes = await backup.runOnce();
      expect(bRes).not.toBeNull();
      expect(bRes!.bytes).toBeGreaterThan(0);
      expect(bRes!.s3Error).toContain('storage down');
      expect(backupErrors).toHaveLength(1);
      const localStat = await fs.stat(bRes!.localPath);
      expect(localStat.size).toBe(bRes!.bytes);
    } finally {
      s.db.close();
    }
  });

  it('rejects fake videos, corrupt videos, and 60s videos and never exposes them on admin or display', async () => {
    const env = await makeEnv();
    const s = env.bootServer();
    try {
      const uploadVideo = async (bytes: Uint8Array) => {
        const init = await s.app.request('/api/uploads/init', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ tableCode: env.tableCode, kind: 'video', contentType: 'video/mp4', sizeBytes: bytes.length }),
        });
        const cookie = cookieOf(init)!;
        const { mediaId } = (await init.json()) as { mediaId: string };
        await env.storage.putObject(`raw/${mediaId}.mp4`, bytes, 'video/mp4');
        const completeRes = await s.app.request(`/api/uploads/${mediaId}/complete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: '{}',
        });
        return { mediaId, completeRes };
      };

      // 1. Disguised HTML fails magic-byte sniffing immediately at /complete.
      const fake = await uploadVideo(SAMPLE_BYTES.html);
      expect(fake.completeRes.status).toBe(422);
      expect(env.storage.objects.has(`raw/${fake.mediaId}.mp4`)).toBe(false);

      // 2. Corrupt MP4 header & 3. 60-second MP4 both pass /complete into processing, then get rejected by worker.
      const corrupt = await uploadVideo(SAMPLE_BYTES.mp4);
      const tooLong = await uploadVideo(SAMPLE_BYTES.mp4);
      expect(corrupt.completeRes.status).toBe(200);
      expect(tooLong.completeRes.status).toBe(200);

      let probeCount = 0;
      const worker = createVideoWorker({
        db: s.db,
        storage: env.storage,
        logger,
        tempDir: env.workerTmp,
        now: () => env.clock.now,
        processor: {
          probe: async () => {
            probeCount += 1;
            if (probeCount === 1) throw new InvalidVideoError('corrupt', 'moov atom missing');
            return { durationSeconds: 60.0, width: 1920, height: 1080 };
          },
          transcode: async () => {
            throw new Error('transcode should never run for invalid videos');
          },
          extractThumbnail: async () => {
            throw new Error('extractThumbnail should never run for invalid videos');
          },
        },
      });

      expect(await worker.runOnce()).toBe(true);
      expect(await worker.runOnce()).toBe(true);

      for (const id of [fake.mediaId, corrupt.mediaId, tooLong.mediaId]) {
        expect((s.db.prepare('SELECT status FROM media WHERE id = ?').get(id) as { status: string }).status).toBe(
          'rejected',
        );
        expect(env.storage.objects.has(`raw/${id}.mp4`)).toBe(false);
      }

      const playlist = (await (await s.app.request('/api/display/playlist')).json()) as DisplayPlaylist;
      expect(playlist.items).toEqual([]);

      const login = await s.app.request('/api/admin/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passcode: PASSCODE }),
      });
      const adminCookie = cookieOf(login)!;
      const pending = (await (
        await s.app.request('/api/admin/media?status=pending', { headers: { cookie: adminCookie } })
      ).json()) as AdminMediaList;
      expect(pending.items).toEqual([]);
      expect(pending.counts.rejected).toBe(3);
    } finally {
      s.db.close();
    }
  });
});
