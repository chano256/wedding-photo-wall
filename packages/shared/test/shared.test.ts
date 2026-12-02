import { describe, expect, it } from 'vitest';
import {
  bulkModerationSchema,
  contrastInkForHex,
  DEFAULT_THEME_ACCENT,
  featuredInitSchema,
  LIMITS,
  normalizeHexColor,
  settingsPatchSchema,
  THEME_PRESETS,
  uploadInitSchema,
} from '../src/index';

describe('uploadInitSchema', () => {
  const base = { tableCode: 'tbl-0007', kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500_000 } as const;

  it('accepts a normal photo', () => {
    expect(uploadInitSchema.safeParse(base).success).toBe(true);
  });

  it('accepts a normal video', () => {
    const r = uploadInitSchema.safeParse({ ...base, kind: 'video', contentType: 'video/mp4', sizeBytes: 8_000_000 });
    expect(r.success).toBe(true);
  });

  it('rejects HEIC photos (client must convert to JPEG)', () => {
    expect(uploadInitSchema.safeParse({ ...base, contentType: 'image/heic' }).success).toBe(false);
  });

  it('rejects a content type that does not match the kind', () => {
    expect(uploadInitSchema.safeParse({ ...base, contentType: 'video/mp4' }).success).toBe(false);
  });

  it('enforces size caps per kind', () => {
    expect(LIMITS.maxVideoBytes).toBe(50 * 1024 * 1024);
    expect(LIMITS.maxVideoSeconds).toBe(10);
    expect(uploadInitSchema.safeParse({ ...base, sizeBytes: LIMITS.maxPhotoBytes + 1 }).success).toBe(false);
    const v = { ...base, kind: 'video', contentType: 'video/mp4' } as const;
    expect(uploadInitSchema.safeParse({ ...v, sizeBytes: 40 * 1024 * 1024 }).success).toBe(true);
    expect(uploadInitSchema.safeParse({ ...v, sizeBytes: LIMITS.maxVideoBytes + 1 }).success).toBe(false);
  });

  it('rejects odd table codes', () => {
    expect(uploadInitSchema.safeParse({ ...base, tableCode: '../etc' }).success).toBe(false);
    expect(uploadInitSchema.safeParse({ ...base, tableCode: 'ab' }).success).toBe(false);
  });
});

describe('settingsPatchSchema', () => {
  it('accepts partial updates including normalized hex themeAccent', () => {
    expect(settingsPatchSchema.safeParse({ uploadsPaused: true }).success).toBe(true);
    expect(settingsPatchSchema.parse({ themeAccent: ' #7A263A ' })).toEqual({ themeAccent: '#7a263a' });
  });
  it('rejects unknown keys, invalid colors, and out-of-range values', () => {
    expect(settingsPatchSchema.safeParse({ nope: 1 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ featuredEveryN: 0 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ themeAccent: 'red' }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ themeAccent: '#fff' }).success).toBe(false);
  });
});

describe('theme helpers', () => {
  it('normalizes valid hex colors and falls back to the brand default', () => {
    expect(THEME_PRESETS[0]?.accent).toBe(DEFAULT_THEME_ACCENT);
    expect(normalizeHexColor(' #243B6B ')).toBe('#243b6b');
    expect(normalizeHexColor('not-a-color')).toBe(DEFAULT_THEME_ACCENT);
    expect(normalizeHexColor(null)).toBe(DEFAULT_THEME_ACCENT);
  });

  it('picks high-contrast button ink for dark and light accents', () => {
    expect(contrastInkForHex('#243b6b')).toBe('#ffffff');
    expect(contrastInkForHex('#7a263a')).toBe('#ffffff');
    expect(contrastInkForHex('#f6e27f')).toBe('#1c1917');
    expect(contrastInkForHex('#f8d7da')).toBe('#1c1917');
  });
});

describe('bulkModerationSchema', () => {
  const id = '01M8MEP8T94NTG4GYJHTX78JCZ';
  it('accepts valid ids and actions', () => {
    expect(bulkModerationSchema.safeParse({ ids: [id], action: 'approve' }).success).toBe(true);
    expect(bulkModerationSchema.safeParse({ ids: [id], action: 'hide' }).success).toBe(true);
    expect(bulkModerationSchema.safeParse({ ids: [id], action: 'reject' }).success).toBe(false);
  });
  it('rejects empty lists, bad ids, unknown actions and oversized batches', () => {
    expect(bulkModerationSchema.safeParse({ ids: [], action: 'approve' }).success).toBe(false);
    expect(bulkModerationSchema.safeParse({ ids: ['nope'], action: 'approve' }).success).toBe(false);
    expect(bulkModerationSchema.safeParse({ ids: [id], action: 'delete' }).success).toBe(false);
    expect(bulkModerationSchema.safeParse({ ids: Array(201).fill(id), action: 'hide' }).success).toBe(false);
  });
});

describe('featuredInitSchema', () => {
  const base = { kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500_000 } as const;

  it('accepts photos and videos without a table code and normalizes optional captions', () => {
    expect(featuredInitSchema.parse(base)).toEqual({ ...base, caption: null });
    expect(featuredInitSchema.parse({ ...base, caption: '  First dance  ' })).toEqual({
      ...base,
      caption: 'First dance',
    });
    expect(featuredInitSchema.parse({ ...base, caption: '   ' })).toEqual({ ...base, caption: null });
    expect(
      featuredInitSchema.safeParse({ kind: 'video', contentType: 'video/mp4', sizeBytes: 2_000_000, caption: null })
        .success,
    ).toBe(true);
  });

  it('enforces content types, size caps and caption length', () => {
    expect(featuredInitSchema.safeParse({ ...base, contentType: 'image/heic' }).success).toBe(false);
    expect(featuredInitSchema.safeParse({ ...base, sizeBytes: LIMITS.maxPhotoBytes + 1 }).success).toBe(false);
    expect(
      featuredInitSchema.safeParse({ kind: 'video', contentType: 'video/mp4', sizeBytes: 40 * 1024 * 1024 }).success,
    ).toBe(true);
    expect(
      featuredInitSchema.safeParse({
        kind: 'video',
        contentType: 'video/mp4',
        sizeBytes: LIMITS.maxVideoBytes + 1,
      }).success,
    ).toBe(false);
    expect(
      featuredInitSchema.safeParse({ ...base, caption: 'x'.repeat(LIMITS.maxCaptionLength + 1) }).success,
    ).toBe(false);
  });
});
