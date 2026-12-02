import { DEFAULT_THEME_ACCENT } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createLogger } from '../src/logger';
import { seedTables } from '../src/tables';
import { freshDb } from './helpers';
import { MemoryStorage } from './memory-storage';

function setup() {
  const db = freshDb();
  const created = seedTables(db, { count: 2, extras: ['Head table'] }).created;
  const app = createApp({
    config: { WEB_DIST_DIR: undefined, APP_VERSION: 'test' },
    db,
    storage: new MemoryStorage(),
    logger: createLogger('silent'),
  });
  return { app, db, codes: Object.fromEntries(created.map((t) => [t.label, t.code])) };
}

describe('GET /api/tables/:code', () => {
  it('returns the table label, upload status, and wedding theme accent', async () => {
    const t = setup();
    const res = await t.app.request(`/api/tables/${t.codes['Head table']}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      label: 'Head table',
      uploadsPaused: false,
      themeAccent: DEFAULT_THEME_ACCENT,
    });
  });

  it('reports a pause and custom theme color', async () => {
    const t = setup();
    t.db.prepare("UPDATE settings SET value = 'true' WHERE key = 'uploads_paused'").run();
    t.db.prepare("UPDATE settings SET value = '#7a263a' WHERE key = 'theme_accent'").run();
    const res = await t.app.request(`/api/tables/${t.codes['Table 1']}`);
    expect(await res.json()).toEqual({ label: 'Table 1', uploadsPaused: true, themeAccent: '#7a263a' });
  });

  it('answers 404 for unknown or malformed codes alike', async () => {
    const t = setup();
    for (const code of ['zzzzzzzz', 'ab', '..%2F..%2Fetc', 'a'.repeat(40)]) {
      const res = await t.app.request(`/api/tables/${code}`);
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe('unknown_table');
    }
  });
});

describe('device cookie on page load', () => {
  it('issues an anonymous HttpOnly cookie on the first visit and never replaces it', async () => {
    const t = setup();
    const url = `/api/tables/${t.codes['Table 1']}`;
    const first = await t.app.request(url);
    const setCookie = first.headers.get('set-cookie')!;
    expect(setCookie).toMatch(/^wd=[A-Za-z0-9_-]{16,}/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const again = await t.app.request(url, { headers: { cookie: setCookie.split(';')[0]! } });
    expect(again.headers.get('set-cookie')).toBeNull();
  });

  it('does not hand out cookies for unknown tables', async () => {
    const t = setup();
    expect((await t.app.request('/api/tables/zzzzzzzz')).headers.get('set-cookie')).toBeNull();
  });
});
