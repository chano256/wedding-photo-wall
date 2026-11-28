import { describe, expect, it } from 'vitest';
import { LIMITS, settingsPatchSchema, uploadInitSchema } from '../src/index';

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
    expect(uploadInitSchema.safeParse({ ...base, sizeBytes: LIMITS.maxPhotoBytes + 1 }).success).toBe(false);
    const v = { ...base, kind: 'video', contentType: 'video/mp4' } as const;
    expect(uploadInitSchema.safeParse({ ...v, sizeBytes: LIMITS.maxVideoBytes + 1 }).success).toBe(false);
  });

  it('rejects odd table codes', () => {
    expect(uploadInitSchema.safeParse({ ...base, tableCode: '../etc' }).success).toBe(false);
    expect(uploadInitSchema.safeParse({ ...base, tableCode: 'ab' }).success).toBe(false);
  });
});

describe('settingsPatchSchema', () => {
  it('accepts partial updates', () => {
    expect(settingsPatchSchema.safeParse({ uploads_paused: true }).success).toBe(true);
  });
  it('rejects unknown keys and out-of-range values', () => {
    expect(settingsPatchSchema.safeParse({ nope: 1 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ featured_every_n: 0 }).success).toBe(false);
  });
});
