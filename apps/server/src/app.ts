import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { AdminConfig } from './admin/config';
import type { Config } from './config';
import type { DB } from './db';
import { DisplayState } from './display-state';
import type { Logger } from './logger';
import { adminRoutes } from './routes/admin';
import { displayRoutes } from './routes/display';
import { healthRoutes } from './routes/health';
import { tableRoutes } from './routes/tables';
import { DEFAULT_UPLOAD_LIMITS, uploadRoutes, type UploadLimits, type UploadOptions } from './routes/uploads';
import type { ErrorReporter } from './sentry';
import type { Storage } from './storage';

export interface AppDeps {
  config: Pick<Config, 'WEB_DIST_DIR' | 'APP_VERSION'> &
    Partial<
      Pick<Config, 'TRUST_PROXY' | 'UPLOAD_MAX_PER_DEVICE' | 'UPLOAD_WINDOW_MINUTES' | 'FEATURED_PASSCODE'>
    >;
  db: DB;
  storage: Storage;
  logger: Logger;
  startedAt?: number;
  /** Overrides for tests (clock, id generation, rate limits). */
  uploads?: Partial<UploadOptions>;
  /** Admin credentials. Omitted means the admin area is disabled. */
  admin?: AdminConfig;
  /** Clock for the admin area (tests). */
  clock?: () => number;
  /** Development: build storage links from the browser's own host on this port. */
  publicStoragePort?: number;
  /** Optional error reporter (Sentry) for unhandled route errors. */
  errorReporter?: ErrorReporter;
}

export function createApp({
  config,
  db,
  storage,
  logger,
  startedAt = Date.now(),
  uploads,
  admin = { enabled: false },
  clock,
  publicStoragePort,
  errorReporter,
}: AppDeps) {
  const app = new Hono();

  app.use('*', async (c, next) => {
    const start = performance.now();
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'same-origin');
    c.header('Permissions-Policy', 'geolocation=(), microphone=()');
    if (c.req.path === '/api/health/live') return;
    const fields = {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms: Math.round(performance.now() - start),
    };
    if (c.req.path.startsWith('/api')) logger.info(fields, 'request');
    else logger.debug(fields, 'request');
  });

  app.onError((err, c) => {
    logger.error({ err }, 'unhandled error');
    void errorReporter?.captureException(err, { method: c.req.method, path: c.req.path });
    return c.json({ error: 'internal_error' }, 500);
  });

  app.route('/api/health', healthRoutes({ db, storage, version: config.APP_VERSION, startedAt }));

  app.route('/api/tables', tableRoutes({ db, newDeviceId: uploads?.newDeviceId }));
  const displayState = new DisplayState();
  app.route('/api/display', displayRoutes({ db, storage, state: displayState, now: clock, publicStoragePort }));
  app.route(
    '/api/admin',
    adminRoutes({
      db,
      storage,
      logger,
      admin,
      now: clock,
      publicStoragePort,
      displayState,
      featuredPasscode: config.FEATURED_PASSCODE,
    }),
  );
  const configuredLimits: UploadLimits = {
    ...DEFAULT_UPLOAD_LIMITS,
    perDevice: {
      max: config.UPLOAD_MAX_PER_DEVICE ?? DEFAULT_UPLOAD_LIMITS.perDevice.max,
      windowMs:
        config.UPLOAD_WINDOW_MINUTES !== undefined
          ? config.UPLOAD_WINDOW_MINUTES * 60_000
          : DEFAULT_UPLOAD_LIMITS.perDevice.windowMs,
    },
  };
  app.route(
    '/api/uploads',
    uploadRoutes({
      db,
      storage,
      logger,
      publicStoragePort,
      trustProxy: config.TRUST_PROXY,
      limits: configuredLimits,
      ...uploads,
    }),
  );

  // Anything else under /api is a JSON 404 (never the SPA shell).
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  // Serve the built Vue app (production / Docker). In development Vite serves it instead.
  const webDist = config.WEB_DIST_DIR ? path.resolve(config.WEB_DIST_DIR) : undefined;
  if (webDist && fs.existsSync(path.join(webDist, 'index.html'))) {
    // serveStatic expects a root relative to the working directory.
    const root = path.relative(process.cwd(), webDist) || '.';
    app.use('/*', serveStatic({ root }));
    // SPA fallback so deep links like /t/<code> and /display load the app.
    app.get('*', serveStatic({ root, path: 'index.html' }));
  }

  return app;
}
