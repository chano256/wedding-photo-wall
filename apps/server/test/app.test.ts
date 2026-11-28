import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createLogger } from '../src/logger';
import type { Storage } from '../src/storage';
import { freshDb } from './helpers';

const logger = createLogger('silent');

const fakeStorage = (ping: () => Promise<void>): Storage =>
  ({ bucket: 'b', ping }) as unknown as Storage;

const build = (opts: { ping?: () => Promise<void>; webDist?: string } = {}) =>
  createApp({
    config: { WEB_DIST_DIR: opts.webDist, APP_VERSION: 'test' },
    db: freshDb(),
    storage: fakeStorage(opts.ping ?? (async () => {})),
    logger,
  });

describe('health', () => {
  it('liveness is always ok', async () => {
    const res = await build().request('/api/health/live');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('readiness is ok when database and storage respond', async () => {
    const res = await build().request('/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; version: string; checks: Record<string, { ok: boolean }> };
    expect(body.status).toBe('ok');
    expect(body.version).toBe('test');
    expect(body.checks.database?.ok).toBe(true);
    expect(body.checks.storage?.ok).toBe(true);
  });

  it('readiness is 503 and explains why when storage is down', async () => {
    const res = await build({ ping: async () => Promise.reject(new Error('connect ECONNREFUSED')) }).request(
      '/api/health',
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { status: string; checks: { storage: { ok: boolean; error: string } } };
    expect(body.status).toBe('degraded');
    expect(body.checks.storage.ok).toBe(false);
    expect(body.checks.storage.error).toContain('ECONNREFUSED');
  });

  it('readiness is 503 when the database is closed', async () => {
    const db = freshDb();
    db.close();
    const app = createApp({
      config: { WEB_DIST_DIR: undefined, APP_VERSION: 'test' },
      db,
      storage: fakeStorage(async () => {}),
      logger,
    });
    expect((await app.request('/api/health')).status).toBe(503);
  });
});

describe('routing', () => {
  it('returns a JSON 404 for unknown API routes', async () => {
    const res = await build().request('/api/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('serves the built web app with an SPA fallback, but never for /api', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedding-web-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>shell</title>');
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log(1)');
    const app = build({ webDist: dir });

    expect(await (await app.request('/')).text()).toContain('shell');
    expect(await (await app.request('/t/tbl-0001')).text()).toContain('shell');
    expect(await (await app.request('/display')).text()).toContain('shell');
    expect(await (await app.request('/assets/app.js')).text()).toBe('console.log(1)');
    expect((await app.request('/api/missing')).headers.get('content-type')).toContain('application/json');
  });
});
