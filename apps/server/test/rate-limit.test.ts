import { describe, expect, it } from 'vitest';
import { SlidingWindowLimiter } from '../src/rate-limit';

describe('SlidingWindowLimiter', () => {
  it('allows up to max hits per window, then reports when to retry', () => {
    const limiter = new SlidingWindowLimiter(2, 1000);
    expect(limiter.tryAcquire(0)).toEqual({ ok: true });
    expect(limiter.tryAcquire(100)).toEqual({ ok: true });
    expect(limiter.tryAcquire(200)).toEqual({ ok: false, retryAfterMs: 800 });
  });

  it('frees slots as old hits leave the window', () => {
    const limiter = new SlidingWindowLimiter(2, 1000);
    limiter.tryAcquire(0);
    limiter.tryAcquire(100);
    expect(limiter.tryAcquire(1000).ok).toBe(true); // the hit at t=0 just expired
    expect(limiter.tryAcquire(1050).ok).toBe(false);
    expect(limiter.tryAcquire(1100).ok).toBe(true);
  });

  it('does not count rejected attempts against the caller', () => {
    const limiter = new SlidingWindowLimiter(1, 1000);
    limiter.tryAcquire(0);
    for (let t = 1; t < 900; t += 100) limiter.tryAcquire(t);
    expect(limiter.tryAcquire(1000).ok).toBe(true);
  });
});
