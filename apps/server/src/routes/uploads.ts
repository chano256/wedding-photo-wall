import { LIMITS, uploadInitSchema, type MediaKind, type UploadRejectionReason } from '@wedding/shared';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { DB } from '../db';
import { commitDevice, readDeviceId, resolveDevice } from '../device';
import { MEDIA_ID_PATTERN, newDeviceId, newMediaId } from '../ids';
import { publicEndpointFromRequest } from '../public-endpoint';
import type { Logger } from '../logger';
import { SlidingWindowLimiter } from '../rate-limit';
import { readSettings } from '../settings';
import { SNIFF_BYTES, sniffMediaKind } from '../sniff';
import type { Storage } from '../storage';
import { errorMessage } from '../util';

export interface RateLimit {
  max: number;
  windowMs: number;
}
export interface UploadLimits {
  /** Per anonymous device, counted from the media table (survives restarts). */
  perDevice: RateLimit;
  /** Across all devices, in memory. Safety net against a runaway or hostile client. */
  global: RateLimit;
}

/**
 * Deliberately generous: guests may pick 40 photos at once, and all guests share one router IP,
 * so these only stop runaway behaviour, not normal use.
 */
export const DEFAULT_UPLOAD_LIMITS: UploadLimits = {
  perDevice: { max: 60, windowMs: 10 * 60_000 },
  global: { max: 600, windowMs: 60_000 },
};

export interface UploadOptions {
  now: () => number;
  newMediaId: () => string;
  newDeviceId: () => string;
  limits: UploadLimits;
  /** Build storage links from the browser's own host on this port (development; see public-endpoint.ts). */
  publicStoragePort?: number;
}

export interface UploadDeps extends Partial<UploadOptions> {
  db: DB;
  storage: Storage;
  logger: Logger;
}

const REJECTION_MESSAGES: Record<UploadRejectionReason, string> = {
  empty: 'That file was empty. Please try another one.',
  too_large: 'That file is too large. Please try a smaller one.',
  wrong_type: 'That file type is not supported. Please choose a photo or a short video.',
};

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
};

type ErrorStatus = 400 | 404 | 409 | 413 | 422 | 429 | 503;

function fail(c: Context, status: ErrorStatus, error: string, message: string, extra: Record<string, unknown> = {}) {
  return c.json({ error, message, ...extra }, status);
}

interface MediaRow {
  id: string;
  kind: MediaKind;
  status: string;
  content_type: string;
  raw_key: string;
}

export function uploadRoutes(deps: UploadDeps) {
  const { db, storage, logger } = deps;
  const now = deps.now ?? Date.now;
  const makeMediaId = deps.newMediaId ?? (() => newMediaId(now()));
  const makeDeviceId = deps.newDeviceId ?? newDeviceId;
  const limits = deps.limits ?? DEFAULT_UPLOAD_LIMITS;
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

      const global = globalLimiter.tryAcquire(t);
      if (!global.ok) return tooManyRequests(c, global.retryAfterMs);

      const id = makeMediaId();
      const rawKey = `raw/${id}.${EXTENSIONS[input.contentType]}`;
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
          ) as MediaRow | undefined)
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

    if (row.status === 'rejected') {
      return fail(c, 422, 'upload_rejected', 'That file was not accepted.');
    }
    if (row.status !== 'uploading') {
      return c.json({ mediaId: row.id, status: row.status }); // already completed: idempotent
    }

    const unavailable = (error: unknown) => {
      logger.error({ mediaId: id, error: errorMessage(error) }, 'storage unavailable during upload completion');
      return fail(c, 503, 'storage_unavailable', 'We could not check your upload yet. Please try again.');
    };

    let info;
    try {
      info = await storage.head(row.raw_key);
    } catch (error) {
      return unavailable(error);
    }
    if (!info) {
      return fail(c, 409, 'upload_incomplete', 'The file has not finished uploading yet.');
    }

    const reject = async (reason: UploadRejectionReason) => {
      try {
        await storage.remove(row.raw_key);
      } catch (error) {
        logger.warn({ mediaId: id, error: errorMessage(error) }, 'could not delete rejected object');
      }
      db.prepare("UPDATE media SET status = 'rejected' WHERE id = ? AND status = 'uploading'").run(id);
      logger.warn({ mediaId: id, reason, sizeBytes: info.size }, 'upload rejected');
      return fail(c, 422, 'upload_rejected', REJECTION_MESSAGES[reason], { reason });
    };

    const maxBytes = row.kind === 'photo' ? LIMITS.maxPhotoBytes : LIMITS.maxVideoBytes;
    if (info.size === 0) return reject('empty');
    if (info.size > maxBytes) return reject('too_large'); // enforced on the ACTUAL size, not the declared one

    // Some S3 servers do not enforce the signed Content-Type, so check what was actually stored.
    const storedType = info.contentType?.split(';')[0]?.trim().toLowerCase();
    if (storedType && storedType !== row.content_type) return reject('wrong_type');

    let start: Uint8Array;
    try {
      start = await storage.readStart(row.raw_key, SNIFF_BYTES);
    } catch (error) {
      return unavailable(error);
    }
    if (sniffMediaKind(start) !== row.kind) return reject('wrong_type');

    // Nothing is ever approved automatically: photos wait for a person. Videos must be
    // processed first (Phase 5), so they wait in "processing" with a queued job.
    const nextStatus = row.kind === 'video' ? 'processing' : 'pending';
    const t = now();

    const accepted = db.transaction(() => {
      const result = db
        .prepare("UPDATE media SET status = ?, size_bytes = ? WHERE id = ? AND status = 'uploading'")
        .run(nextStatus, info.size, id);
      if (result.changes !== 1) return false;
      if (row.kind === 'video') {
        db.prepare("INSERT INTO jobs (media_id, type, created_at, updated_at) VALUES (?, 'process_video', ?, ?)").run(
          id,
          t,
          t,
        );
      }
      return true;
    })();

    if (!accepted) {
      // A concurrent completion won the race; report the state it left behind.
      const current = db.prepare('SELECT status FROM media WHERE id = ?').get(id) as { status: string };
      return c.json({ mediaId: id, status: current.status });
    }

    logger.info({ mediaId: id, status: nextStatus, sizeBytes: info.size }, 'upload completed');
    return c.json({ mediaId: id, status: nextStatus });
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
