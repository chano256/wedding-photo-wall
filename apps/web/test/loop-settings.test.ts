import { DEFAULT_THEME_ACCENT, LIMITS } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import { validateLoopSettings } from '../src/lib/loop-settings';

const current = { uploadsPaused: false, featuredEveryN: 4, photoSeconds: 8, themeAccent: DEFAULT_THEME_ACCENT };

describe('validateLoopSettings', () => {
  it('returns only changed fields when valid', () => {
    expect(validateLoopSettings({ photoSeconds: 8, featuredEveryN: 4 }, current)).toEqual({ ok: true, patch: {} });
    expect(validateLoopSettings({ photoSeconds: 12, featuredEveryN: 4 }, current)).toEqual({
      ok: true,
      patch: { photoSeconds: 12 },
    });
    expect(validateLoopSettings({ photoSeconds: 12, featuredEveryN: 6 }, current)).toEqual({
      ok: true,
      patch: { photoSeconds: 12, featuredEveryN: 6 },
    });
  });

  it('rejects non-integers and out-of-range values with field attribution', () => {
    expect(validateLoopSettings({ photoSeconds: LIMITS.photoSecondsMin - 1, featuredEveryN: 4 }, current)).toMatchObject({
      ok: false,
      field: 'photoSeconds',
    });
    expect(validateLoopSettings({ photoSeconds: LIMITS.photoSecondsMax + 1, featuredEveryN: 4 }, current)).toMatchObject({
      ok: false,
      field: 'photoSeconds',
    });
    expect(validateLoopSettings({ photoSeconds: 5.5, featuredEveryN: 4 }, current)).toMatchObject({
      ok: false,
      field: 'photoSeconds',
    });
    expect(validateLoopSettings({ photoSeconds: 8, featuredEveryN: LIMITS.featuredEveryNMin - 1 }, current)).toMatchObject({
      ok: false,
      field: 'featuredEveryN',
    });
    expect(validateLoopSettings({ photoSeconds: 8, featuredEveryN: LIMITS.featuredEveryNMax + 1 }, current)).toMatchObject({
      ok: false,
      field: 'featuredEveryN',
    });
  });
});
