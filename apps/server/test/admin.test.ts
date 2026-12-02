import { DEFAULT_SETTINGS, type AdminMediaList } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import type { AdminConfig } from '../src/admin/config';
import { createApp } from '../src/app';
import { newMediaId } from '../src/ids';
import { createLogger } from '../src/logger';
import { seedTables } from '../src/tables';
import { freshDb } from './helpers';
import { MemoryStorage, SAMPLE_BYTES } from './memory-storage';

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;
const PASSCODE = 'correct-horse-battery';
const ENABLED: AdminConfig = {
  enabled: true,
  passcode: PASSCODE,
  sessionSecret: Buffer.from('k'.repeat(32)),
  sessionTtlMs: 12 * HOUR,
};

function setup(admin: AdminConfig = ENABLED) {
  const db = freshDb();
  const storage = new MemoryStorage();
  const clock = { now: T0 };
  const tables = seedTables(db, { count: 2 }).created;
  const app = createApp({
    config: { WEB_DIST_DIR: undefined, APP_VERSION: 'test' },
    db,
    storage,
    logger: createLogger('silent'),
    admin,
    clock: () => clock.now,
    uploads: { now: () => clock.now },
  });

  const send = (method: string, path: string, opts: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
    app.request(path, {
      method,
      headers: {
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
    });

  const loginBody = { passcode: PASSCODE };
  const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0];
  async function login() {
    const res = await send('POST', '/api/admin/login', { body: loginBody });
    expect(res.status).toBe(200);
    return cookieOf(res)!;
  }

  let n = 0;
  function addMedia(over: Partial<{ id: string; status: string; kind: string; createdAt: number; table: number | null; featured: number; pinned: number | null }> = {}) {
    const createdAt = over.createdAt ?? T0 + ++n;
    const id = over.id ?? newMediaId(createdAt);
    const featured = over.featured ?? 0;
    db.prepare(
      `INSERT INTO media (id, seating_table_id, device_id, kind, status, is_featured, content_type, raw_key, size_bytes, created_at, pinned_at)
       VALUES (@id, @table, 'dev', @kind, @status, @featured, 'image/jpeg', @key, 1234, @createdAt, @pinned)`,
    ).run({
      id,
      table: featured ? null : (over.table === undefined ? tables[0]!.id : over.table),
      kind: over.kind ?? 'photo',
      status: over.status ?? 'pending',
      featured,
      key: `raw/${id}.jpg`,
      createdAt,
      pinned: over.pinned ?? null,
    });
    return id;
  }
  const row = (id: string) =>
    db.prepare('SELECT status, approved_at, pinned_at FROM media WHERE id = ?').get(id) as { status: string; approved_at: number | null; pinned_at: number | null };

  return { app, db, storage, clock, tables, send, login, cookieOf, loginBody, addMedia, row };
}

describe('admin disabled (the default)', () => {
  it('has no admin at all: no login, no data', async () => {
    const t = setup({ enabled: false });
    expect(await (await t.send('GET', '/api/admin/session')).json()).toEqual({ enabled: false, authenticated: false });
    for (const [method, path] of [['POST', '/api/admin/login'], ['GET', '/api/admin/media'], ['GET', '/api/admin/settings']] as const) {
      const res = await t.send(method, path, method === 'POST' ? { body: t.loginBody } : {});
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe('admin_disabled');
    }
  });
});

describe('login and sessions', () => {
  it('starts unauthenticated and becomes authenticated after login', async () => {
    const t = setup();
    expect(await (await t.send('GET', '/api/admin/session')).json()).toEqual({ enabled: true, authenticated: false });
    const cookie = await t.login();
    expect(await (await t.send('GET', '/api/admin/session', { cookie })).json()).toEqual({
      enabled: true,
      authenticated: true,
      user: { id: 1, username: 'couple', displayName: 'Couple', role: 'super' },
    });
  });

  it('sets a locked-down session cookie', async () => {
    const t = setup();
    const res = await t.send('POST', '/api/admin/login', { body: t.loginBody });
    const setCookie = res.headers.get('set-cookie')!;
    expect(setCookie).toMatch(/^wa=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).toMatch(/Path=\/api\/admin/i);
    expect(setCookie).toMatch(/Max-Age=43200/i);
    expect(setCookie).not.toMatch(/Secure/i);
    const https = await t.send('POST', '/api/admin/login', { body: t.loginBody, headers: { 'x-forwarded-proto': 'https' } });
    expect(https.headers.get('set-cookie')).toMatch(/Secure/i);
  });

  it('never caches admin responses', async () => {
    const t = setup();
    expect((await t.send('GET', '/api/admin/session')).headers.get('cache-control')).toBe('no-store');
  });

  it('refuses a wrong passcode without giving a session', async () => {
    const t = setup();
    const res = await t.send('POST', '/api/admin/login', { body: { passcode: 'nope-nope-nope' } });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_credentials');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('locks out after 5 wrong passcodes, even for the right one, for one minute only', async () => {
    const t = setup();
    for (let i = 0; i < 5; i++) {
      expect((await t.send('POST', '/api/admin/login', { body: { passcode: `wrong-guess-${i}` } })).status).toBe(401);
    }
    const locked = await t.send('POST', '/api/admin/login', { body: t.loginBody });
    expect(locked.status).toBe(429);
    expect(locked.headers.get('retry-after')).toBe('60');
    expect(((await locked.json()) as { error: string }).error).toBe('locked_out');

    t.clock.now += 30_000;
    expect((await t.send('POST', '/api/admin/login', { body: t.loginBody })).status).toBe(429);
    t.clock.now += 31_000;
    expect((await t.send('POST', '/api/admin/login', { body: t.loginBody })).status).toBe(200);
  });

  it('a flood of attempts during the lock cannot extend it', async () => {
    const t = setup();
    for (let i = 0; i < 5; i++) await t.send('POST', '/api/admin/login', { body: { passcode: `wrong-guess-${i}` } });
    for (let i = 0; i < 50; i++) expect((await t.send('POST', '/api/admin/login', { body: { passcode: `flood-${i}-xxxxxxxx` } })).status).toBe(429);
    t.clock.now += 61_000;
    expect((await t.send('POST', '/api/admin/login', { body: t.loginBody })).status).toBe(200);
  });

  it('a success clears earlier failures', async () => {
    const t = setup();
    for (let i = 0; i < 4; i++) await t.send('POST', '/api/admin/login', { body: { passcode: `wrong-guess-${i}` } });
    expect((await t.send('POST', '/api/admin/login', { body: t.loginBody })).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await t.send('POST', '/api/admin/login', { body: { passcode: `again-wrong-${i}` } })).status).toBe(401);
    expect((await t.send('POST', '/api/admin/login', { body: t.loginBody })).status).toBe(200);
  });

  it('validates the request shape', async () => {
    const t = setup();
    expect((await t.send('POST', '/api/admin/login', { body: '{oops' })).status).toBe(400);
    expect((await t.send('POST', '/api/admin/login', { body: {} })).status).toBe(400);
    expect((await t.send('POST', '/api/admin/login', { body: { ...t.loginBody, padding: 'x'.repeat(5000) } })).status).toBe(413);
    const form = await t.app.request('/api/admin/login', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(t.loginBody) });
    expect(form.status).toBe(415);
  });

  it('logout clears the cookie', async () => {
    const t = setup();
    const cookie = await t.login();
    const res = await t.send('POST', '/api/admin/logout', { body: {}, cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/wa=;/);
  });

  it('sessions expire', async () => {
    const t = setup();
    const cookie = await t.login();
    expect((await t.send('GET', '/api/admin/settings', { cookie })).status).toBe(200);
    t.clock.now += 12 * HOUR + 1;
    expect((await t.send('GET', '/api/admin/settings', { cookie })).status).toBe(401);
    expect(await (await t.send('GET', '/api/admin/session', { cookie })).json()).toEqual({ enabled: true, authenticated: false });
  });
});

describe('protected routes refuse strangers', () => {
  const id = '01M8MEP8T94NTG4GYJHTX78JCZ';
  const routes: [string, string, unknown?][] = [
    ['GET', '/api/admin/media'],
    ['POST', '/api/admin/media/bulk', { ids: [id], action: 'approve' }],
    ['POST', `/api/admin/media/${id}/approve`, {}],
    ['POST', `/api/admin/media/${id}/hide`, {}],
    ['POST', `/api/admin/media/${id}/pin`, {}],
    ['POST', '/api/admin/featured/init', { kind: 'photo', contentType: 'image/jpeg', sizeBytes: 100 }],
    ['POST', `/api/admin/featured/${id}/complete`, {}],
    ['GET', '/api/admin/settings'],
    ['PATCH', '/api/admin/settings', { uploadsPaused: true }],
  ];

  it.each(routes)('%s %s needs a session', async (method, path, body) => {
    const t = setup();
    expect((await t.send(method, path, { body })).status).toBe(401);
    expect((await t.send(method, path, { body, cookie: 'wa=999999999999999.forged' })).status).toBe(401);
  });

  it('requires JSON for mutations even with a valid session', async () => {
    const t = setup();
    const cookie = await t.login();
    const res = await t.app.request('/api/admin/settings', { method: 'PATCH', headers: { cookie, 'content-type': 'text/plain' }, body: '{"uploadsPaused":true}' });
    expect(res.status).toBe(415);
  });
});

describe('GET /api/admin/media', () => {
  it('lists pending items first with counts for every status', async () => {
    const t = setup();
    const cookie = await t.login();
    t.addMedia({ status: 'pending' });
    t.addMedia({ status: 'pending' });
    t.addMedia({ status: 'approved' });
    t.addMedia({ status: 'hidden' });
    t.addMedia({ status: 'processing', kind: 'video' });
    t.addMedia({ status: 'uploading' });

    const res = await t.send('GET', '/api/admin/media', { cookie });
    const body = (await res.json()) as AdminMediaList;
    expect(body.items).toHaveLength(2);
    expect(body.items.every((i) => i.status === 'pending')).toBe(true);
    expect(body.counts).toEqual({ uploading: 1, processing: 1, pending: 2, approved: 1, hidden: 1, rejected: 0 });
    expect(body.nextCursor).toBeNull();
  });

  it('describes each item, including featured media that has no table', async () => {
    const t = setup();
    const cookie = await t.login();
    const guest = t.addMedia({ status: 'approved' });
    const featured = t.addMedia({ status: 'approved', featured: 1 });
    const body = (await (await t.send('GET', '/api/admin/media?status=approved', { cookie })).json()) as AdminMediaList;
    const byId = Object.fromEntries(body.items.map((i) => [i.id, i]));
    expect(byId[guest]).toMatchObject({
      kind: 'photo',
      status: 'approved',
      isFeatured: false,
      tableLabel: 'Table 1',
      sizeBytes: 1234,
      durationMs: null,
      thumbUrl: null,
    });
    expect(byId[featured]).toMatchObject({ isFeatured: true, tableLabel: null });
    expect(byId[guest]!.url).toContain(`raw/${guest}.jpg`);
    expect(byId[guest]!.url).toContain('X-Amz-Signature');
  });

  it('prefers web_key and returns thumbUrl and durationMs for processed videos in list and display', async () => {
    const t = setup();
    const cookie = await t.login();
    const vid = t.addMedia({ status: 'approved', kind: 'video' });
    t.db
      .prepare('UPDATE media SET web_key = ?, thumb_key = ?, duration_ms = ? WHERE id = ?')
      .run(`web/${vid}.mp4`, `thumb/${vid}.jpg`, 6400, vid);

    const list = (await (await t.send('GET', '/api/admin/media?status=approved', { cookie })).json()) as AdminMediaList;
    const item = list.items.find((i) => i.id === vid)!;
    expect(item.durationMs).toBe(6400);
    expect(item.url).toContain(`web/${vid}.mp4`);
    expect(item.thumbUrl).toContain(`thumb/${vid}.jpg`);

    await t.app.request(`/api/display/now?screen=1&current=${vid}`);
    const displayBody = (await (await t.send('GET', '/api/admin/display', { cookie })).json()) as {
      screens: { current: { id: string; url: string; thumbUrl: string | null; durationMs: number | null } | null }[];
    };
    expect(displayBody.screens[0]?.current).toMatchObject({
      id: vid,
      durationMs: 6400,
    });
    expect(displayBody.screens[0]?.current?.url).toContain(`web/${vid}.mp4`);
    expect(displayBody.screens[0]?.current?.thumbUrl).toContain(`thumb/${vid}.jpg`);
  });

  it('filters by status and rejects statuses it does not list', async () => {
    const t = setup();
    const cookie = await t.login();
    t.addMedia({ status: 'hidden' });
    t.addMedia({ status: 'pending' });
    const hidden = (await (await t.send('GET', '/api/admin/media?status=hidden', { cookie })).json()) as AdminMediaList;
    expect(hidden.items.map((i) => i.status)).toEqual(['hidden']);
    for (const bad of ['uploading', 'rejected', 'bogus', 'pending&limit=0', 'pending&limit=500', 'pending&cursor=nope']) {
      expect((await t.send('GET', `/api/admin/media?status=${bad}`, { cookie })).status).toBe(400);
    }
  });

  it('pages newest first without gaps or repeats, even when timestamps tie', async () => {
    const t = setup();
    const cookie = await t.login();
    const ids = [
      t.addMedia({ createdAt: T0 + 1 }),
      t.addMedia({ createdAt: T0 + 2 }),
      t.addMedia({ createdAt: T0 + 2 }), // same millisecond as the previous one
      t.addMedia({ createdAt: T0 + 3 }),
      t.addMedia({ createdAt: T0 + 4 }),
    ];
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url: string = `/api/admin/media?status=pending&limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const body = (await (await t.send('GET', url, { cookie })).json()) as AdminMediaList;
      seen.push(...body.items.map((i) => i.id));
      cursor = body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect([...seen].sort()).toEqual([...ids].sort());
    expect(new Set(seen).size).toBe(5);
    const createdAt = seen.map((id) => (t.db.prepare('SELECT created_at FROM media WHERE id = ?').get(id) as { created_at: number }).created_at);
    expect(createdAt).toEqual([...createdAt].sort((a, b) => b - a));
  });
});

describe('approve and hide', () => {
  it('approves a pending upload and records when', async () => {
    const t = setup();
    const cookie = await t.login();
    const id = t.addMedia({ status: 'pending' });
    t.clock.now += 5000;
    const res = await t.send('POST', `/api/admin/media/${id}/approve`, { body: {}, cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id, status: 'approved' });
    expect(t.row(id)).toMatchObject({ status: 'approved', approved_at: T0 + 5000 });
  });

  it('can bring a hidden item back, and hide an approved one', async () => {
    const t = setup();
    const cookie = await t.login();
    const hidden = t.addMedia({ status: 'hidden' });
    const approved = t.addMedia({ status: 'approved' });
    expect((await t.send('POST', `/api/admin/media/${hidden}/approve`, { body: {}, cookie })).status).toBe(200);
    expect((await t.send('POST', `/api/admin/media/${approved}/hide`, { body: {}, cookie })).status).toBe(200);
    expect([t.row(hidden).status, t.row(approved).status]).toEqual(['approved', 'hidden']);
  });

  it('hiding an item also clears its pin', async () => {
    const t = setup();
    const cookie = await t.login();
    const id = t.addMedia({ status: 'approved', pinned: 77 });
    await t.send('POST', `/api/admin/media/${id}/hide`, { body: {}, cookie });
    expect(t.row(id).pinned_at).toBeNull();
  });

  it('explains impossible moves with 409 and the current status', async () => {
    const t = setup();
    const cookie = await t.login();
    const approved = t.addMedia({ status: 'approved' });
    const processing = t.addMedia({ status: 'processing', kind: 'video' });
    const uploading = t.addMedia({ status: 'uploading' });
    const hidden = t.addMedia({ status: 'hidden' });

    const again = await t.send('POST', `/api/admin/media/${approved}/approve`, { body: {}, cookie });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'invalid_transition', status: 'approved' });
    expect((await t.send('POST', `/api/admin/media/${processing}/approve`, { body: {}, cookie })).status).toBe(409);
    expect((await t.send('POST', `/api/admin/media/${uploading}/approve`, { body: {}, cookie })).status).toBe(409);
    expect((await t.send('POST', `/api/admin/media/${hidden}/hide`, { body: {}, cookie })).status).toBe(409);
    expect([t.row(processing).status, t.row(uploading).status]).toEqual(['processing', 'uploading']);
  });

  it('answers 404 for unknown and malformed ids', async () => {
    const t = setup();
    const cookie = await t.login();
    for (const id of ['0'.repeat(26), 'not-an-id', '..%2Fetc']) {
      expect((await t.send('POST', `/api/admin/media/${id}/approve`, { body: {}, cookie })).status).toBe(404);
    }
  });
});

describe('bulk moderation', () => {
  it('applies to every eligible item and reports the rest as skipped', async () => {
    const t = setup();
    const cookie = await t.login();
    const pending = [t.addMedia(), t.addMedia(), t.addMedia()];
    const alreadyApproved = t.addMedia({ status: 'approved' });
    const res = await t.send('POST', '/api/admin/media/bulk', {
      body: { ids: [...pending, alreadyApproved, '0'.repeat(26), pending[0]], action: 'approve' },
      cookie,
    });
    expect(await res.json()).toEqual({ changed: 3, skipped: 2 });
    expect(pending.map((id) => t.row(id).status)).toEqual(['approved', 'approved', 'approved']);
  });

  it('can hide in bulk', async () => {
    const t = setup();
    const cookie = await t.login();
    const ids = [t.addMedia({ status: 'approved' }), t.addMedia({ status: 'pending' })];
    expect(await (await t.send('POST', '/api/admin/media/bulk', { body: { ids, action: 'hide' }, cookie })).json()).toEqual({ changed: 2, skipped: 0 });
  });

  it('validates the request', async () => {
    const t = setup();
    const cookie = await t.login();
    const id = '01M8MEP8T94NTG4GYJHTX78JCZ';
    for (const body of [{ ids: [], action: 'approve' }, { ids: ['nope'], action: 'approve' }, { ids: [id], action: 'delete' }, { ids: Array(201).fill(id), action: 'hide' }, {}]) {
      expect((await t.send('POST', '/api/admin/media/bulk', { body, cookie })).status).toBe(400);
    }
    expect((await t.send('POST', '/api/admin/media/bulk', { body: '{oops', cookie })).status).toBe(400);
  });
});

describe('settings', () => {
  it('reads defaults and applies partial updates', async () => {
    const t = setup();
    const cookie = await t.login();
    expect(await (await t.send('GET', '/api/admin/settings', { cookie })).json()).toEqual({
      uploadsPaused: false,
      featuredEveryN: Number(DEFAULT_SETTINGS.featured_every_n),
      photoSeconds: Number(DEFAULT_SETTINGS.photo_seconds),
      themeAccent: DEFAULT_SETTINGS.theme_accent,
    });
    const res = await t.send('PATCH', '/api/admin/settings', {
      body: { uploadsPaused: true, photoSeconds: 12, themeAccent: '#7A263A' },
      cookie,
    });
    expect(await res.json()).toMatchObject({ uploadsPaused: true, photoSeconds: 12, themeAccent: '#7a263a' });
    expect(await (await t.send('GET', '/api/admin/settings', { cookie })).json()).toMatchObject({
      uploadsPaused: true,
      photoSeconds: 12,
      themeAccent: '#7a263a',
    });
  });

  it('rejects unknown keys, wrong types and out-of-range values', async () => {
    const t = setup();
    const cookie = await t.login();
    for (const body of [
      { nope: 1 },
      { autoApprovePhotos: true },
      { uploadsPaused: 'yes' },
      { featuredEveryN: 0 },
      { photoSeconds: 999 },
      { featuredEveryN: 2.5 },
      { themeAccent: 'burgundy' },
      { themeAccent: '#fff' },
    ]) {
      const res = await t.send('PATCH', '/api/admin/settings', { body, cookie });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_request');
    }
    expect((await t.send('PATCH', '/api/admin/settings', { body: '{oops', cookie })).status).toBe(400);
  });

  it('pausing really stops guest uploads, and resuming restores them', async () => {
    const t = setup();
    const cookie = await t.login();
    const init = { tableCode: t.tables[0]!.code, kind: 'photo', contentType: 'image/jpeg', sizeBytes: 1000 };
    await t.send('PATCH', '/api/admin/settings', { body: { uploadsPaused: true }, cookie });
    expect((await t.send('POST', '/api/uploads/init', { body: init })).status).toBe(409);
    expect(await (await t.send('GET', `/api/tables/${t.tables[0]!.code}`)).json()).toMatchObject({ uploadsPaused: true });
    await t.send('PATCH', '/api/admin/settings', { body: { uploadsPaused: false }, cookie });
    expect((await t.send('POST', '/api/uploads/init', { body: init })).status).toBe(201);
  });

});

describe('nothing is deleted from the admin', () => {
  it('has no reject action: the route is gone and bulk refuses it', async () => {
    const t = setup();
    const cookie = await t.login();
    const id = t.addMedia({ status: 'pending' });
    expect((await t.send('POST', `/api/admin/media/${id}/reject`, { body: {}, cookie })).status).toBe(404);
    const bulk = await t.send('POST', '/api/admin/media/bulk', { body: { ids: [id], action: 'reject' }, cookie });
    expect(bulk.status).toBe(400);
    expect(t.row(id).status).toBe('pending');
  });

  it('hide keeps the file, from pending as well as approved, and approve restores it', async () => {
    const t = setup();
    const cookie = await t.login();
    const id = t.addMedia({ status: 'pending' });
    await t.storage.putObject(`raw/${id}.jpg`, SAMPLE_BYTES.jpeg, 'image/jpeg');
    expect((await t.send('POST', `/api/admin/media/${id}/hide`, { body: {}, cookie })).status).toBe(200);
    expect(t.row(id).status).toBe('hidden');
    expect(t.storage.objects.has(`raw/${id}.jpg`)).toBe(true);
    expect((await t.send('POST', `/api/admin/media/${id}/approve`, { body: {}, cookie })).status).toBe(200);
    expect(t.row(id).status).toBe('approved');
  });
});

describe('thumbnail links follow the address the browser used', () => {
  it('uses the browser host on the storage port when enabled', async () => {
    const db = freshDb();
    const storage = new MemoryStorage();
    const app = createApp({
      config: { WEB_DIST_DIR: undefined, APP_VERSION: 'test' },
      db,
      storage,
      logger: createLogger('silent'),
      admin: ENABLED,
      clock: () => T0,
      publicStoragePort: 9000,
    });
    const login = await app.request('/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passcode: PASSCODE }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    seedTables(db, { count: 1 });
    db.prepare("INSERT INTO media (id, seating_table_id, kind, status, content_type, raw_key, created_at) VALUES (?, 1, 'photo', 'pending', 'image/jpeg', 'raw/x.jpg', ?)").run(newMediaId(T0), T0);
    const list = async (host: string) => {
      const res = await app.request('/api/admin/media', { headers: { cookie, 'x-forwarded-host': host } });
      return ((await res.json()) as AdminMediaList).items[0]!.url;
    };
    expect(await list('192.168.101.104:5173')).toMatch(/^http:\/\/192\.168\.101\.104:9000\//);
    expect(await list('192.168.3.35:5173')).toMatch(/^http:\/\/192\.168\.3\.35:9000\//);
  });
});

describe('featured media upload', () => {
  it('uploads a featured photo straight to approved with optional caption and no table', async () => {
    const t = setup();
    const cookie = await t.login();

    const init = await t.send('POST', '/api/admin/featured/init', {
      body: { kind: 'photo', contentType: 'image/jpeg', sizeBytes: 1234, caption: '  Cake cutting  ' },
      cookie,
    });
    expect(init.status).toBe(201);
    const { mediaId, upload } = (await init.json()) as { mediaId: string; upload: { url: string; headers: Record<string, string> } };
    expect(upload.url).toContain(`/raw/${mediaId}.jpg`);
    expect(upload.headers).toEqual({ 'Content-Type': 'image/jpeg' });

    await t.storage.putObject(`raw/${mediaId}.jpg`, SAMPLE_BYTES.jpeg, 'image/jpeg');
    t.clock.now += 2000;
    const done = await t.send('POST', `/api/admin/featured/${mediaId}/complete`, { body: {}, cookie });
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ mediaId, status: 'approved' });

    const dbRow = t.db
      .prepare('SELECT seating_table_id, device_id, is_featured, caption, status, approved_at, size_bytes FROM media WHERE id = ?')
      .get(mediaId) as Record<string, unknown>;
    expect(dbRow).toEqual({
      seating_table_id: null,
      device_id: null,
      is_featured: 1,
      caption: 'Cake cutting',
      status: 'approved',
      approved_at: T0 + 2000,
      size_bytes: SAMPLE_BYTES.jpeg.length,
    });

    const list = (await (await t.send('GET', '/api/admin/media?status=approved', { cookie })).json()) as AdminMediaList;
    expect(list.items[0]).toMatchObject({ id: mediaId, isFeatured: true, caption: 'Cake cutting', tableLabel: null, pinned: false });
  });

  it('queues featured videos for processing and stays idempotent on retry', async () => {
    const t = setup();
    const cookie = await t.login();
    const init = await t.send('POST', '/api/admin/featured/init', {
      body: { kind: 'video', contentType: 'video/mp4', sizeBytes: 5000 },
      cookie,
    });
    const { mediaId } = (await init.json()) as { mediaId: string };
    await t.storage.putObject(`raw/${mediaId}.mp4`, SAMPLE_BYTES.mp4, 'video/mp4');

    const first = await t.send('POST', `/api/admin/featured/${mediaId}/complete`, { body: {}, cookie });
    expect(await first.json()).toEqual({ mediaId, status: 'processing' });
    const again = await t.send('POST', `/api/admin/featured/${mediaId}/complete`, { body: {}, cookie });
    expect(await again.json()).toEqual({ mediaId, status: 'processing' });
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE media_id = ?').get(mediaId)).toEqual({ n: 1 });
  });

  it('works even while guest uploads are paused', async () => {
    const t = setup();
    const cookie = await t.login();
    await t.send('PATCH', '/api/admin/settings', { body: { uploadsPaused: true }, cookie });
    const init = await t.send('POST', '/api/admin/featured/init', {
      body: { kind: 'photo', contentType: 'image/png', sizeBytes: 100 },
      cookie,
    });
    expect(init.status).toBe(201);
  });

  it('enforces server-side verification and refuses guest uploads on the featured endpoint', async () => {
    const t = setup();
    const cookie = await t.login();

    const init = await t.send('POST', '/api/admin/featured/init', {
      body: { kind: 'photo', contentType: 'image/jpeg', sizeBytes: 100 },
      cookie,
    });
    const { mediaId } = (await init.json()) as { mediaId: string };
    expect((await t.send('POST', `/api/admin/featured/${mediaId}/complete`, { body: {}, cookie })).status).toBe(409);

    await t.storage.putObject(`raw/${mediaId}.jpg`, SAMPLE_BYTES.html, 'image/jpeg');
    const bad = await t.send('POST', `/api/admin/featured/${mediaId}/complete`, { body: {}, cookie });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ error: 'upload_rejected', reason: 'wrong_type' });
    expect(t.storage.objects.has(`raw/${mediaId}.jpg`)).toBe(false);

    const guestId = t.addMedia({ status: 'uploading', featured: 0 });
    expect((await t.send('POST', `/api/admin/featured/${guestId}/complete`, { body: {}, cookie })).status).toBe(404);
  });
});

describe('pinning (show next)', () => {
  it('pins an approved item, reports it in the admin list, and rejects non-approved or missing items', async () => {
    const t = setup();
    const cookie = await t.login();
    const approved = t.addMedia({ status: 'approved' });
    const pending = t.addMedia({ status: 'pending' });
    const hidden = t.addMedia({ status: 'hidden' });

    t.clock.now += 1000;
    const res = await t.send('POST', `/api/admin/media/${approved}/pin`, { body: {}, cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: approved, pinnedAt: T0 + 1000 });
    expect(t.row(approved).pinned_at).toBe(T0 + 1000);

    const list = (await (await t.send('GET', '/api/admin/media?status=approved', { cookie })).json()) as AdminMediaList;
    expect(list.items.find((i) => i.id === approved)?.pinned).toBe(true);

    expect((await t.send('POST', `/api/admin/media/${pending}/pin`, { body: {}, cookie })).status).toBe(409);
    expect((await t.send('POST', `/api/admin/media/${hidden}/pin`, { body: {}, cookie })).status).toBe(409);
    expect((await t.send('POST', '/api/admin/media/not-an-id/pin', { body: {}, cookie })).status).toBe(404);
    expect((await t.send('POST', `/api/admin/media/${'0'.repeat(26)}/pin`, { body: {}, cookie })).status).toBe(404);
  });
});

describe('table listing and renaming', () => {
  it('lists all tables, renames labels up to 40 chars without changing QR codes, and rejects duplicates/invalid input', async () => {
    const t = setup();
    expect((await t.send('GET', '/api/admin/tables')).status).toBe(401);

    const cookie = await t.login();
    const listed = await t.send('GET', '/api/admin/tables', { cookie });
    expect(listed.status).toBe(200);
    const listBody = (await listed.json()) as { tables: Array<{ id: number; code: string; label: string }> };
    expect(listBody.tables).toHaveLength(2);

    const first = listBody.tables[0]!;
    const second = listBody.tables[1]!;

    const renamed = await t.send('PATCH', `/api/admin/tables/${first.id}`, {
      body: { label: "Bride's Family" },
      cookie,
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ id: first.id, code: first.code, label: "Bride's Family" });

    // Printed QR route still resolves under the original code with the updated label.
    const guestInfo = await t.app.request(`/api/tables/${first.code}`);
    expect(guestInfo.status).toBe(200);
    expect(await guestInfo.json()).toMatchObject({ label: "Bride's Family" });

    // Validation bounds & duplicates
    expect(
      (await t.send('PATCH', `/api/admin/tables/${first.id}`, { body: { label: '   ' }, cookie })).status,
    ).toBe(400);
    expect(
      (await t.send('PATCH', `/api/admin/tables/${first.id}`, { body: { label: 'x'.repeat(41) }, cookie })).status,
    ).toBe(400);
    const dup = await t.send('PATCH', `/api/admin/tables/${second.id}`, {
      body: { label: "bride's family" },
      cookie,
    });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ error: 'duplicate_table_label' });
    expect((await t.send('PATCH', '/api/admin/tables/999', { body: { label: 'VIP' }, cookie })).status).toBe(404);
    expect((await t.send('PATCH', '/api/admin/tables/abc', { body: { label: 'VIP' }, cookie })).status).toBe(404);
  });

  it('creates new numbered tables via POST /api/admin/tables and enforces bounds', async () => {
    const t = setup();
    expect((await t.send('POST', '/api/admin/tables', { body: { count: 3 } })).status).toBe(401);

    const cookie = await t.login();
    const createdRes = await t.send('POST', '/api/admin/tables', { body: { count: 3 }, cookie });
    expect(createdRes.status).toBe(201);
    const createdBody = (await createdRes.json()) as {
      created: Array<{ id: number; code: string; label: string }>;
      tables: Array<{ id: number; code: string; label: string }>;
    };
    expect(createdBody.created.map((x) => x.label)).toEqual(['Table 3', 'Table 4', 'Table 5']);
    expect(createdBody.tables).toHaveLength(5);

    expect((await t.send('POST', '/api/admin/tables', { body: { count: 0 }, cookie })).status).toBe(400);
    expect((await t.send('POST', '/api/admin/tables', { body: { count: 201 }, cookie })).status).toBe(400);
    const overMax = await t.send('POST', '/api/admin/tables', { body: { count: 196 }, cookie });
    expect(overMax.status).toBe(400);
    expect(await overMax.json()).toMatchObject({ error: 'too_many_tables' });
  });

  it('serves per-table QR SVGs and printable QR card HTML using the request origin', async () => {
    const t = setup();
    const cookie = await t.login();
    const first = t.tables[0]!;

    expect((await t.app.request(`/api/admin/tables/${first.id}/qr.svg`)).status).toBe(401);
    expect((await t.app.request('/api/admin/tables/qr-cards')).status).toBe(401);

    const svgRes = await t.app.request(`/api/admin/tables/${first.id}/qr.svg?download=1`, {
      headers: { cookie, 'x-forwarded-host': 'photos.example.com', 'x-forwarded-proto': 'https' },
    });
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
    expect(svgRes.headers.get('content-disposition')).toContain(`Table_1_${first.code}.svg`);
    const svgText = await svgRes.text();
    expect(svgText).toContain('<svg');

    const cardsRes = await t.app.request(
      `/api/admin/tables/qr-cards?paper=a4&layout=2up&title=Allan%20%26%20Valine&wifiSsid=VenueWifi&wifiPassword=secret123`,
      {
        headers: { cookie, 'x-forwarded-host': 'photos.example.com', 'x-forwarded-proto': 'https' },
      },
    );
    expect(cardsRes.status).toBe(200);
    expect(cardsRes.headers.get('content-type')).toContain('text/html');
    const html = await cardsRes.text();
    expect(html).toContain('Allan &amp; Valine');
    expect(html).toContain(`photos.example.com/t/${first.code}`);
    expect(html).toContain('VenueWifi');
    expect(html).toContain('secret123');

    const singleRes = await t.app.request(`/api/admin/tables/qr-cards?tableId=${first.id}`, {
      headers: { cookie },
    });
    expect(singleRes.status).toBe(200);
    const singleHtml = await singleRes.text();
    expect(singleHtml).toContain(first.code);
    expect(singleHtml).not.toContain(t.tables[1]!.code);

    expect((await t.app.request('/api/admin/tables/999/qr.svg', { headers: { cookie } })).status).toBe(404);
    expect((await t.app.request('/api/admin/tables/qr-cards?tableId=999', { headers: { cookie } })).status).toBe(404);
  });
});

describe('couple-only permanent media deletion', () => {
  it('blocks moderators and allows the couple to permanently delete pending, approved, and hidden media', async () => {
    const t = setup();
    const superCookie = await t.login();

    const createdMod = await t.send('POST', '/api/admin/users', {
      cookie: superCookie,
      body: { username: 'helper', displayName: 'Helper', passcode: 'helper-pass' },
    });
    expect(createdMod.status).toBe(201);

    const modLogin = await t.send('POST', '/api/admin/login', {
      body: { username: 'helper', passcode: 'helper-pass' },
    });
    expect(modLogin.status).toBe(200);
    const modCookie = modLogin.headers.get('set-cookie')!.split(';')[0]!;

    const mediaId = t.addMedia({ status: 'approved' });
    const rawKey = `raw/${mediaId}.jpg`;
    const webKey = `web/${mediaId}.mp4`;
    const thumbKey = `thumb/${mediaId}.jpg`;
    t.db.prepare('UPDATE media SET web_key = ?, thumb_key = ? WHERE id = ?').run(webKey, thumbKey, mediaId);
    await t.storage.putObject(rawKey, SAMPLE_BYTES.jpeg, 'image/jpeg');
    await t.storage.putObject(webKey, SAMPLE_BYTES.mp4, 'video/mp4');
    await t.storage.putObject(thumbKey, SAMPLE_BYTES.jpeg, 'image/jpeg');

    // Moderator cannot delete
    const modDel = await t.send('DELETE', `/api/admin/media/${mediaId}`, { cookie: modCookie, body: {} });
    expect(modDel.status).toBe(403);
    expect(await t.storage.head(rawKey)).not.toBeNull();

    // Couple can delete permanently
    const superDel = await t.send('DELETE', `/api/admin/media/${mediaId}`, { cookie: superCookie, body: {} });
    expect(superDel.status).toBe(200);
    expect(await superDel.json()).toEqual({ id: mediaId, deleted: true });
    expect(t.db.prepare('SELECT id FROM media WHERE id = ?').get(mediaId)).toBeUndefined();
    expect(await t.storage.head(rawKey)).toBeNull();
    expect(await t.storage.head(webKey)).toBeNull();
    expect(await t.storage.head(thumbKey)).toBeNull();

    // Deleting again returns 404
    expect((await t.send('DELETE', `/api/admin/media/${mediaId}`, { cookie: superCookie, body: {} })).status).toBe(404);
  });

  it('refuses deleting uploading/processing items and preserves the DB row if storage removal fails', async () => {
    const t = setup();
    const superCookie = await t.login();

    const processingId = t.addMedia({ status: 'processing', kind: 'video' });
    const blocked = await t.send('DELETE', `/api/admin/media/${processingId}`, { cookie: superCookie, body: {} });
    expect(blocked.status).toBe(409);

    const hiddenId = t.addMedia({ status: 'hidden' });
    await t.storage.putObject(`raw/${hiddenId}.jpg`, SAMPLE_BYTES.jpeg, 'image/jpeg');
    const origRemove = t.storage.remove.bind(t.storage);
    t.storage.remove = async () => {
      throw new Error('storage down');
    };
    const failed = await t.send('DELETE', `/api/admin/media/${hiddenId}`, { cookie: superCookie, body: {} });
    expect(failed.status).toBe(503);
    expect(t.db.prepare('SELECT id FROM media WHERE id = ?').get(hiddenId)).toBeDefined();

    t.storage.remove = origRemove;
    expect((await t.send('DELETE', `/api/admin/media/${hiddenId}`, { cookie: superCookie, body: {} })).status).toBe(200);
  });
});

describe('table leaderboard metrics', () => {
  it('ranks tables by approved guest uploads with unique phones as tie-breaker and allows moderators', async () => {
    const t = setup();
    const superCookie = await t.login();

    // Add a 3rd table so we can test 0-upload tables, tie-breaking, and ranking.
    const extraRes = await t.send('POST', '/api/admin/tables', { cookie: superCookie, body: { count: 1 } });
    expect(extraRes.status).toBe(201);
    const allTables = ((await extraRes.json()) as { tables: { id: number; label: string }[] }).tables;
    const [t1, t2, t3] = allTables as [{ id: number; label: string }, { id: number; label: string }, { id: number; label: string }];

    // Helper to insert media with a specific device_id
    const insertWithDevice = (tableId: number | null, deviceId: string | null, status: string, kind: 'photo' | 'video' = 'photo', featured = 0) => {
      const id = t.addMedia({ table: tableId, status, kind, featured });
      t.db.prepare('UPDATE media SET device_id = ? WHERE id = ?').run(deviceId, id);
      return id;
    };

    // Table 1: 2 approved (both from dev-a), 1 hidden (dev-z, excluded), 1 pending (dev-p)
    insertWithDevice(t1.id, 'dev-a', 'approved', 'photo');
    insertWithDevice(t1.id, 'dev-a', 'approved', 'video');
    insertWithDevice(t1.id, 'dev-z', 'hidden', 'photo');
    insertWithDevice(t1.id, 'dev-p', 'pending', 'photo');

    // Table 2: 2 approved (from dev-b and dev-c -> wins tie-breaker over Table 1!), plus dev-a also uploaded here? No, keep dev-a separate to test global distinct devices:
    // Let's have dev-a upload to Table 2 as well, plus dev-b: Table 2 has 2 approved & 2 unique devices (dev-a, dev-b).
    insertWithDevice(t2.id, 'dev-a', 'approved', 'photo');
    insertWithDevice(t2.id, 'dev-b', 'approved', 'photo');
    // Rejected upload on Table 2 should not count
    insertWithDevice(t2.id, 'dev-r', 'rejected', 'photo');

    // Featured upload (no table) should never count
    insertWithDevice(null, null, 'approved', 'photo', 1);

    // Table 3: 0 approved, 0 pending

    // Unauthenticated is rejected
    expect((await t.send('GET', '/api/admin/metrics/tables')).status).toBe(401);

    // Moderator can read leaderboard too
    const createdMod = await t.send('POST', '/api/admin/users', {
      cookie: superCookie,
      body: { username: 'mc', displayName: 'MC', passcode: 'mc-pass-123' },
    });
    expect(createdMod.status).toBe(201);
    const modLogin = await t.send('POST', '/api/admin/login', {
      body: { username: 'mc', passcode: 'mc-pass-123' },
    });
    const modCookie = modLogin.headers.get('set-cookie')!.split(';')[0]!;

    const res = await t.send('GET', '/api/admin/metrics/tables', { cookie: modCookie });
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data).toEqual({
      tables: [
        {
          tableId: t2.id,
          label: t2.label,
          approvedCount: 2,
          approvedPhotos: 2,
          approvedVideos: 0,
          pendingCount: 0,
          uniqueDevices: 2,
        },
        {
          tableId: t1.id,
          label: t1.label,
          approvedCount: 2,
          approvedPhotos: 1,
          approvedVideos: 1,
          pendingCount: 1,
          uniqueDevices: 1,
        },
        {
          tableId: t3.id,
          label: t3.label,
          approvedCount: 0,
          approvedPhotos: 0,
          approvedVideos: 0,
          pendingCount: 0,
          uniqueDevices: 0,
        },
      ],
      totals: {
        approvedCount: 4,
        approvedPhotos: 3,
        approvedVideos: 1,
        pendingCount: 1,
        activeTables: 2,
        // dev-a uploaded at both t1 and t2, dev-b at t2 -> 2 distinct devices globally
        uniqueDevices: 2,
      },
    });
  });
});
