import { uploadInitSchema } from '@wedding/shared';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { clientIpFromRequest } from '../client-ip';
import type { DB } from '../db';
import { commitDevice, readDeviceId, resolveDevice } from '../device';
import { fail } from '../http';
import { MEDIA_ID_PATTERN, newDeviceId, newMediaId } from '../ids';
import { publicEndpointFromRequest } from '../public-endpoint';
import type { Logger } from '../logger';
import { KeyedSlidingWindowLimiter, SlidingWindowLimiter } from '../rate-limit';
import { readSettings } from '../settings';
import type { Storage } from '../storage';
import { completeUploadedMedia, rawObjectKey, type CompletableMediaRow } from '../upload-complete';

export interface RateLimit {
  max: number;
  windowMs: number;
}
export interface UploadLimits {
  /** Per anonymous device, counted from the media table (survives restarts). */
  perDevice: RateLimit;
  /** Per client IP when running behind a trusted reverse proxy (generous ceiling for shared venue NAT). */
  perIp?: RateLimit;
  /** Across all devices, in memory. Safety net against a runaway or hostile client. */
  global: RateLimit;
}

/**
 * Guests upload 1 file at a time so everyone gets a fair turn on the shared venue Wi-Fi;
 * 10 uploads per 10 minutes per device prevents any single phone from flooding the queue while
 * keeping per-IP and global ceilings generous enough for all ~200 guests uploading at once.
 */
export const DEFAULT_UPLOAD_LIMITS: UploadLimits = {
  perDevice: { max: 10, windowMs: 10 * 60_000 },
  perIp: { max: 300, windowMs: 60_000 },
  global: { max: 600, windowMs: 60_000 },
};

export interface UploadOptions {
  now: () => number;
  newMediaId: () => string;
  newDeviceId: () => string;
  limits: UploadLimits;
  /** Trust CF-Connecting-IP / X-Forwarded-For / X-Real-IP headers for per-IP ceiling. */
  trustProxy?: boolean;
  /** Build storage links from the browser's own host on this port (development; see public-endpoint.ts). */
  publicStoragePort?: number;
}

export interface UploadDeps extends Partial<UploadOptions> {
  db: DB;
  storage: Storage;
  logger: Logger;
}

export function uploadRoutes(deps: UploadDeps) {
  const { db, storage, logger } = deps;
  const now = deps.now ?? Date.now;
  const makeMediaId = deps.newMediaId ?? (() => newMediaId(now()));
  const makeDeviceId = deps.newDeviceId ?? newDeviceId;
  const limits = deps.limits ?? DEFAULT_UPLOAD_LIMITS;
  const trustProxy = deps.trustProxy ?? false;
  const perIpLimiter = limits.perIp ? new KeyedSlidingWindowLimiter(limits.perIp.max, limits.perIp.windowMs) : null;
  const globalLimiter = new SlidingWindowLimiter(limits.global.max, limits.global.windowMs);

  const app = new Hono();

  // Responses are per device and must never be cached by browsers or proxies.
  app.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  /**
   * Step 1 of an upload. Validates the request, then returns a short-lived presigned URL the
   * browser PUTs the file to directly. The file never passes through this server.
   */
  app.post(
    '/init',
    bodyLimit({
      maxSize: 4 * 1024,
      onError: (c) => fail(c, 413, 'payload_too_large', 'That request was too large.'),
    }),
    async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return fail(c, 400, 'invalid_json', 'The request body must be valid JSON.');
      }

      const parsed = uploadInitSchema.safeParse(body);
      if (!parsed.success) {
        return c.json(
          {
            error: 'invalid_request',
            message: 'The upload request was not valid.',
            issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          },
          400,
        );
      }
      const input = parsed.data;

      if (readSettings(db).uploadsPaused) {
        return fail(c, 409, 'uploads_paused', 'Uploads are paused for a moment. Please try again shortly.');
      }

      const table = db.prepare('SELECT id FROM seating_tables WHERE code = ?').get(input.tableCode) as
        | { id: number }
        | undefined;
      if (!table) {
        return fail(c, 404, 'unknown_table', 'We did not recognise that table. Please scan the QR code on your table again.');
      }

      // Normally the cookie already exists: the upload page receives it when it loads (see the
      // table info route), so simultaneous first uploads cannot each invent a different device.
      const device = resolveDevice(c, makeDeviceId);
      const deviceId = device.id;
      const t = now();

      // Per-device limit, derived from stored uploads (rejected ones count: they used a slot).
      const usage = db
        .prepare('SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM media WHERE device_id = ? AND created_at > ?')
        .get(deviceId, t - limits.perDevice.windowMs) as { n: number; oldest: number | null };
      if (usage.n >= limits.perDevice.max) {
        const retryAfterMs = (usage.oldest ?? t) + limits.perDevice.windowMs - t;
        return tooManyRequests(c, retryAfterMs);
      }

      if (trustProxy && perIpLimiter) {
        const clientIp = clientIpFromRequest(c, true);
        if (clientIp) {
          const perIp = perIpLimiter.tryAcquire(clientIp, t);
          if (!perIp.ok) {
            logger.warn({ clientIp }, 'upload init refused: per-IP rate limit exceeded');
            return tooManyRequests(c, perIp.retryAfterMs);
          }
        }
      }

      const global = globalLimiter.tryAcquire(t);
      if (!global.ok) return tooManyRequests(c, global.retryAfterMs);

      const id = makeMediaId();
      const rawKey = rawObjectKey(id, input.contentType);
      // Presigning is a local computation (no network), so do it before touching the database.
      const url = await storage.presignPut(
        rawKey,
        input.contentType,
        undefined,
        deps.publicStoragePort ? publicEndpointFromRequest(c, deps.publicStoragePort) : undefined,
      );

      db.prepare(
        `INSERT INTO media (id, seating_table_id, device_id, kind, status, is_featured, content_type, raw_key, size_bytes, created_at)
         VALUES (@id, @table, @device, @kind, 'uploading', 0, @contentType, @rawKey, @size, @createdAt)`,
      ).run({
        id,
        table: table.id,
        device: deviceId,
        kind: input.kind,
        contentType: input.contentType,
        rawKey,
        size: input.sizeBytes,
        createdAt: t,
      });

      commitDevice(c, device);

      logger.info({ mediaId: id, kind: input.kind, sizeBytes: input.sizeBytes }, 'upload started');
      return c.json(
        {
          mediaId: id,
          // The browser must send exactly this Content-Type: it is part of the signature.
          upload: { url, method: 'PUT', headers: { 'Content-Type': input.contentType } },
        },
        201,
      );
    },
  );

  /**
   * Step 2, after the browser finished the PUT. The client is never trusted: the server checks
   * the stored object's real size, declared type and actual bytes before accepting it.
   * Safe to call repeatedly (retries after a network drop).
   */
  app.post('/:id/complete', async (c) => {
    const id = c.req.param('id');
    const deviceId = readDeviceId(c);

    // Unknown ids and other people's ids look identical: guests can only touch their own uploads.
    const row =
      deviceId && MEDIA_ID_PATTERN.test(id)
        ? (db.prepare('SELECT id, kind, status, content_type, raw_key FROM media WHERE id = ? AND device_id = ?').get(
            id,
            deviceId,
          ) as CompletableMediaRow | undefined)
        : undefined;
    if (!row) {
      // The reason matters when debugging: no cookie points at a cookie problem, a cookie with an
      // unknown id points at a different device or an old/removed upload.
      logger.warn(
        { mediaId: id, hasDeviceCookie: Boolean(deviceId), validId: MEDIA_ID_PATTERN.test(id) },
        'completion refused: no such upload for this device',
      );
      return fail(c, 404, 'not_found', 'We could not find that upload.');
    }

    return completeUploadedMedia(c, { db, storage, logger, row, skipModeration: false, now: now() });
  });

  return app;
}

function tooManyRequests(c: Context, retryAfterMs: number) {
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  c.header('Retry-After', String(retryAfterSeconds));
  return fail(c, 429, 'rate_limited', 'You are uploading very quickly. Please wait a moment and try again.', {
    retryAfterSeconds,
  });
}
