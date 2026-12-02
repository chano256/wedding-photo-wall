import {
  DEFAULT_SETTINGS,
  DEFAULT_THEME_ACCENT,
  normalizeHexColor,
  type AppSettings,
  type SettingsPatch,
} from '@wedding/shared';
import type { DB } from './db';

export type Settings = AppSettings;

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
    featuredEveryN: toInt(raw.featured_every_n, 4),
    photoSeconds: toInt(raw.photo_seconds, 8),
    themeAccent: normalizeHexColor(raw.theme_accent, DEFAULT_THEME_ACCENT),
  };
}

/** Apply a validated partial update. Values are stored as strings; unknown keys cannot get in (the schema is strict). */
export function writeSettings(db: DB, patch: SettingsPatch, now: number = Date.now()): Settings {
  const rows: [string, string][] = [];
  if (patch.uploadsPaused !== undefined) rows.push(['uploads_paused', String(patch.uploadsPaused)]);
  if (patch.featuredEveryN !== undefined) rows.push(['featured_every_n', String(patch.featuredEveryN)]);
  if (patch.photoSeconds !== undefined) rows.push(['photo_seconds', String(patch.photoSeconds)]);
  if (patch.themeAccent !== undefined) rows.push(['theme_accent', normalizeHexColor(patch.themeAccent)]);

  const upsert = db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  );
  db.transaction(() => {
    for (const [key, value] of rows) upsert.run(key, value, now);
  })();
  return readSettings(db);
}
