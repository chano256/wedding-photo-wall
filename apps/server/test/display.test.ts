import type { AdminDisplayState, DisplayPlaylist } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import type { AdminConfig } from '../src/admin/config';
import { createApp } from '../src/app';
import { SCREEN_ACTIVE_MS } from '../src/display-state';
import { interleaveGuestRows } from '../src/routes/display';
import { newMediaId } from '../src/ids';
import { createLogger } from '../src/logger';
import { seedTables } from '../src/tables';
import { freshDb } from './helpers';
import { MemoryStorage } from './memory-storage';

const T0 = 1_800_000_000_000;
const PASSCODE = 'correct-horse-battery';
const ADMIN: AdminConfig = {
  enabled: true,
  passcode: PASSCODE,
  sessionSecret: Buffer.from('k'.repeat(32)),
  sessionTtlMs: 12 * 3_600_000,
};

function setup() {
  const db = freshDb();
  const clock = { now: T0 };
  const tables = seedTables(db, { count: 1 }).created;
  const app = createApp({
    config: { WEB_DIST_DIR: undefined, APP_VERSION: 'test' },
    db,
    storage: new MemoryStorage(),
    logger: createLogger('silent'),
    admin: ADMIN,
    clock: () => clock.now,
  });
  let n = 0;
  function add(over: { status?: string; featured?: boolean; approvedAt?: number; webKey?: string | null; kind?: string } = {}) {
    const createdAt = T0 + ++n;
    const id = newMediaId(createdAt);
    db.prepare(
      `INSERT INTO media (id, seating_table_id, device_id, kind, status, is_featured, content_type, raw_key, web_key, size_bytes, created_at, approved_at)
       VALUES (?, ?, 'dev', ?, ?, ?, 'image/jpeg', ?, ?, 10, ?, ?)`,
    ).run(
      id,
      over.featured ? null : tables[0]!.id,
      over.kind ?? 'photo',
      over.status ?? 'approved',
      over.featured ? 1 : 0,
      `raw/${id}.jpg`,
      over.webKey ?? null,
      createdAt,
      over.approvedAt ?? createdAt,
    );
    return id;
  }
  const playlist = async (query = '') => {
    const res = await app.request(`/api/display/playlist${query}`);
    return { res, body: (await res.json()) as DisplayPlaylist };
  };
  const login = async () => {
    const res = await app.request('/api/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode: PASSCODE }),
    });
    return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  };
  const admin = (method: string, path: string, cookie: string) =>
    app.request(path, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
  return { app, db, clock, add, playlist, login, admin };
}

describe('GET /api/display/playlist', () => {
  it('is empty before anything is approved, and never lists unapproved media', async () => {
    const t = setup();
    for (const status of ['uploading', 'processing', 'pending', 'hidden', 'rejected']) t.add({ status });
    const { res, body } = await t.playlist();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body.items).toEqual([]);
    expect(body).toMatchObject({ photoSeconds: 8, featuredEveryN: 4, skip: 0 });
  });

  it('lists guest media newest approved first, then featured media oldest first', async () => {
    const t = setup();
    const a = t.add({ approvedAt: T0 + 100 });
    const b = t.add({ approvedAt: T0 + 300 });
    const c = t.add({ approvedAt: T0 + 200 });
    const f1 = t.add({ featured: true });
    const f2 = t.add({ featured: true });
    const { body } = await t.playlist();
    expect(body.items.map((i) => i.id)).toEqual([b, c, a, f1, f2]);
    expect(body.items.map((i) => i.featured)).toEqual([false, false, false, true, true]);
    expect(body.items[0]!.url).toContain(`raw/${b}.jpg`);
  });

  it('prefers the display-ready file when there is one and includes posterUrl when thumb_key is set', async () => {
    const t = setup();
    const id = t.add({ kind: 'video', webKey: 'web/x.mp4' });
    t.db.prepare('UPDATE media SET thumb_key = ? WHERE id = ?').run('thumb/x.jpg', id);
    const photo = t.add({ kind: 'photo' });
    const { body } = await t.playlist();
    const videoItem = body.items.find((i) => i.id === id)!;
    const photoItem = body.items.find((i) => i.id === photo)!;
    expect(videoItem).toMatchObject({ id, kind: 'video' });
    expect(videoItem.url).toContain('web/x.mp4');
    expect(videoItem.posterUrl).toContain('thumb/x.jpg');
    expect(photoItem.posterUrl).toBeNull();
  });

  it('a hidden item leaves the playlist at once', async () => {
    const t = setup();
    const id = t.add();
    expect((await t.playlist()).body.items).toHaveLength(1);
    t.db.prepare("UPDATE media SET status = 'hidden' WHERE id = ?").run(id);
    expect((await t.playlist()).body.items).toHaveLength(0);
  });

  it('reflects the loop settings', async () => {
    const t = setup();
    t.db.prepare("UPDATE settings SET value = '12' WHERE key = 'photo_seconds'").run();
    t.db.prepare("UPDATE settings SET value = '3' WHERE key = 'featured_every_n'").run();
    expect((await t.playlist()).body).toMatchObject({ photoSeconds: 12, featuredEveryN: 3 });
  });

  it('puts pinned items first in pin order and clears the pin once shown or hidden', async () => {
    const t = setup();
    const cookie = await t.login();
    const g1 = t.add({ approvedAt: T0 + 100 });
    const g2 = t.add({ approvedAt: T0 + 200 });
    const f1 = t.add({ featured: true });

    t.clock.now += 1000;
    expect((await t.admin('POST', `/api/admin/media/${f1}/pin`, cookie)).status).toBe(200);
    t.clock.now += 1000;
    expect((await t.admin('POST', `/api/admin/media/${g1}/pin`, cookie)).status).toBe(200);

    const first = (await t.playlist()).body;
    expect(first.items.map((i) => ({ id: i.id, pinned: i.pinned }))).toEqual([
      { id: f1, pinned: true },
      { id: g1, pinned: true },
      { id: g2, pinned: false },
    ]);

    // Reporting f1 as shown via /now clears only f1's pin.
    expect((await t.app.request(`/api/display/now?screen=1&current=${f1}`)).status).toBe(204);
    const second = (await t.playlist()).body;
    expect(second.items.map((i) => ({ id: i.id, pinned: i.pinned }))).toEqual([
      { id: g1, pinned: true },
      { id: g2, pinned: false },
      { id: f1, pinned: false },
    ]);

    // Polling playlist with current=g1 clears g1's pin before returning items.
    const third = (await t.playlist(`?screen=1&current=${g1}`)).body;
    expect(third.items.map((i) => ({ id: i.id, pinned: i.pinned }))).toEqual([
      { id: g2, pinned: false },
      { id: g1, pinned: false },
      { id: f1, pinned: false },
    ]);

    // Hiding a pinned item also clears its pin.
    await t.admin('POST', `/api/admin/media/${g2}/pin`, cookie);
    await t.admin('POST', `/api/admin/media/${g2}/hide`, cookie);
    const row = t.db.prepare('SELECT status, pinned_at FROM media WHERE id = ?').get(g2) as {
      status: string;
      pinned_at: number | null;
    };
    expect(row).toEqual({ status: 'hidden', pinned_at: null });
  });
});

describe('GET /api/display/now', () => {
  it('records what a screen shows without building a playlist', async () => {
    const t = setup();
    const cookie = await t.login();
    const id = t.add();
    const res = await t.app.request(`/api/display/now?screen=3&current=${id}`);
    expect(res.status).toBe(204);
    const body = (await (await t.admin('GET', '/api/admin/display', cookie)).json()) as AdminDisplayState;
    expect(body.screens).toMatchObject([{ screen: '3', current: { id } }]);
  });
});

describe('admin view of the screens', () => {
  it('requires a login', async () => {
    const t = setup();
    expect((await t.app.request('/api/admin/display')).status).toBe(401);
    expect((await t.app.request('/api/admin/display/1/next', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
  });

  it('shows each screen and what it is showing', async () => {
    const t = setup();
    const cookie = await t.login();
    const id = t.add();
    await t.playlist(`?screen=2&current=${id}`);
    await t.playlist('?screen=1');
    t.clock.now += 5000;
    const body = (await (await t.admin('GET', '/api/admin/display', cookie)).json()) as AdminDisplayState;
    expect(body.screens.map((s) => s.screen)).toEqual(['1', '2']);
    expect(body.screens[0]).toMatchObject({ current: null, secondsSinceSeen: 5 });
    expect(body.screens[1]!.current).toMatchObject({ id, status: 'approved' });
  });

  it('forgets screens that stopped polling', async () => {
    const t = setup();
    const cookie = await t.login();
    await t.playlist('?screen=1');
    t.clock.now += SCREEN_ACTIVE_MS + 1;
    expect(((await (await t.admin('GET', '/api/admin/display', cookie)).json()) as AdminDisplayState).screens).toEqual([]);
  });

  it('Next bumps only that screen, and the screen sees it on its next poll', async () => {
    const t = setup();
    const cookie = await t.login();
    await t.playlist('?screen=1');
    await t.playlist('?screen=2');
    const res = await t.admin('POST', '/api/admin/display/1/next', cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ screen: '1', skip: 1 });
    expect((await t.playlist('?screen=1')).body.skip).toBe(1);
    expect((await t.playlist('?screen=2')).body.skip).toBe(0);
  });

  it('Next on an unknown or disconnected screen is a 404', async () => {
    const t = setup();
    const cookie = await t.login();
    expect((await t.admin('POST', '/api/admin/display/9/next', cookie)).status).toBe(404);
    await t.playlist('?screen=9');
    t.clock.now += SCREEN_ACTIVE_MS + 1;
    expect((await t.admin('POST', '/api/admin/display/9/next', cookie)).status).toBe(404);
    expect((await t.admin('POST', '/api/admin/display/bad%20name/next', cookie)).status).toBe(404);
    expect((await t.admin('POST', '/api/admin/display/main/next', cookie)).status).toBe(404);
    expect((await t.admin('POST', '/api/admin/display/0/next', cookie)).status).toBe(404);
  });

  it('ignores non-numeric or out-of-range screen and current values instead of failing', async () => {
    const t = setup();
    const cookie = await t.login();
    expect((await t.playlist('?screen=<script>&current=nope')).res.status).toBe(200);
    expect((await t.playlist('?screen=main')).res.status).toBe(200);
    expect((await t.playlist('?screen=0')).res.status).toBe(200);
    expect((await t.playlist('?screen=02')).res.status).toBe(200);
    const body = (await (await t.admin('GET', '/api/admin/display', cookie)).json()) as AdminDisplayState;
    expect(body.screens).toMatchObject([
      { screen: '1', current: null },
      { screen: '2', current: null },
    ]);
  });
});

describe('fair guest interleaving & display metadata', () => {
  it('round-robins across devices while preserving newest-first order per device', () => {
    const ordered = interleaveGuestRows([
      { id: 'a1', device_id: 'devA', table_label: 'Table 1' },
      { id: 'a2', device_id: 'devA', table_label: 'Table 1' },
      { id: 'a3', device_id: 'devA', table_label: 'Table 1' },
      { id: 'b1', device_id: 'devB', table_label: 'Table 2' },
      { id: 'b2', device_id: 'devB', table_label: 'Table 2' },
      { id: 'c1', device_id: 'devC', table_label: 'Table 3' },
    ]);
    expect(ordered.map((r) => r.id)).toEqual(['a1', 'b1', 'c1', 'a2', 'b2', 'a3']);
  });

  it('interleaves distinct devices in /api/display/playlist and returns tableLabel + totalGuestCount', async () => {
    const t = setup();
    const extraTable = seedTables(t.db, { count: 2 }).created[0]!;

    const insertForDevice = (deviceId: string, tableId: number, approvedAt: number) => {
      const id = t.add({ approvedAt });
      t.db.prepare('UPDATE media SET device_id = ?, seating_table_id = ? WHERE id = ?').run(deviceId, tableId, id);
      return id;
    };

    // devA uploads 3 newer shots; devB uploads 1 earlier shot
    const a3 = insertForDevice('devA', extraTable.id, T0 + 300);
    const a2 = insertForDevice('devA', extraTable.id, T0 + 200);
    const a1 = insertForDevice('devA', extraTable.id, T0 + 100);
    const b1 = insertForDevice('devB', 1, T0 + 50);
    const feat = t.add({ featured: true });

    const { body } = await t.playlist();
    expect(body.totalGuestCount).toBe(4);
    expect(body.items.map((i) => i.id)).toEqual([a3, b1, a2, a1, feat]);
    expect(body.items[0]?.tableLabel).toBe(extraTable.label);
    expect(body.items[1]?.tableLabel).toBe('Table 1');
    expect(body.items[4]?.tableLabel).toBeNull();
  });
});
