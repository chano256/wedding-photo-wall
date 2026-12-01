import { serve } from '@hono/node-server';
import { loadAdminConfig } from './admin/config';
import { createApp } from './app';
import { loadConfig } from './config';
import { openDatabase } from './db';
import { runMigrations } from './db/migrate';
import { createLogger } from './logger';
import { parsePublicPort } from './public-endpoint';
import { createStorage } from './storage';
import { errorMessage, retry } from './util';
import { createVideoWorker } from './worker';

async function main() {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);

  const db = openDatabase(config.DATABASE_PATH);
  const migrations = runMigrations(db);
  logger.info(
    { applied: migrations.applied, alreadyApplied: migrations.alreadyApplied, path: config.DATABASE_PATH },
    'database ready',
  );

  const storage = createStorage(config);
  if (config.S3_AUTO_CREATE_BUCKET) {
    // Local convenience. Runs in the background so the server starts listening immediately and
    // /api/health reports storage as degraded until it is reachable (storage may still be
    // starting under docker compose, and a storage hiccup must never stop the app booting).
    retry(() => storage.ensureBucket(), {
      retries: 60,
      delayMs: 1000,
      onRetry: (error, attempt) => {
        if (attempt === 1 || attempt % 10 === 0) {
          logger.warn({ attempt, error: errorMessage(error) }, 'waiting for storage');
        }
      },
    }).then(
      (result) => logger.info({ bucket: storage.bucket, ...result }, 'storage ready'),
      (error) => logger.error({ error: errorMessage(error) }, 'could not prepare storage bucket'),
    );
  }

  const admin = loadAdminConfig();
  if (admin.enabled) logger.info({ sessionHours: admin.sessionTtlMs / 3_600_000 }, 'admin area enabled');
  else logger.warn('admin area disabled: set ADMIN_PASSCODE in .env to enable it');
  if (process.env.ADMIN_SECRET_PATH) logger.warn('ADMIN_SECRET_PATH is no longer used; the admin page is simply /admin');

  const publicStoragePort = parsePublicPort();
  if (publicStoragePort) logger.info({ publicStoragePort }, 'storage links follow the address the browser used');

  const app = createApp({ config, db, storage, logger, admin, publicStoragePort });
  const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
    logger.info({ port: info.port, host: config.HOST, version: config.APP_VERSION }, 'server listening');
  });

  const worker = createVideoWorker({ db, storage, logger });
  worker.start();

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    const workerStopped = worker.stop().catch((err) => {
      logger.error({ error: errorMessage(err) }, 'video worker failed to stop cleanly');
    });
    server.close(() => {
      void workerStopped.finally(() => {
        db.close();
        process.exit(0);
      });
    });
    // Do not hang forever on open keep-alive connections.
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Crash fast and let the container restart policy bring us back clean.
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'unhandled rejection');
    process.exit(1);
  });
}

main().catch((error) => {
  // Logger may not exist yet (config errors), so write plainly.
  console.error(errorMessage(error));
  process.exit(1);
});
