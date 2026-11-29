import { DEFAULT_SETTINGS } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import { readSettings } from '../src/settings';
import { freshDb } from './helpers';

describe('readSettings', () => {
  it('returns the seeded defaults as typed values', () => {
    expect(readSettings(freshDb())).toEqual({
      uploadsPaused: false,
      autoApprovePhotos: false,
      featuredEveryN: Number(DEFAULT_SETTINGS.featured_every_n),
      photoSeconds: Number(DEFAULT_SETTINGS.photo_seconds),
    });
  });

  it('reflects changes', () => {
    const db = freshDb();
    db.prepare("UPDATE settings SET value = 'true' WHERE key IN ('uploads_paused', 'auto_approve_photos')").run();
    db.prepare("UPDATE settings SET value = '6' WHERE key = 'featured_every_n'").run();
    expect(readSettings(db)).toMatchObject({ uploadsPaused: true, autoApprovePhotos: true, featuredEveryN: 6 });
  });

  it('falls back to defaults for missing or malformed rows', () => {
    const db = freshDb();
    db.prepare("DELETE FROM settings WHERE key = 'uploads_paused'").run();
    db.prepare("UPDATE settings SET value = 'banana' WHERE key = 'photo_seconds'").run();
    expect(readSettings(db)).toMatchObject({ uploadsPaused: false, photoSeconds: 8 });
  });
});
