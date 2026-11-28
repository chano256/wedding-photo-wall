import { Hono } from 'hono';
import type { DB } from '../db';
import type { Storage } from '../storage';
import { errorMessage, withTimeout } from '../util';

export interface HealthDeps {
  db: DB;
  storage: Pick<Storage, 'ping'>;
  version: string;
  startedAt: number;
}

interface Check {
  ok: boolean;
  error?: string;
}

function checkDatabase(db: DB): Check {
  try {
    db.prepare('SELECT 1 AS ok').get();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

async function checkStorage(storage: Pick<Storage, 'ping'>): Promise<Check> {
  try {
    await withTimeout(storage.ping(), 3000, 'storage ping');
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export function healthRoutes({ db, storage, version, startedAt }: HealthDeps) {
  const app = new Hono();

  // Liveness: the process is up. Used by Docker healthchecks and uptime monitors.
  app.get('/live', (c) => c.json({ status: 'ok' }));

  // Readiness: dependencies are reachable. 503 when anything is down.
  app.get('/', async (c) => {
    const checks = { database: checkDatabase(db), storage: await checkStorage(storage) };
    const ok = checks.database.ok && checks.storage.ok;
    return c.json(
      {
        status: ok ? 'ok' : 'degraded',
        version,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        checks,
      },
      ok ? 200 : 503,
    );
  });

  return app;
}
