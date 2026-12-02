import {
  adminLoginSchema,
  ADMIN_LIST_STATUSES,
  bulkModerationSchema,
  featuredInitSchema,
  LIMITS,
  MEDIA_STATUSES,
  parseScreenNumber,
  settingsPatchSchema,
  tableCreateSchema,
  tableRenameSchema,
  userCreateSchema,
  userUpdateSchema,
  type AdminDisplayState,
  type AdminMediaItem,
  type AdminMediaList,
  type AdminSession,
  type AdminSessionUser,
  type AdminTable,
  type AdminTableCreateResult,
  type AdminTableList,
  type AdminTableMetric,
  type AdminTableMetrics,
  type AdminUserList,
  type BulkModerationResult,
  type DeleteMediaResult,
  type MediaStatus,
  type ModerationAction,
  type ModerationResult,
  type PinResult,
} from '@wedding/shared';
import { Hono, type Context, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AdminConfig } from '../admin/config';
import { moderate, resultingStatus } from '../admin/moderation';
import {
  createUserSessionToken,
  safeEqual,
  SESSION_COOKIE,
  verifyUserSessionToken,
} from '../admin/session';
import {
  createModerator,
  findUserById,
  findUserByUsername,
  listModerators,
  SUPER_USER_ID,
  toSessionUser,
  updateModerator,
  verifyPassword,
} from '../admin/users';
import type { DB } from '../db';
import { DisplayState } from '../display-state';
import { isHttps } from '../device';
import { sanitizeFolderName } from '../export';
import { fail } from '../http';
import { MEDIA_ID_PATTERN, newMediaId } from '../ids';
import { originFromRequest, publicEndpointFromRequest } from '../public-endpoint';
import {
  QR_CARD_LAYOUTS,
  QR_CARD_PAPERS,
  renderQrCardsHtml,
  renderQrSvg,
  WIFI_SECURITIES,
  type WifiConfig,
} from '../qr-cards';
import type { Logger } from '../logger';
import { FailureLimiter } from '../rate-limit';
import { readSettings, writeSettings } from '../settings';
import type { Storage } from '../storage';
import { buildTableUrl, createTables, listTables } from '../tables';
import { completeUploadedMedia, rawObjectKey, type CompletableMediaRow } from '../upload-complete';

export interface AdminDeps {
  db: DB;
  storage: Storage;
  logger: Logger;
  admin: AdminConfig;
  now?: () => number;
  newMediaId?: () => string;
  /** Development: build thumbnail links from the browser's own host on this port. */
  publicStoragePort?: number;
  /** What the venue screens are showing (shared with the public display routes). */
  displayState?: DisplayState;
}

// 5 wrong passcodes within 10 minutes lock login for one minute. Short on purpose: anyone who can
// reach the page could trigger it, so it must never keep the real admin out for long. Long
// passcodes (12+ characters) are what actually stop guessing.
const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 10 * 60_000;
const LOGIN_LOCK_MS = 60_000;
const COOKIE_PATH = '/api/admin';

const listQuery = z.object({
  status: z.enum(ADMIN_LIST_STATUSES).default('pending'),
  limit: z.coerce.number().int().min(1).max(200).default(60),
  cursor: z
    .string()
    .regex(/^\d+:[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
});

interface MediaRow {
  id: string;
  kind: 'photo' | 'video';
  status: MediaStatus;
  is_featured: number;
  pinned_at: number | null;
  caption: string | null;
  label: string | null;
  size_bytes: number | null;
  duration_ms: number | null;
  created_at: number;
  approved_at: number | null;
  moderated_by_name: string | null;
  moderated_at: number | null;
  raw_key: string;
  web_key: string | null;
  thumb_key: string | null;
}

type AdminEnv = { Variables: { user: AdminSessionUser } };

async function readJson(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

const invalid = (c: Context, error: z.ZodError) =>
  c.json(
    {
      error: 'invalid_request',
      message: 'The request was not valid.',
      issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    },
    400,
  );

export function adminRoutes({
  db,
  storage,
  logger,
  admin,
  now = Date.now,
  newMediaId: makeId,
  publicStoragePort,
  displayState = new DisplayState(),
}: AdminDeps) {
  const makeMediaId = makeId ?? (() => newMediaId(now()));
  const app = new Hono<AdminEnv>();

  app.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  // Secure by default: with no credentials configured there is no admin at all.
  if (!admin.enabled) {
    app.get('/session', (c) =>
      c.json<AdminSession>({
        enabled: false,
        authenticated: false,
      }),
    );
    app.all('*', (c) =>
      fail(c, 503, 'admin_disabled', 'The admin area is not configured. Set ADMIN_PASSCODE.'),
    );
    return app;
  }

  const { passcode, sessionSecret, sessionTtlMs } = admin;
  const failures = new FailureLimiter(LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS, LOGIN_LOCK_MS);

  const resolveSessionUser = (c: Context<AdminEnv>): AdminSessionUser | null => {
    const principal = verifyUserSessionToken(getCookie(c, SESSION_COOKIE), sessionSecret, now());
    if (!principal) return null;
    const row = findUserById(db, principal.userId);
    if (!row || row.role !== principal.role || row.disabled_at !== null) return null;
    return toSessionUser(row);
  };

  const requireAdmin = async (c: Context<AdminEnv>, next: Next) => {
    const user = resolveSessionUser(c);
    if (!user) return fail(c, 401, 'unauthorized', 'Please log in.');
    c.set('user', user);
    await next();
  };

  const requireSuper = async (c: Context<AdminEnv>, next: Next) => {
    if (c.get('user').role !== 'super') {
      return fail(c, 403, 'forbidden', 'Only the couple (super admin) can do that.');
    }
    await next();
  };

  // Mutations must be JSON: a cross-site form cannot send that without a CORS preflight.
  const requireJson = async (c: Context, next: Next) => {
    const mutating = c.req.method !== 'GET' && c.req.method !== 'HEAD';
    if (mutating && !c.req.header('content-type')?.toLowerCase().startsWith('application/json')) {
      return fail(c, 415, 'unsupported_media_type', 'Requests must be JSON.');
    }
    await next();
  };

  app.get('/session', (c) => {
    const user = resolveSessionUser(c);
    return c.json<AdminSession>({
      enabled: true,
      authenticated: user !== null,
      ...(user ? { user } : {}),
    });
  });

  app.post(
    '/login',
    bodyLimit({ maxSize: 2 * 1024, onError: (c) => fail(c, 413, 'payload_too_large', 'That request was too large.') }),
    requireJson,
    async (c) => {
      const body = await readJson(c);
      const parsed = body.ok ? adminLoginSchema.safeParse(body.value) : null;
      if (!parsed?.success) return fail(c, 400, 'invalid_request', 'Enter the passcode.');

      const t = now();
      const lockedMs = failures.lockedForMs(t);
      if (lockedMs > 0) {
        const retryAfterSeconds = Math.ceil(lockedMs / 1000);
        c.header('Retry-After', String(retryAfterSeconds));
        logger.warn({ retryAfterSeconds }, 'admin login refused: too many failed attempts');
        return fail(c, 429, 'locked_out', 'Too many wrong attempts. Please wait a minute and try again.', { retryAfterSeconds });
      }

      const username = (parsed.data.username?.trim().toLowerCase() ?? '').replace(/^@+/, '');
      let sessionUser: AdminSessionUser | null = null;
      let accountDisabled = false;

      if (!username || username === 'couple') {
        if (safeEqual(parsed.data.passcode, passcode)) {
          const superRow = findUserById(db, SUPER_USER_ID);
          if (superRow) {
            if (superRow.disabled_at !== null) accountDisabled = true;
            else sessionUser = toSessionUser(superRow);
          }
        }
      } else {
        const row = findUserByUsername(db, username);
        if (row && row.role === 'moderator' && verifyPassword(parsed.data.passcode, row.password_hash)) {
          if (row.disabled_at !== null) accountDisabled = true;
          else sessionUser = toSessionUser(row);
        }
      }

      if (accountDisabled) {
        logger.warn({ username: username || 'couple' }, 'admin login refused: account disabled');
        return fail(
          c,
          403,
          'account_disabled',
          'This account has been disabled.',
        );
      }

      if (!sessionUser) {
        failures.recordFailure(t);
        logger.warn({ username: username || 'couple' }, 'admin login failed: invalid credentials');
        return fail(
          c,
          401,
          'invalid_credentials',
          username && username !== 'couple' ? 'That username or passcode was not right.' : 'That passcode was not right.',
        );
      }

      failures.reset();
      setCookie(
        c,
        SESSION_COOKIE,
        createUserSessionToken(sessionSecret, { userId: sessionUser.id, role: sessionUser.role }, t, sessionTtlMs),
        {
          path: COOKIE_PATH,
          httpOnly: true,
          sameSite: 'Strict',
          secure: isHttps(c),
          maxAge: Math.floor(sessionTtlMs / 1000),
        },
      );
      logger.info({ userId: sessionUser.id, username: sessionUser.username, role: sessionUser.role }, 'admin logged in');
      return c.json({ ok: true, user: sessionUser });
    },
  );

  app.post('/logout', requireJson, (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: COOKIE_PATH });
    return c.json({ ok: true });
  });

  // Everything below needs a valid session.
  for (const path of ['/media', '/media/*', '/featured', '/featured/*', '/settings', '/display', '/display/*', '/metrics', '/metrics/*', '/tables', '/tables/*', '/users', '/users/*'])
    app.use(path, requireAdmin, requireJson);

  // Featured media, table creation, and user management belong exclusively to the couple (super admin).
  for (const path of ['/featured', '/featured/*', '/users', '/users/*'])
    app.use(path, requireSuper);

  const toItem = async (r: MediaRow, publicEndpoint: string | undefined): Promise<AdminMediaItem> => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    isFeatured: r.is_featured === 1,
    pinned: r.pinned_at !== null,
    caption: r.caption,
    tableLabel: r.label,
    sizeBytes: r.size_bytes,
    durationMs: r.duration_ms,
    createdAt: r.created_at,
    approvedAt: r.approved_at,
    moderatedBy: r.moderated_by_name ?? null,
    moderatedAt: r.moderated_at ?? null,
    url: await storage.presignGet(r.web_key ?? r.raw_key, undefined, publicEndpoint),
    thumbUrl: r.thumb_key ? await storage.presignGet(r.thumb_key, undefined, publicEndpoint) : null,
  });

  /* ------------------------------ moderation ------------------------------ */

  app.get('/media', async (c) => {
    const query = listQuery.safeParse(c.req.query());
    if (!query.success) return invalid(c, query.error);
    const { status, limit, cursor } = query.data;

    const params: Record<string, string | number> = { status, limit: limit + 1 };
    let after = '';
    if (cursor) {
      const [ts, id] = cursor.split(':') as [string, string];
      params.ts = Number(ts);
      params.id = id;
      after = 'AND (m.created_at < @ts OR (m.created_at = @ts AND m.id < @id))';
    }
    const rows = db
      .prepare(
        `SELECT m.id, m.kind, m.status, m.is_featured, m.pinned_at, m.caption, t.label, m.size_bytes, m.duration_ms, m.created_at, m.approved_at, u.display_name AS moderated_by_name, m.moderated_at, m.raw_key, m.web_key, m.thumb_key
           FROM media m
           LEFT JOIN seating_tables t ON t.id = m.seating_table_id
           LEFT JOIN users u ON u.id = m.moderated_by_user_id
          WHERE m.status = @status ${after}
          ORDER BY m.created_at DESC, m.id DESC LIMIT @limit`,
      )
      .all(params) as MediaRow[];

    const page = rows.slice(0, limit);
    const publicEndpoint = publicStoragePort ? publicEndpointFromRequest(c, publicStoragePort) : undefined;
    const items = await Promise.all(page.map((r) => toItem(r, publicEndpoint)));

    const counts = Object.fromEntries(MEDIA_STATUSES.map((s) => [s, 0])) as Record<MediaStatus, number>;
    for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM media GROUP BY status').all() as {
      status: MediaStatus;
      n: number;
    }[]) {
      counts[row.status] = row.n;
    }

    const last = page[page.length - 1];
    const nextCursor = rows.length > limit && last ? `${last.created_at}:${last.id}` : null;
    return c.json<AdminMediaList>({ items, counts, nextCursor });
  });

  app.post(
    '/media/bulk',
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => fail(c, 413, 'payload_too_large', 'That request was too large.') }),
    async (c) => {
      const body = await readJson(c);
      if (!body.ok) return fail(c, 400, 'invalid_json', 'The request body must be valid JSON.');
      const parsed = bulkModerationSchema.safeParse(body.value);
      if (!parsed.success) return invalid(c, parsed.error);

      const actor = c.get('user');
      const { ids, action } = parsed.data;
      const outcome: BulkModerationResult = moderate(db, ids, action, now(), actor.id);
      logger.info({ action, actor: actor.username, ...outcome }, 'bulk moderation');
      return c.json(outcome);
    },
  );

  for (const action of ['approve', 'hide'] as const satisfies readonly ModerationAction[]) {
    app.post(`/media/:id/${action}`, async (c) => {
      const id = c.req.param('id');
      const row = MEDIA_ID_PATTERN.test(id)
        ? (db.prepare('SELECT status FROM media WHERE id = ?').get(id) as { status: MediaStatus } | undefined)
        : undefined;
      if (!row) return fail(c, 404, 'not_found', 'We could not find that upload.');

      const actor = c.get('user');
      const outcome = moderate(db, [id], action, now(), actor.id);
      if (outcome.changed === 0) {
        return fail(c, 409, 'invalid_transition', `That upload cannot be ${resultingStatus(action)} (it is ${row.status}).`, {
          status: row.status,
        });
      }
      logger.info({ mediaId: id, action, actor: actor.username }, 'moderated');
      return c.json<ModerationResult>({ id, status: resultingStatus(action) as MediaStatus });
    });
  }

  /** Pin an approved item so the venue display shows it next (cleared once shown or hidden). */
  app.post('/media/:id/pin', (c) => {
    const id = c.req.param('id');
    const row = MEDIA_ID_PATTERN.test(id)
      ? (db.prepare('SELECT status FROM media WHERE id = ?').get(id) as { status: MediaStatus } | undefined)
      : undefined;
    if (!row) return fail(c, 404, 'not_found', 'We could not find that upload.');
    if (row.status !== 'approved') {
      return fail(c, 409, 'invalid_transition', `Only approved items can be shown next (it is ${row.status}).`, {
        status: row.status,
      });
    }

    const t = now();
    const res = db.prepare("UPDATE media SET pinned_at = ? WHERE id = ? AND status = 'approved'").run(t, id);
    if (res.changes !== 1) {
      const current = db.prepare('SELECT status FROM media WHERE id = ?').get(id) as { status: MediaStatus };
      return fail(
        c,
        409,
        'invalid_transition',
        `Only approved items can be shown next (it is ${current.status}).`,
        { status: current.status },
      );
    }
    logger.info({ mediaId: id }, 'pinned');
    return c.json<PinResult>({ id, pinnedAt: t });
  });

  /** Permanently delete a media item and its stored files (couple / super admin only). */
  app.delete('/media/:id', requireSuper, async (c) => {
    const id = c.req.param('id') ?? '';
    const row = MEDIA_ID_PATTERN.test(id)
      ? (db
          .prepare('SELECT id, status, raw_key, web_key, thumb_key FROM media WHERE id = ?')
          .get(id) as
          | {
              id: string;
              status: MediaStatus;
              raw_key: string;
              web_key: string | null;
              thumb_key: string | null;
            }
          | undefined)
      : undefined;
    if (!row) return fail(c, 404, 'not_found', 'We could not find that upload.');
    if (row.status === 'uploading' || row.status === 'processing') {
      return fail(
        c,
        409,
        'invalid_transition',
        `That upload cannot be deleted while it is ${row.status}.`,
        { status: row.status },
      );
    }

    const keys = [...new Set([row.raw_key, row.web_key, row.thumb_key].filter((k): k is string => Boolean(k)))];
    try {
      for (const key of keys) await storage.remove(key);
    } catch (err) {
      logger.error({ err, mediaId: id }, 'failed to delete media files from storage');
      return fail(c, 503, 'storage_unavailable', 'Could not remove the file from storage. Please try again.');
    }

    db.prepare('DELETE FROM media WHERE id = ?').run(id);
    const actor = c.get('user');
    logger.info({ mediaId: id, actor: actor.username, removedKeys: keys.length }, 'media deleted permanently');
    return c.json<DeleteMediaResult>({ id, deleted: true });
  });

  /* ----------------------------- featured media ----------------------------- */

  app.post(
    '/featured/init',
    bodyLimit({ maxSize: 4 * 1024, onError: (c) => fail(c, 413, 'payload_too_large', 'That request was too large.') }),
    async (c) => {
      const body = await readJson(c);
      if (!body.ok) return fail(c, 400, 'invalid_json', 'The request body must be valid JSON.');
      const parsed = featuredInitSchema.safeParse(body.value);
      if (!parsed.success) return invalid(c, parsed.error);

      const input = parsed.data;
      const id = makeMediaId();
      const rawKey = rawObjectKey(id, input.contentType);
      const url = await storage.presignPut(
        rawKey,
        input.contentType,
        undefined,
        publicStoragePort ? publicEndpointFromRequest(c, publicStoragePort) : undefined,
      );

      db.prepare(
        `INSERT INTO media (id, seating_table_id, device_id, kind, status, is_featured, caption, content_type, raw_key, size_bytes, created_at)
         VALUES (@id, NULL, NULL, @kind, 'uploading', 1, @caption, @contentType, @rawKey, @size, @createdAt)`,
      ).run({
        id,
        kind: input.kind,
        caption: input.caption,
        contentType: input.contentType,
        rawKey,
        size: input.sizeBytes,
        createdAt: now(),
      });

      logger.info({ mediaId: id, kind: input.kind, sizeBytes: input.sizeBytes }, 'featured upload started');
      return c.json(
        {
          mediaId: id,
          upload: { url, method: 'PUT', headers: { 'Content-Type': input.contentType } },
        },
        201,
      );
    },
  );

  app.post('/featured/:id/complete', async (c) => {
    const id = c.req.param('id');
    const row = MEDIA_ID_PATTERN.test(id)
      ? (db
          .prepare('SELECT id, kind, status, content_type, raw_key FROM media WHERE id = ? AND is_featured = 1')
          .get(id) as CompletableMediaRow | undefined)
      : undefined;
    if (!row) return fail(c, 404, 'not_found', 'We could not find that upload.');

    return completeUploadedMedia(c, { db, storage, logger, row, skipModeration: true, now: now() });
  });

  /* ------------------------------ venue display ------------------------------ */

  // Which screens are polling and what each shows, so the helper can hide it or press Next.
  app.get('/display', async (c) => {
    const publicEndpoint = publicStoragePort ? publicEndpointFromRequest(c, publicStoragePort) : undefined;
    const screens = await Promise.all(
      displayState.active(now()).map(async (s) => {
        const row = s.current
          ? (db
              .prepare(
                `SELECT m.id, m.kind, m.status, m.is_featured, m.pinned_at, m.caption, t.label, m.size_bytes, m.duration_ms, m.created_at, m.approved_at, u.display_name AS moderated_by_name, m.moderated_at, m.raw_key, m.web_key, m.thumb_key
                   FROM media m
                   LEFT JOIN seating_tables t ON t.id = m.seating_table_id
                   LEFT JOIN users u ON u.id = m.moderated_by_user_id
                  WHERE m.id = ?`,
              )
              .get(s.current) as MediaRow | undefined)
          : undefined;
        return {
          screen: s.screen,
          secondsSinceSeen: s.secondsSinceSeen,
          current: row ? await toItem(row, publicEndpoint) : null,
        };
      }),
    );
    return c.json<AdminDisplayState>({ screens });
  });

  // Skip what a screen is showing. The screen notices on its next poll (within a few seconds).
  app.post('/display/:screen/next', (c) => {
    const screenNumber = parseScreenNumber(c.req.param('screen'));
    if (screenNumber === null) return fail(c, 404, 'not_found', 'We could not find that screen.');
    const screen = String(screenNumber);
    const skip = displayState.skip(screen, now());
    if (skip === null) return fail(c, 404, 'not_found', 'That screen is not connected right now.');
    logger.info({ screen }, 'display: next');
    return c.json({ screen, skip });
  });

  /* -------------------------------- metrics -------------------------------- */

  // Table leaderboard for admins and moderators (approved guest uploads ranked first, unique phones tie-breaker).
  app.get('/metrics/tables', (c) => {
    interface TableMetricRow {
      table_id: number;
      label: string;
      approved_count: number;
      approved_photos: number;
      approved_videos: number;
      pending_count: number;
      unique_devices: number;
    }

    const rows = db
      .prepare(
        `SELECT
           t.id AS table_id,
           t.label,
           COUNT(CASE WHEN m.status = 'approved' THEN 1 END) AS approved_count,
           COUNT(CASE WHEN m.status = 'approved' AND m.kind = 'photo' THEN 1 END) AS approved_photos,
           COUNT(CASE WHEN m.status = 'approved' AND m.kind = 'video' THEN 1 END) AS approved_videos,
           COUNT(CASE WHEN m.status = 'pending' THEN 1 END) AS pending_count,
           COUNT(DISTINCT CASE WHEN m.status = 'approved' THEN m.device_id END) AS unique_devices
         FROM seating_tables t
         LEFT JOIN media m ON m.seating_table_id = t.id AND m.is_featured = 0
         GROUP BY t.id, t.label
         ORDER BY approved_count DESC, unique_devices DESC, pending_count DESC, t.id ASC`,
      )
      .all() as TableMetricRow[];

    const tables: AdminTableMetric[] = rows.map((r) => ({
      tableId: r.table_id,
      label: r.label,
      approvedCount: r.approved_count,
      approvedPhotos: r.approved_photos,
      approvedVideos: r.approved_videos,
      pendingCount: r.pending_count,
      uniqueDevices: r.unique_devices,
    }));

    const globalDevicesRow = db
      .prepare(
        `SELECT COUNT(DISTINCT device_id) AS n
           FROM media
          WHERE is_featured = 0
            AND seating_table_id IS NOT NULL
            AND status = 'approved'`,
      )
      .get() as { n: number };

    let approvedCount = 0;
    let approvedPhotos = 0;
    let approvedVideos = 0;
    let pendingCount = 0;
    let activeTables = 0;
    for (const t of tables) {
      approvedCount += t.approvedCount;
      approvedPhotos += t.approvedPhotos;
      approvedVideos += t.approvedVideos;
      pendingCount += t.pendingCount;
      if (t.approvedCount > 0) activeTables += 1;
    }

    return c.json<AdminTableMetrics>({
      tables,
      totals: {
        approvedCount,
        approvedPhotos,
        approvedVideos,
        pendingCount,
        activeTables,
        uniqueDevices: globalDevicesRow.n,
      },
    });
  });

  /* -------------------------------- settings -------------------------------- */

  app.get('/settings', (c) => c.json(readSettings(db)));

  app.patch('/settings', requireSuper, async (c) => {
    const body = await readJson(c);
    if (!body.ok) return fail(c, 400, 'invalid_json', 'The request body must be valid JSON.');
    const parsed = settingsPatchSchema.safeParse(body.value);
    if (!parsed.success) return invalid(c, parsed.error);
    const updated = writeSettings(db, parsed.data, now());
    logger.info({ changes: parsed.data, actor: c.get('user').username }, 'settings changed');
    return c.json(updated);
  });

  /* -------------------------------- users -------------------------------- */

  app.get('/users', (c) => c.json<AdminUserList>({ users: listModerators(db) }));

  app.post('/users', async (c) => {
    const body = await readJson(c);
    if (!body.ok) return fail(c, 400, 'invalid_json', 'The request body must be valid JSON.');
    const parsed = userCreateSchema.safeParse(body.value);
    if (!parsed.success) return invalid(c, parsed.error);

    if (parsed.data.username === 'couple' || findUserByUsername(db, parsed.data.username)) {
      return fail(c, 409, 'duplicate_username', 'Another user already uses that username.');
    }

    const created = createModerator(db, parsed.data, now());
    logger.info({ userId: created.id, username: created.username }, 'moderator user created');
    return c.json(created, 201);
  });

  app.patch('/users/:id', async (c) => {
    const idParam = c.req.param('id');
    const id = /^\d+$/.test(idParam) ? Number(idParam) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) {
      return fail(c, 404, 'not_found', 'We could not find that user.');
    }

    const body = await readJson(c);
    if (!body.ok) return fail(c, 400, 'invalid_json', 'The request body must be valid JSON.');
    const parsed = userUpdateSchema.safeParse(body.value);
    if (!parsed.success) return invalid(c, parsed.error);

    const updated = updateModerator(db, id, parsed.data, now());
    if (!updated) return fail(c, 404, 'not_found', 'We could not find that user.');
    logger.info({ userId: updated.id, username: updated.username, disabled: updated.disabled }, 'moderator user updated');
    return c.json(updated);
  });

  /* -------------------------------- tables -------------------------------- */

  const qrCardsQuerySchema = z.object({
    tableId: z.string().regex(/^\d+$/).transform(Number).optional(),
    paper: z.enum(QR_CARD_PAPERS).optional(),
    layout: z.enum(QR_CARD_LAYOUTS).optional(),
    title: z.string().trim().max(80).optional(),
    subtitle: z.string().trim().max(140).optional(),
    wifiSsid: z.string().trim().max(64).optional(),
    wifiPassword: z.string().max(128).optional(),
    wifiSecurity: z.enum(WIFI_SECURITIES).optional(),
  });

  app.get('/tables', (c) => c.json<AdminTableList>({ tables: listTables(db) }));

  app.post('/tables', requireSuper, async (c) => {
    const body = await readJson(c);
    if (!body.ok) return fail(c, 400, 'invalid_json', 'The request body must be valid JSON.');
    const parsed = tableCreateSchema.safeParse(body.value);
    if (!parsed.success) return invalid(c, parsed.error);

    const existingCount = listTables(db).length;
    if (existingCount + parsed.data.count > LIMITS.maxTables) {
      const remaining = Math.max(0, LIMITS.maxTables - existingCount);
      return fail(
        c,
        400,
        'too_many_tables',
        `At most ${LIMITS.maxTables} tables are supported (${remaining} remaining).`,
      );
    }

    const created = createTables(db, parsed.data.count);
    logger.info({ added: created.length, total: existingCount + created.length }, 'tables created');
    return c.json<AdminTableCreateResult>({ created, tables: listTables(db) }, 201);
  });

  app.get('/tables/qr-cards', async (c) => {
    const rawQuery = {
      tableId: c.req.query('tableId') || undefined,
      paper: c.req.query('paper') || undefined,
      layout: c.req.query('layout') || undefined,
      title: c.req.query('title') || undefined,
      subtitle: c.req.query('subtitle') || undefined,
      wifiSsid: c.req.query('wifiSsid') || undefined,
      wifiPassword: c.req.query('wifiPassword') || undefined,
      wifiSecurity: c.req.query('wifiSecurity') || undefined,
    };
    const parsed = qrCardsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) return invalid(c, parsed.error);

    const q = parsed.data;
    const allTables = listTables(db);
    let selected = allTables;
    if (q.tableId !== undefined) {
      selected = allTables.filter((t) => t.id === q.tableId);
      if (selected.length === 0) return fail(c, 404, 'not_found', 'We could not find that table.');
    } else if (selected.length === 0) {
      return fail(c, 400, 'no_tables', 'Create at least one table before printing QR cards.');
    }

    const wifi: WifiConfig | undefined = q.wifiSsid
      ? {
          ssid: q.wifiSsid,
          password: q.wifiPassword,
          security: q.wifiSecurity ?? 'WPA',
        }
      : undefined;

    const html = await renderQrCardsHtml({
      tables: selected,
      baseUrl: originFromRequest(c),
      paper: q.paper ?? 'a4',
      layout: q.layout ?? (q.tableId !== undefined ? '1up' : '4up'),
      title: q.title,
      subtitle: q.subtitle,
      wifi,
      themeAccent: readSettings(db).themeAccent,
    });

    c.header('Content-Type', 'text/html; charset=utf-8');
    return c.body(html);
  });

  app.get('/tables/:id/qr.svg', async (c) => {
    const idParam = c.req.param('id');
    const id = /^\d+$/.test(idParam) ? Number(idParam) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) {
      return fail(c, 404, 'not_found', 'We could not find that table.');
    }

    const table = db.prepare('SELECT id, code, label FROM seating_tables WHERE id = ?').get(id) as
      | AdminTable
      | undefined;
    if (!table) return fail(c, 404, 'not_found', 'We could not find that table.');

    const svg = await renderQrSvg(buildTableUrl(originFromRequest(c), table.code));
    c.header('Content-Type', 'image/svg+xml; charset=utf-8');
    if (c.req.query('download') === '1') {
      const filename = `${sanitizeFolderName(table.label)}_${table.code}.svg`;
      c.header('Content-Disposition', `attachment; filename="${filename}"`);
    }
    return c.body(svg);
  });

  app.patch('/tables/:id', async (c) => {
    const idParam = c.req.param('id');
    const id = /^\d+$/.test(idParam) ? Number(idParam) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) {
      return fail(c, 404, 'not_found', 'We could not find that table.');
    }

    const body = await readJson(c);
    if (!body.ok) return fail(c, 400, 'invalid_json', 'The request body must be valid JSON.');
    const parsed = tableRenameSchema.safeParse(body.value);
    if (!parsed.success) return invalid(c, parsed.error);

    const existing = db.prepare('SELECT id, code, label FROM seating_tables WHERE id = ?').get(id) as AdminTable | undefined;
    if (!existing) return fail(c, 404, 'not_found', 'We could not find that table.');

    const duplicate = db
      .prepare('SELECT id FROM seating_tables WHERE LOWER(label) = LOWER(?) AND id != ?')
      .get(parsed.data.label, id) as { id: number } | undefined;
    if (duplicate) {
      return fail(c, 409, 'duplicate_table_label', 'Another table already uses that name.');
    }

    db.prepare('UPDATE seating_tables SET label = ? WHERE id = ?').run(parsed.data.label, id);
    logger.info({ tableId: id, code: existing.code, label: parsed.data.label }, 'table renamed');
    return c.json<AdminTable>({ id, code: existing.code, label: parsed.data.label });
  });

  return app;
}
