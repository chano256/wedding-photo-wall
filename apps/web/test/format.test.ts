import { describe, expect, it } from 'vitest';
import { timeAgo } from '../src/lib/format';

describe('timeAgo', () => {
  const now = 1_800_000_000_000;
  it.each([
    [0, 'just now'],
    [30_000, 'just now'],
    [60_000, '1 min ago'],
    [5 * 60_000, '5 min ago'],
    [59 * 60_000, '59 min ago'],
    [2 * 3_600_000, '2 h ago'],
    [23 * 3_600_000, '23 h ago'],
    [30 * 3_600_000, '1 d ago'],
  ])('%i ms ago is "%s"', (ago, text) => {
    expect(timeAgo(now - ago, now)).toBe(text);
  });
  it('never goes negative when clocks disagree slightly', () => {
    expect(timeAgo(now + 5000, now)).toBe('just now');
  });
});
