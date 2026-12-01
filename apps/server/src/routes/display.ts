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
  raw_key: string;
  web_key: string | null;
  thumb_key: string | null;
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

    const pinned = db
      .prepare(
        `SELECT id, kind, caption, is_featured, pinned_at, raw_key, web_key, thumb_key FROM media
          WHERE status = 'approved' AND pinned_at IS NOT NULL ORDER BY pinned_at ASC, id ASC LIMIT ?`,
      )
      .all(MAX_FEATURED_ITEMS) as Row[];
    const guest = db
      .prepare(
        `SELECT id, kind, caption, is_featured, pinned_at, raw_key, web_key, thumb_key FROM media
          WHERE status = 'approved' AND is_featured = 0 AND pinned_at IS NULL
          ORDER BY approved_at DESC, id DESC LIMIT ?`,
      )
      .all(MAX_GUEST_ITEMS) as Row[];
    // Featured media keeps a stable order (oldest first) so the loop is predictable.
    const featured = db
      .prepare(
        `SELECT id, kind, caption, is_featured, pinned_at, raw_key, web_key, thumb_key FROM media
          WHERE status = 'approved' AND is_featured = 1 AND pinned_at IS NULL ORDER BY created_at ASC, id ASC LIMIT ?`,
      )
      .all(MAX_FEATURED_ITEMS) as Row[];

    const publicEndpoint = publicStoragePort ? publicEndpointFromRequest(c, publicStoragePort) : undefined;
    const items: DisplayItem[] = await Promise.all(
      [...pinned, ...guest, ...featured].map(async (r) => ({
        id: r.id,
        kind: r.kind,
        url: await storage.presignGet(r.web_key ?? r.raw_key, undefined, publicEndpoint),
        posterUrl: r.thumb_key ? await storage.presignGet(r.thumb_key, undefined, publicEndpoint) : null,
        caption: r.caption,
        featured: r.is_featured === 1,
        pinned: r.pinned_at !== null,
      })),
    );

    const settings = readSettings(db);
    return c.json<DisplayPlaylist>({
      items,
      photoSeconds: settings.photoSeconds,
      featuredEveryN: settings.featuredEveryN,
      skip,
    });
  });

  return app;
}
