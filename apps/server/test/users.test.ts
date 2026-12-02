import type { AdminMediaList, AdminSession, AdminUser, AdminUserList } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import type { AdminConfig } from '../src/admin/config';
import { createApp } from '../src/app';
import { newMediaId } from '../src/ids';
import { createLogger } from '../src/logger';
import { seedTables } from '../src/tables';
import { freshDb } from './helpers';
import { MemoryStorage } from './memory-storage';

const T0 = 1_800_000_000_000;
const SUPER_PASSCODE = 'correct-horse-battery';
const ADMIN_CFG: AdminConfig = {
  enabled: true,
  passcode: SUPER_PASSCODE,
  sessionSecret: Buffer.from('k'.repeat(32)),
  sessionTtlMs: 12 * 3_600_000,
};

function setup() {
  const db = freshDb();
  const storage = new MemoryStorage();
  const clock = { now: T0 };
  const tables = seedTables(db, { count: 1 }).created;
  const app = createApp({
    config: { WEB_DIST_DIR: undefined, APP_VERSION: 'test' },
    db,
    storage,
    logger: createLogger('silent'),
    admin: ADMIN_CFG,
    clock: () => clock.now,
    uploads: { now: () => clock.now },
  });

  const send = (method: string, path: string, opts: { body?: unknown; cookie?: string } = {}) =>
    app.request(path, {
      method,
      headers: {
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });

  const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? '';

  async function login(passcode: string, username?: string) {
    const res = await send('POST', '/api/admin/login', {
      body: username === undefined ? { passcode } : { username, passcode },
    });
    return { res, cookie: cookieOf(res) };
  }

  let seq = 0;
  function addMedia(status = 'pending') {
    const createdAt = T0 + ++seq;
    const id = newMediaId(createdAt);
    db.prepare(
      `INSERT INTO media (id, seating_table_id, device_id, kind, status, is_featured, content_type, raw_key, size_bytes, created_at)
       VALUES (?, ?, 'dev', 'photo', ?, 0, 'image/jpeg', ?, 1234, ?)`,
    ).run(id, tables[0]!.id, status, `raw/${id}.jpg`, createdAt);
    return id;
  }

  return { db, clock, send, login, addMedia };
}

describe('users and role-based moderation', () => {
  it('logs in as shared Couple super admin with blank username or username "couple"', async () => {
    const t = setup();

    const first = await t.login(SUPER_PASSCODE);
    expect(first.res.status).toBe(200);
    expect(await first.res.json()).toEqual({
      ok: true,
      user: { id: 1, username: 'couple', displayName: 'Couple', role: 'super' },
    });

    const sessionRes = await t.send('GET', '/api/admin/session', { cookie: first.cookie });
    const session = (await sessionRes.json()) as AdminSession;
    expect(session).toMatchObject({
      enabled: true,
      authenticated: true,
      user: { id: 1, username: 'couple', displayName: 'Couple', role: 'super' },
    });

    const second = await t.login(SUPER_PASSCODE, 'Couple');
    expect(second.res.status).toBe(200);
  });

  it('allows super admin to create, list, reset passcode, and disable/re-enable moderators', async () => {
    const t = setup();
    const { cookie: superCookie } = await t.login(SUPER_PASSCODE);

    const createRes = await t.send('POST', '/api/admin/users', {
      cookie: superCookie,
      body: { username: 'Sarah', displayName: 'Sarah M', passcode: 'toast-1234' },
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as AdminUser;
    expect(created).toMatchObject({
      username: 'sarah',
      displayName: 'Sarah M',
      role: 'moderator',
      disabled: false,
    });

    // Rejects duplicate username (case-insensitive) and reserved 'couple'.
    expect(
      (
        await t.send('POST', '/api/admin/users', {
          cookie: superCookie,
          body: { username: 'SARAH', displayName: 'Other', passcode: 'toast-1234' },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await t.send('POST', '/api/admin/users', {
          cookie: superCookie,
          body: { username: 'couple', displayName: 'Fake', passcode: 'toast-1234' },
        })
      ).status,
    ).toBe(409);

    const listRes = await t.send('GET', '/api/admin/users', { cookie: superCookie });
    expect(listRes.status).toBe(200);
    expect(((await listRes.json()) as AdminUserList).users).toHaveLength(1);

    // Reset passcode.
    const patchRes = await t.send('PATCH', `/api/admin/users/${created.id}`, {
      cookie: superCookie,
      body: { passcode: 'dance-9999' },
    });
    expect(patchRes.status).toBe(200);
    expect((await t.login('toast-1234', 'sarah')).res.status).toBe(401);
    expect((await t.login('dance-9999', 'sarah')).res.status).toBe(200);
    // Leading '@' (as displayed in the UI) is accepted too.
    expect((await t.login('dance-9999', '@sarah')).res.status).toBe(200);

    // Super user cannot be modified through /users/:id.
    expect(
      (
        await t.send('PATCH', '/api/admin/users/1', {
          cookie: superCookie,
          body: { disabled: true },
        })
      ).status,
    ).toBe(404);
  });

  it('restricts moderators to moderation and display actions (forbidding pause, settings, tables, featured, users)', async () => {
    const t = setup();
    const { cookie: superCookie } = await t.login(SUPER_PASSCODE);
    await t.send('POST', '/api/admin/users', {
      cookie: superCookie,
      body: { username: 'mike', displayName: 'Mike', passcode: 'spark-4321' },
    });

    const { res, cookie: modCookie } = await t.login('spark-4321', 'mike');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      user: { username: 'mike', displayName: 'Mike', role: 'moderator' },
    });

    const mediaId = t.addMedia('pending');

    // Allowed for moderators:
    expect((await t.send('GET', '/api/admin/media?status=pending', { cookie: modCookie })).status).toBe(200);
    expect((await t.send('GET', '/api/admin/settings', { cookie: modCookie })).status).toBe(200);
    expect((await t.send('GET', '/api/admin/display', { cookie: modCookie })).status).toBe(200);
    expect((await t.send('POST', `/api/admin/media/${mediaId}/approve`, { cookie: modCookie, body: {} })).status).toBe(200);
    expect((await t.send('POST', `/api/admin/media/${mediaId}/pin`, { cookie: modCookie, body: {} })).status).toBe(200);
    expect((await t.send('POST', `/api/admin/media/${mediaId}/hide`, { cookie: modCookie, body: {} })).status).toBe(200);
    const tablesRes = await t.send('GET', '/api/admin/tables', { cookie: modCookie });
    expect(tablesRes.status).toBe(200);
    const firstTable = ((await tablesRes.json()) as { tables: { id: number }[] }).tables[0]!;
    expect((await t.send('PATCH', `/api/admin/tables/${firstTable.id}`, { cookie: modCookie, body: { label: 'VIP Table' } })).status).toBe(200);
    expect((await t.send('GET', `/api/admin/tables/${firstTable.id}/qr.svg`, { cookie: modCookie })).status).toBe(200);
    expect((await t.send('GET', '/api/admin/tables/qr-cards', { cookie: modCookie })).status).toBe(200);

    // Forbidden (403) for moderators:
    expect((await t.send('PATCH', '/api/admin/settings', { cookie: modCookie, body: { uploadsPaused: true } })).status).toBe(403);
    expect((await t.send('POST', '/api/admin/tables', { cookie: modCookie, body: { count: 1 } })).status).toBe(403);
    expect((await t.send('GET', '/api/admin/users', { cookie: modCookie })).status).toBe(403);
    expect(
      (
        await t.send('POST', '/api/admin/users', {
          cookie: modCookie,
          body: { username: 'other', displayName: 'Other', passcode: 'secret-123' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await t.send('POST', '/api/admin/featured/init', {
          cookie: modCookie,
          body: { kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500 },
        })
      ).status,
    ).toBe(403);
  });

  it('tracks and overwrites the last moderator on media (no event log table)', async () => {
    const t = setup();
    const { cookie: superCookie } = await t.login(SUPER_PASSCODE);
    const sarahRes = await t.send('POST', '/api/admin/users', {
      cookie: superCookie,
      body: { username: 'sarah', displayName: 'Sarah', passcode: 'toast-1234' },
    });
    const sarah = (await sarahRes.json()) as AdminUser;
    const { cookie: sarahCookie } = await t.login('toast-1234', 'sarah');

    const id = t.addMedia('pending');

    // Sarah approves -> moderatedBy: 'Sarah'
    t.clock.now += 1000;
    await t.send('POST', `/api/admin/media/${id}/approve`, { cookie: sarahCookie, body: {} });
    const approvedList = (await (await t.send('GET', '/api/admin/media?status=approved', { cookie: superCookie })).json()) as AdminMediaList;
    expect(approvedList.items[0]).toMatchObject({ id, moderatedBy: 'Sarah', moderatedAt: t.clock.now });

    // Couple hides -> overwrites moderated_by_user_id to Couple (1)
    t.clock.now += 2000;
    await t.send('POST', `/api/admin/media/${id}/hide`, { cookie: superCookie, body: {} });
    const hiddenList = (await (await t.send('GET', '/api/admin/media?status=hidden', { cookie: superCookie })).json()) as AdminMediaList;
    expect(hiddenList.items[0]).toMatchObject({ id, moderatedBy: 'Couple', moderatedAt: t.clock.now });

    // Sarah re-approves -> overwrites back to Sarah
    t.clock.now += 3000;
    await t.send('POST', `/api/admin/media/${id}/approve`, { cookie: sarahCookie, body: {} });
    const row = t.db.prepare('SELECT moderated_by_user_id, moderated_at FROM media WHERE id = ?').get(id) as {
      moderated_by_user_id: number;
      moderated_at: number;
    };
    expect(row).toEqual({ moderated_by_user_id: sarah.id, moderated_at: t.clock.now });
  });

  it('immediately invalidates active sessions when a moderator is disabled', async () => {
    const t = setup();
    const { cookie: superCookie } = await t.login(SUPER_PASSCODE);
    const created = (await (
      await t.send('POST', '/api/admin/users', {
        cookie: superCookie,
        body: { username: 'alex', displayName: 'Alex', passcode: 'music-5555' },
      })
    ).json()) as AdminUser;

    const { cookie: alexCookie } = await t.login('music-5555', 'alex');
    expect((await t.send('GET', '/api/admin/media?status=pending', { cookie: alexCookie })).status).toBe(200);

    await t.send('PATCH', `/api/admin/users/${created.id}`, {
      cookie: superCookie,
      body: { disabled: true },
    });

    // Existing session cookie is rejected immediately.
    expect((await t.send('GET', '/api/admin/media?status=pending', { cookie: alexCookie })).status).toBe(401);

    // Valid credentials on a disabled account return 403 account_disabled (not 401 invalid_credentials).
    const disabledLogin = await t.login('music-5555', 'alex');
    expect(disabledLogin.res.status).toBe(403);
    expect(await disabledLogin.res.json()).toMatchObject({
      error: 'account_disabled',
      message: expect.stringContaining('disabled'),
    });

    // Wrong credentials on a disabled account still return 401 invalid_credentials so account status is not leaked.
    const wrongPassLogin = await t.login('wrong-pass', 'alex');
    expect(wrongPassLogin.res.status).toBe(401);
    expect(await wrongPassLogin.res.json()).toMatchObject({ error: 'invalid_credentials' });
  });
});
