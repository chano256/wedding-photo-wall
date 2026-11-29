import { DEFAULT_SETTINGS } from '@wedding/shared';
import type { DB } from './db';

export interface Settings {
  uploadsPaused: boolean;
  autoApprovePhotos: boolean;
  featuredEveryN: number;
  photoSeconds: number;
}

const toInt = (value: string | undefined, fallback: number) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};

/** Typed view of the settings table; missing or malformed rows fall back to the defaults. */
export function readSettings(db: DB): Settings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const raw: Record<string, string> = { ...DEFAULT_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
  return {
    uploadsPaused: raw.uploads_paused === 'true',
    autoApprovePhotos: raw.auto_approve_photos === 'true',
    featuredEveryN: toInt(raw.featured_every_n, 4),
    photoSeconds: toInt(raw.photo_seconds, 8),
  };
}
