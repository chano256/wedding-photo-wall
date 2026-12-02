import { LIMITS } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createLogger } from '../src/logger';
import { MEDIA_ID_PATTERN } from '../src/ids';
import type { UploadLimits } from '../src/routes/uploads';
import { DEFAULT_UPLOAD_LIMITS } from '../src/routes/uploads';
import { seedTables } from '../src/tables';
import { freshDb } from './helpers';
import { MemoryStorage, SAMPLE_BYTES } from './memory-storage';

const logger = createLogger('silent');
const T0 = 1_800_000_000_000;

interface Setup {
  limits?: UploadLimits;
  trustProxy?: boolean;
}

function setup(options: Setup = {}) {
  const db = freshDb();
  const storage = new MemoryStorage();
  const clock = { now: T0 };
  const tableCode = seedTables(db, { count: 1 }).created[0]!.code;
  const app = createApp({
    config: { WEB_DIST_DIR: undefined, APP_VERSION: 'test', TRUST_PROXY: options.trustProxy },
    db,
    storage,
    logger,
    uploads: { now: () => clock.now, ...(options.limits ? { limits: options.limits } : {}) },
  });

  const post = (path: string, body: unknown, cookie?: string, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  const photoInit = { tableCode, kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500_000 };
  const videoInit = { tableCode, kind: 'video', contentType: 'video/mp4', sizeBytes: 8_000_000 };

  const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0];

  /** init, then play the browser's part: PUT the bytes with the given stored Content-Type. */
  async function upload(
    init: Record<string, unknown>,
    file: { bytes: Uint8Array; contentType?: string },
    cookie?: string,
  ) {
    const res = await post('/api/uploads/init', init, cookie);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { mediaId: string };
    const deviceCookie = cookie ?? cookieOf(res)!;
    const row = db.prepare('SELECT raw_key FROM media WHERE id = ?').get(body.mediaId) as { raw_key: string };
    await storage.putObject(row.raw_key, file.bytes, file.contentType ?? (init.contentType as string));
    return { mediaId: body.mediaId, rawKey: row.raw_key, cookie: deviceCookie };
  }

  const complete = (mediaId: string, cookie?: string) => post(`/api/uploads/${mediaId}/complete`, {}, cookie);
  const mediaRow = (id: string) =>
    db.prepare('SELECT status, size_bytes, approved_at, device_id FROM media WHERE id = ?').get(id) as
      | { status: string; size_bytes: number; approved_at: number | null; device_id: string }
      | undefined;
  const jobCount = (mediaId?: string) =>
    (mediaId
      ? (db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE media_id = ?').get(mediaId) as { n: number })
      : (db.prepare('SELECT COUNT(*) AS n FROM jobs').get() as { n: number })
    ).n;

  return { app, db, storage, clock, post, photoInit, videoInit, cookieOf, upload, complete, mediaRow, jobCount, tableCode };
}

describe('POST /api/uploads/init', () => {
  it('issues a presigned PUT and records the upload', async () => {
    const t = setup();
    const res = await t.post('/api/uploads/init', t.photoInit);
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');

    const body = (await res.json()) as {
      mediaId: string;
      upload: { url: string; method: string; headers: Record<string, string> };
    };
    expect(body.mediaId).toMatch(MEDIA_ID_PATTERN);
    expect(body.upload.method).toBe('PUT');
    expect(body.upload.headers).toEqual({ 'Content-Type': 'image/jpeg' });
    expect(body.upload.url).toContain(`/raw/${body.mediaId}.jpg`);

    const row = t.db.prepare('SELECT * FROM media WHERE id = ?').get(body.mediaId) as Record<string, unknown>;
    expect(row).toMatchObject({
      status: 'uploading',
      kind: 'photo',
      is_featured: 0,
      content_type: 'image/jpeg',
      size_bytes: 500_000,
      created_at: T0,
      raw_key: `raw/${body.mediaId}.jpg`,
    });
    expect(row.device_id).toBeTruthy();
  });

  it('gives each new device an anonymous HttpOnly cookie, and reuses it', async () => {
    const t = setup();
    const first = await t.post('/api/uploads/init', t.photoInit);
    const setCookie = first.headers.get('set-cookie')!;
    expect(setCookie).toMatch(/^wd=[A-Za-z0-9_-]{16,}/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).not.toMatch(/Secure/i); // plain http on the local network

    const second = await t.post('/api/uploads/init', t.photoInit, t.cookieOf(first));
    expect(second.headers.get('set-cookie')).toBeNull();
    const devices = t.db.prepare('SELECT DISTINCT device_id FROM media').all();
    expect(devices).toHaveLength(1);
  });

  it('marks the cookie Secure when the request came over https', async () => {
    const t = setup();
    const res = await t.post('/api/uploads/init', t.photoInit, undefined, { 'x-forwarded-proto': 'https' });
    expect(res.headers.get('set-cookie')).toMatch(/Secure/i);
  });

  it('ignores a malformed device cookie instead of trusting it', async () => {
    const t = setup();
    const res = await t.post('/api/uploads/init', t.photoInit, 'wd=../../etc/passwd');
    expect(res.status).toBe(201);
    expect(res.headers.get('set-cookie')).toMatch(/^wd=[A-Za-z0-9_-]{16,}/);
  });

  it('accepts videos with the right extension', async () => {
    const t = setup();
    const res = await t.post('/api/uploads/init', t.videoInit);
    const { mediaId } = (await res.json()) as { mediaId: string };
    expect(t.db.prepare('SELECT raw_key FROM media WHERE id = ?').get(mediaId)).toEqual({ raw_key: `raw/${mediaId}.mp4` });
  });

  it('rejects invalid JSON, invalid input and oversized bodies', async () => {
    const t = setup();
    expect((await t.post('/api/uploads/init', '{nope')).status).toBe(400);

    const heic = await t.post('/api/uploads/init', { ...t.photoInit, contentType: 'image/heic' });
    expect(heic.status).toBe(400);
    const body = (await heic.json()) as { error: string; issues: { path: string }[] };
    expect(body.error).toBe('invalid_request');
    expect(body.issues.map((i) => i.path)).toContain('contentType');

    const tooBig = await t.post('/api/uploads/init', { ...t.photoInit, sizeBytes: LIMITS.maxPhotoBytes + 1 });
    expect(tooBig.status).toBe(400);

    const huge = await t.post('/api/uploads/init', { ...t.photoInit, padding: 'x'.repeat(10_000) });
    expect(huge.status).toBe(413);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 0 });
  });

  it('returns 404 for an unknown table code', async () => {
    const t = setup();
    const res = await t.post('/api/uploads/init', { ...t.photoInit, tableCode: 'zzzzzzzz' });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('unknown_table');
  });

  it('returns 409 while uploads are paused, and works again afterwards', async () => {
    const t = setup();
    t.db.prepare("UPDATE settings SET value = 'true' WHERE key = 'uploads_paused'").run();
    const paused = await t.post('/api/uploads/init', t.photoInit);
    expect(paused.status).toBe(409);
    expect(((await paused.json()) as { error: string }).error).toBe('uploads_paused');

    t.db.prepare("UPDATE settings SET value = 'false' WHERE key = 'uploads_paused'").run();
    expect((await t.post('/api/uploads/init', t.photoInit)).status).toBe(201);
  });

  describe('rate limits', () => {
    const limits: UploadLimits = {
      perDevice: { max: 2, windowMs: 60_000 },
      global: { max: 1000, windowMs: 60_000 },
    };

    it('limits each device, tells it when to retry, and recovers', async () => {
      const t = setup({ limits });
      const first = await t.post('/api/uploads/init', t.photoInit);
      const cookie = t.cookieOf(first)!;
      expect((await t.post('/api/uploads/init', t.photoInit, cookie)).status).toBe(201);

      const limited = await t.post('/api/uploads/init', t.photoInit, cookie);
      expect(limited.status).toBe(429);
      expect(limited.headers.get('retry-after')).toBe('60');
      expect(((await limited.json()) as { error: string }).error).toBe('rate_limited');

      // Another guest on the same Wi-Fi (same IP) is not affected.
      expect((await t.post('/api/uploads/init', t.photoInit)).status).toBe(201);

      t.clock.now += 61_000;
      expect((await t.post('/api/uploads/init', t.photoInit, cookie)).status).toBe(201);
    });

    it('applies a global ceiling across devices', async () => {
      const t = setup({
        limits: { perDevice: { max: 100, windowMs: 60_000 }, global: { max: 2, windowMs: 60_000 } },
      });
      expect((await t.post('/api/uploads/init', t.photoInit)).status).toBe(201);
      expect((await t.post('/api/uploads/init', t.photoInit)).status).toBe(201);
      const limited = await t.post('/api/uploads/init', t.photoInit);
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    });

    it('does not consume a global slot when the per-device limit already refused', async () => {
      const t = setup({
        limits: { perDevice: { max: 1, windowMs: 60_000 }, global: { max: 2, windowMs: 60_000 } },
      });
      const cookie = t.cookieOf(await t.post('/api/uploads/init', t.photoInit))!;
      for (let i = 0; i < 5; i++) expect((await t.post('/api/uploads/init', t.photoInit, cookie)).status).toBe(429);
      expect((await t.post('/api/uploads/init', t.photoInit)).status).toBe(201); // second global slot still free
    });

    it('enforces a per-IP ceiling across devices only when trustProxy is enabled', async () => {
      const limits: UploadLimits = {
        perDevice: { max: 100, windowMs: 60_000 },
        perIp: { max: 2, windowMs: 60_000 },
        global: { max: 100, windowMs: 60_000 },
      };

      const untrusted = setup({ limits, trustProxy: false });
      for (let i = 0; i < 4; i++) {
        expect(
          (await untrusted.post('/api/uploads/init', untrusted.photoInit, undefined, { 'cf-connecting-ip': '203.0.113.5' }))
            .status,
        ).toBe(201);
      }

      const trusted = setup({ limits, trustProxy: true });
      expect((await trusted.post('/api/uploads/init', trusted.photoInit, undefined, { 'cf-connecting-ip': '203.0.113.5' })).status).toBe(201);
      expect((await trusted.post('/api/uploads/init', trusted.photoInit, undefined, { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' })).status).toBe(201);
      const blocked = await trusted.post('/api/uploads/init', trusted.photoInit, undefined, { 'cf-connecting-ip': '203.0.113.5' });
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

      // A different IP is unaffected.
      expect((await trusted.post('/api/uploads/init', trusted.photoInit, undefined, { 'x-forwarded-for': '203.0.113.9' })).status).toBe(201);
    });

    it('uses a fair 10-per-10-min default per-device limit while allowing 200+ on shared venue Wi-Fi', () => {
      expect(DEFAULT_UPLOAD_LIMITS.perDevice).toEqual({ max: 10, windowMs: 10 * 60_000 });
      expect(DEFAULT_UPLOAD_LIMITS.perIp?.max).toBeGreaterThanOrEqual(200);
      expect(DEFAULT_UPLOAD_LIMITS.global.max).toBeGreaterThanOrEqual(200);
    });
  });
});

describe('storage links follow the address the browser used', () => {
  const build = (publicStoragePort?: number) => {
    const db = freshDb();
    const storage = new MemoryStorage();
    const code = seedTables(db, { count: 1 }).created[0]!.code;
    const app = createApp({
      config: { WEB_DIST_DIR: undefined, APP_VERSION: 'test' },
      db,
      storage,
      logger,
      publicStoragePort,
      uploads: { now: () => T0 },
    });
    const init = (headers: Record<string, string>) =>
      app.request('/api/uploads/init', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ tableCode: code, kind: 'photo', contentType: 'image/jpeg', sizeBytes: 1000 }),
      });
    return { init };
  };
  const urlOf = async (res: Response) => ((await res.json()) as { upload: { url: string } }).upload.url;

  it('uses the host the browser used (office, home, localhost) on the storage port', async () => {
    const { init } = build(9000);
    expect(await urlOf(await init({ 'x-forwarded-host': '192.168.101.104:5173' }))).toMatch(/^http:\/\/192\.168\.101\.104:9000\//);
    expect(await urlOf(await init({ host: 'localhost:3000' }))).toMatch(/^http:\/\/localhost:9000\//);
  });

  it('keeps the configured address when the feature is off, or the host header is unusable', async () => {
    expect(await urlOf(await build().init({ 'x-forwarded-host': '192.168.101.104:5173' }))).toMatch(/^http:\/\/storage\.test\//);
    expect(await urlOf(await build(9000).init({ 'x-forwarded-host': 'evil.example/path?x=y' }))).toMatch(/^http:\/\/storage\.test\//);
  });
});

describe('first-time guests and simultaneous uploads', () => {
  it('share one device when the page was loaded first, so every upload can finish', async () => {
    const t = setup();
    const page = await t.app.request(`/api/tables/${t.tableCode}`);
    const cookie = t.cookieOf(page)!;

    // Two uploads started at the same moment, as when a guest picks several photos at once.
    const [a, b] = await Promise.all([t.post('/api/uploads/init', t.photoInit, cookie), t.post('/api/uploads/init', t.photoInit, cookie)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.headers.get('set-cookie')).toBeNull();
    expect(b.headers.get('set-cookie')).toBeNull();

    const ids = [(await a.json()) as { mediaId: string }, (await b.json()) as { mediaId: string }].map((x) => x.mediaId);
    expect(new Set(ids.map((id) => t.mediaRow(id)?.device_id)).size).toBe(1);

    for (const id of ids) {
      const key = (t.db.prepare('SELECT raw_key FROM media WHERE id = ?').get(id) as { raw_key: string }).raw_key;
      await t.storage.putObject(key, SAMPLE_BYTES.jpeg, 'image/jpeg');
      expect((await t.complete(id, cookie)).status).toBe(200);
    }
  });
});

describe('POST /api/uploads/:id/complete', () => {
  it('moves an uploaded photo to pending and records its real size', async () => {
    const t = setup();
    const up = await t.upload(t.photoInit, { bytes: SAMPLE_BYTES.jpeg });
    const res = await t.complete(up.mediaId, up.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mediaId: up.mediaId, status: 'pending' });
    expect(t.mediaRow(up.mediaId)).toMatchObject({ status: 'pending', size_bytes: SAMPLE_BYTES.jpeg.length, approved_at: null });
    expect(t.jobCount()).toBe(0);
  });

  it('never approves anything automatically, even if an old auto-approve setting exists', async () => {
    const t = setup();
    t.db.prepare("INSERT INTO settings (key, value) VALUES ('auto_approve_photos', 'true')").run();
    const up = await t.upload({ ...t.photoInit, contentType: 'image/png' }, { bytes: SAMPLE_BYTES.png });
    const res = await t.complete(up.mediaId, up.cookie);
    expect(await res.json()).toEqual({ mediaId: up.mediaId, status: 'pending' });
    expect(t.mediaRow(up.mediaId)).toMatchObject({ status: 'pending', approved_at: null });
  });

  it('queues a processing job for videos instead of approving them', async () => {
    const t = setup();
    const up = await t.upload(t.videoInit, { bytes: SAMPLE_BYTES.mp4 });
    const res = await t.complete(up.mediaId, up.cookie);
    expect(await res.json()).toEqual({ mediaId: up.mediaId, status: 'processing' });
    expect(t.db.prepare('SELECT media_id, type, state FROM jobs').all()).toEqual([
      { media_id: up.mediaId, type: 'process_video', state: 'queued' },
    ]);
  });

  it('accepts iPhone QuickTime videos', async () => {
    const t = setup();
    const up = await t.upload({ ...t.videoInit, contentType: 'video/quicktime' }, { bytes: SAMPLE_BYTES.mov });
    expect(((await (await t.complete(up.mediaId, up.cookie)).json()) as { status: string }).status).toBe('processing');
  });

  it('is idempotent: retrying completion changes nothing and queues no second job', async () => {
    const t = setup();
    const up = await t.upload(t.videoInit, { bytes: SAMPLE_BYTES.mp4 });
    await t.complete(up.mediaId, up.cookie);
    const again = await t.complete(up.mediaId, up.cookie);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ mediaId: up.mediaId, status: 'processing' });
    expect(t.jobCount()).toBe(1);
  });

  describe('ownership', () => {
    it('hides other guests uploads, unknown ids, malformed ids and missing cookies behind the same 404', async () => {
      const t = setup();
      const up = await t.upload(t.photoInit, { bytes: SAMPLE_BYTES.jpeg });
      const stranger = t.cookieOf(await t.post('/api/uploads/init', t.photoInit))!;

      for (const res of [
        await t.complete(up.mediaId, stranger),
        await t.complete(up.mediaId, undefined),
        await t.complete('0'.repeat(26), up.cookie),
        await t.complete('not-an-id', up.cookie),
      ]) {
        expect(res.status).toBe(404);
        expect(((await res.json()) as { error: string }).error).toBe('not_found');
      }
      expect(t.mediaRow(up.mediaId)?.status).toBe('uploading');
    });
  });

  it('asks the client to retry when the file has not arrived yet, without rejecting it', async () => {
    const t = setup();
    const init = await t.post('/api/uploads/init', t.photoInit);
    const { mediaId } = (await init.json()) as { mediaId: string };
    const cookie = t.cookieOf(init)!;

    const early = await t.complete(mediaId, cookie);
    expect(early.status).toBe(409);
    expect(((await early.json()) as { error: string }).error).toBe('upload_incomplete');
    expect(t.mediaRow(mediaId)?.status).toBe('uploading');

    const key = (t.db.prepare('SELECT raw_key FROM media WHERE id = ?').get(mediaId) as { raw_key: string }).raw_key;
    await t.storage.putObject(key, SAMPLE_BYTES.jpeg, 'image/jpeg');
    expect((await t.complete(mediaId, cookie)).status).toBe(200);
  });

  it('answers 503 and keeps the upload retryable when storage is unreachable', async () => {
    const t = setup();
    const up = await t.upload(t.photoInit, { bytes: SAMPLE_BYTES.jpeg });
    t.storage.failHead = true;
    const res = await t.complete(up.mediaId, up.cookie);
    expect(res.status).toBe(503);
    expect(t.mediaRow(up.mediaId)?.status).toBe('uploading');

    t.storage.failHead = false;
    t.storage.failRead = true;
    expect((await t.complete(up.mediaId, up.cookie)).status).toBe(503);
    expect(t.mediaRow(up.mediaId)?.status).toBe('uploading');

    t.storage.failRead = false;
    expect((await t.complete(up.mediaId, up.cookie)).status).toBe(200);
  });

  describe('never trusts the client', () => {
    async function expectRejected(
      t: ReturnType<typeof setup>,
      up: { mediaId: string; rawKey: string; cookie: string },
      reason: string,
    ) {
      const res = await t.complete(up.mediaId, up.cookie);
      expect(res.status).toBe(422);
      const body = (await res.json()) as { error: string; reason: string };
      expect(body).toMatchObject({ error: 'upload_rejected', reason });
      expect(t.mediaRow(up.mediaId)?.status).toBe('rejected');
      expect(t.storage.objects.has(up.rawKey)).toBe(false); // object deleted
      expect(t.jobCount(up.mediaId)).toBe(0);

      // Replaying completion stays rejected.
      const replay = await t.complete(up.mediaId, up.cookie);
      expect(replay.status).toBe(422);
    }

    it('rejects an empty file', async () => {
      const t = setup();
      await expectRejected(t, await t.upload(t.photoInit, { bytes: new Uint8Array(0) }), 'empty');
    });

    it('enforces the size cap on the actual size, not the declared one', async () => {
      const t = setup();
      const huge = new Uint8Array(LIMITS.maxPhotoBytes + 1);
      huge.set(SAMPLE_BYTES.jpeg);
      // Declared 500 KB in init, but the browser uploaded far more.
      await expectRejected(t, await t.upload(t.photoInit, { bytes: huge }), 'too_large');
    });

    it('applies the larger video cap to videos only', async () => {
      const t = setup();
      const video = new Uint8Array(LIMITS.maxPhotoBytes + 1024);
      video.set(SAMPLE_BYTES.mp4);
      const ok = await t.upload(t.videoInit, { bytes: video });
      expect(((await (await t.complete(ok.mediaId, ok.cookie)).json()) as { status: string }).status).toBe('processing');

      const tooBig = new Uint8Array(LIMITS.maxVideoBytes + 1);
      tooBig.set(SAMPLE_BYTES.mp4);
      await expectRejected(t, await t.upload(t.videoInit, { bytes: tooBig }, ok.cookie), 'too_large');
    });

    it('rejects when the stored Content-Type differs from what was declared', async () => {
      const t = setup();
      // The storage server did not enforce the signed header, so the guest sent text/html instead.
      await expectRejected(t, await t.upload(t.photoInit, { bytes: SAMPLE_BYTES.jpeg, contentType: 'text/html' }), 'wrong_type');
    });

    it('rejects content whose bytes are not what was claimed', async () => {
      const t = setup();
      await expectRejected(t, await t.upload(t.photoInit, { bytes: SAMPLE_BYTES.html }), 'wrong_type'); // "jpeg" that is HTML
      await expectRejected(t, await t.upload(t.videoInit, { bytes: SAMPLE_BYTES.jpeg }), 'wrong_type'); // "video" that is a photo
      await expectRejected(t, await t.upload(t.photoInit, { bytes: SAMPLE_BYTES.mp4 }), 'wrong_type'); // "photo" that is a video
      await expectRejected(t, await t.upload(t.photoInit, { bytes: SAMPLE_BYTES.heic }), 'wrong_type'); // HEIC still
    });
  });
});

describe('routing', () => {
  it('only exposes POST', async () => {
    const t = setup();
    expect((await t.app.request('/api/uploads/init')).status).toBe(404);
  });
});
