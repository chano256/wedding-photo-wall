import { describe, expect, it } from 'vitest';
import { formatDuration, timeAgo } from '../src/lib/format';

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

describe('formatDuration', () => {
  it('formats durations in whole seconds with a 1s floor', () => {
    expect(formatDuration(400)).toBe('1s');
    expect(formatDuration(1000)).toBe('1s');
    expect(formatDuration(6490)).toBe('6s');
    expect(formatDuration(9800)).toBe('10s');
  });
});
