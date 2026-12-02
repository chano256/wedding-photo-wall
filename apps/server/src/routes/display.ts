import type { DisplayItem, DisplayPlaylist } from '@wedding/shared';
import { Hono, type Context } from 'hono';
import type { DB } from '../db';
import { DisplayState, SCREEN_NAME_PATTERN } from '../display-state';
import { MEDIA_ID_PATTERN } from '../ids';
import { publicEndpointFromRequest } from '../public-endpoint';
import { readSettings } from '../settings';
import type { Storage } from '../storage';

export interface DisplayDeps {
  db: DB;
  storage: Storage;
  state: DisplayState;
  now?: () => number;
  /** Development: build storage links from the browser's own host on this port. */
  publicStoragePort?: number;
}

/** More than a night's worth for ~200 guests; keeps the response and signing work bounded. */
const MAX_GUEST_ITEMS = 1000;
const MAX_FEATURED_ITEMS = 200;

interface Row {
  id: string;
  kind: 'photo' | 'video';
  caption: string | null;
  is_featured: number;
  pinned_at: number | null;
  device_id: string | null;
  table_label: string | null;
  raw_key: string;
  web_key: string | null;
  thumb_key: string | null;
}

/**
 * Reorder newest-first guest items round-robin by sender (`device_id`, falling back to
 * `table_label` or `id`) so consecutive slides rotate fairly across guests without losing
 * recency order within each guest's own uploads.
 */
export function interleaveGuestRows<
  T extends { id: string; device_id: string | null; table_label: string | null },
>(rows: readonly T[]): T[] {
  if (rows.length <= 2) return [...rows];

  const buckets = new Map<string, T[]>();
  for (const row of rows) {
    const key = row.device_id ?? row.table_label ?? row.id;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
    }
    bucket.push(row);
  }

  if (buckets.size <= 1) return [...rows];

  const lists = [...buckets.values()];
  const result: T[] = [];
  for (let round = 0; result.length < rows.length; round++) {
    for (const bucket of lists) {
      if (round < bucket.length) {
        result.push(bucket[round]!);
      }
    }
  }
  return result;
}

function queryPlaylistRows(db: DB, where: string, orderBy: string, limit: number): Row[] {
  return db
    .prepare(
      `SELECT m.id, m.kind, m.caption, m.is_featured, m.pinned_at, m.device_id,
              t.label AS table_label, m.raw_key, m.web_key, m.thumb_key
         FROM media m
         LEFT JOIN seating_tables t ON t.id = m.seating_table_id
        WHERE ${where}
        ORDER BY ${orderBy}
        LIMIT ?`,
    )
    .all(limit) as Row[];
}

/**
 * Public on purpose (the screen is a plain browser tab with no login) but it only ever lists
 * media an admin approved, and the links it hands out expire.
 */
export function displayRoutes({ db, storage, state, now = Date.now, publicStoragePort }: DisplayDeps) {
  const app = new Hono();

  app.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  const readScreen = (c: Context) => {
    const screenParam = c.req.query('screen') ?? '1';
    const currentParam = c.req.query('current');
    return {
      screen: SCREEN_NAME_PATTERN.test(screenParam) ? screenParam : '1',
      current: currentParam && MEDIA_ID_PATTERN.test(currentParam) ? currentParam : null,
    };
  };

  // Once a screen is showing an item, clear its pin so it jumps to the front only once.
  const clearPinIfShown = (current: string | null) => {
    if (current) {
      db.prepare('UPDATE media SET pinned_at = NULL WHERE id = ? AND pinned_at IS NOT NULL').run(current);
    }
  };

  // A screen tells the server the moment it switches photo, so the admin's "on screen now" panel
  // is never more than a moment behind (cheap: no playlist, no signing).
  app.get('/now', (c) => {
    const { screen, current } = readScreen(c);
    state.touch(screen, current, now());
    clearPinIfShown(current);
    return c.body(null, 204);
  });

  app.get('/playlist', async (c) => {
    const { screen, current } = readScreen(c);
    const skip = state.touch(screen, current, now());
    clearPinIfShown(current);

    const pinned = queryPlaylistRows(
      db,
      "m.status = 'approved' AND m.pinned_at IS NOT NULL",
      'm.pinned_at ASC, m.id ASC',
      MAX_FEATURED_ITEMS,
    );
    const guest = interleaveGuestRows(
      queryPlaylistRows(
        db,
        "m.status = 'approved' AND m.is_featured = 0 AND m.pinned_at IS NULL",
        'm.approved_at DESC, m.id DESC',
        MAX_GUEST_ITEMS,
      ),
    );
    // Featured media keeps a stable order (oldest first) so the loop is predictable.
    const featured = queryPlaylistRows(
      db,
      "m.status = 'approved' AND m.is_featured = 1 AND m.pinned_at IS NULL",
      'm.created_at ASC, m.id ASC',
      MAX_FEATURED_ITEMS,
    );
    const { n: totalGuestCount } = db
      .prepare("SELECT COUNT(*) AS n FROM media WHERE status = 'approved' AND is_featured = 0")
      .get() as { n: number };

    const publicEndpoint = publicStoragePort ? publicEndpointFromRequest(c, publicStoragePort) : undefined;
    const items: DisplayItem[] = await Promise.all(
      [...pinned, ...guest, ...featured].map(async (r) => ({
        id: r.id,
        kind: r.kind,
        url: await storage.presignGet(r.web_key ?? r.raw_key, undefined, publicEndpoint),
        posterUrl: r.thumb_key ? await storage.presignGet(r.thumb_key, undefined, publicEndpoint) : null,
        caption: r.caption,
        featured: r.is_featured === 1,
        tableLabel: r.is_featured === 1 ? null : r.table_label,
        pinned: r.pinned_at !== null,
      })),
    );

    const settings = readSettings(db);
    return c.json<DisplayPlaylist>({
      items,
      photoSeconds: settings.photoSeconds,
      featuredEveryN: settings.featuredEveryN,
      skip,
      totalGuestCount,
      themeAccent: settings.themeAccent,
    });
  });

  return app;
}
