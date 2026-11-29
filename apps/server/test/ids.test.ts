import { describe, expect, it } from 'vitest';
import { DEVICE_ID_PATTERN, MEDIA_ID_PATTERN, newDeviceId, newMediaId } from '../src/ids';

describe('newMediaId', () => {
  it('is 26 safe characters', () => {
    for (let i = 0; i < 200; i++) expect(newMediaId()).toMatch(MEDIA_ID_PATTERN);
  });

  it('sorts by creation time', () => {
    const earlier = newMediaId(1_700_000_000_000);
    const later = newMediaId(1_700_000_000_001);
    const muchLater = newMediaId(1_800_000_000_000);
    expect([muchLater, later, earlier].sort()).toEqual([earlier, later, muchLater]);
  });

  it('does not collide in a realistic batch', () => {
    expect(new Set(Array.from({ length: 5000 }, () => newMediaId())).size).toBe(5000);
  });
});

describe('newDeviceId', () => {
  it('matches the accepted cookie format and is unique', () => {
    const ids = Array.from({ length: 200 }, () => newDeviceId());
    expect(ids.every((id) => DEVICE_ID_PATTERN.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(200);
  });
});
