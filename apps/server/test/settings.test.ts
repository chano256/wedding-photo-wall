import { DEFAULT_SETTINGS } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import { readSettings, writeSettings } from '../src/settings';
import { freshDb } from './helpers';

describe('readSettings', () => {
  it('returns the seeded defaults as typed values', () => {
    expect(readSettings(freshDb())).toEqual({
      uploadsPaused: false,
      featuredEveryN: Number(DEFAULT_SETTINGS.featured_every_n),
      photoSeconds: Number(DEFAULT_SETTINGS.photo_seconds),
      themeAccent: DEFAULT_SETTINGS.theme_accent,
    });
  });

  it('reflects changes', () => {
    const db = freshDb();
    db.prepare("UPDATE settings SET value = 'true' WHERE key = 'uploads_paused'").run();
    db.prepare("UPDATE settings SET value = '6' WHERE key = 'featured_every_n'").run();
    db.prepare("UPDATE settings SET value = '#7A263A' WHERE key = 'theme_accent'").run();
    expect(readSettings(db)).toMatchObject({ uploadsPaused: true, featuredEveryN: 6, themeAccent: '#7a263a' });
  });

  it('falls back to defaults for missing or malformed rows', () => {
    const db = freshDb();
    db.prepare("DELETE FROM settings WHERE key = 'uploads_paused'").run();
    db.prepare("UPDATE settings SET value = 'banana' WHERE key = 'photo_seconds'").run();
    db.prepare("UPDATE settings SET value = 'not-a-hex' WHERE key = 'theme_accent'").run();
    expect(readSettings(db)).toMatchObject({
      uploadsPaused: false,
      photoSeconds: 8,
      themeAccent: DEFAULT_SETTINGS.theme_accent,
    });
  });
});

describe('writeSettings', () => {
  it('updates only the given settings and returns the new state', () => {
    const db = freshDb();
    const result = writeSettings(db, { uploadsPaused: true, featuredEveryN: 7, themeAccent: '#243b6b' });
    expect(result).toMatchObject({
      uploadsPaused: true,
      featuredEveryN: 7,
      photoSeconds: 8,
      themeAccent: '#243b6b',
    });
    expect(readSettings(db)).toEqual(result);
  });

  it('can switch values back and ignores an empty patch', () => {
    const db = freshDb();
    writeSettings(db, { uploadsPaused: true });
    expect(writeSettings(db, {}).uploadsPaused).toBe(true);
    expect(writeSettings(db, { uploadsPaused: false }).uploadsPaused).toBe(false);
  });

  it('recreates a missing row instead of failing', () => {
    const db = freshDb();
    db.prepare("DELETE FROM settings WHERE key = 'photo_seconds'").run();
    expect(writeSettings(db, { photoSeconds: 12 }).photoSeconds).toBe(12);
  });

  it('records when a setting changed', () => {
    const db = freshDb();
    writeSettings(db, { photoSeconds: 9 }, 1234);
    expect(db.prepare("SELECT updated_at FROM settings WHERE key = 'photo_seconds'").get()).toEqual({ updated_at: 1234 });
  });
});

describe('auto-approve is gone', () => {
  it('has no setting row left behind by the migrations', () => {
    const db = freshDb();
    expect(db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'auto_approve_photos'").get()).toEqual({ n: 0 });
  });
});
