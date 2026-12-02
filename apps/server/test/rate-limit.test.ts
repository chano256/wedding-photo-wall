import { describe, expect, it } from 'vitest';
import { KeyedSlidingWindowLimiter, SlidingWindowLimiter } from '../src/rate-limit';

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

describe('KeyedSlidingWindowLimiter', () => {
  it('isolates limits per key and expires old hits', () => {
    const limiter = new KeyedSlidingWindowLimiter(2, 1000);
    expect(limiter.tryAcquire('1.1.1.1', 0).ok).toBe(true);
    expect(limiter.tryAcquire('1.1.1.1', 100).ok).toBe(true);
    expect(limiter.tryAcquire('1.1.1.1', 200)).toEqual({ ok: false, retryAfterMs: 800 });

    // Other key is independent.
    expect(limiter.tryAcquire('2.2.2.2', 200).ok).toBe(true);

    // After window elapses, first key recovers.
    expect(limiter.tryAcquire('1.1.1.1', 1000).ok).toBe(true);
  });

  it('prunes idle keys and stays bounded at maxKeys', () => {
    const limiter = new KeyedSlidingWindowLimiter(1, 1000, 3);
    limiter.tryAcquire('k1', 0);
    limiter.tryAcquire('k2', 500);
    limiter.tryAcquire('k3', 600);
    expect(limiter.size).toBe(3);

    // At t=1000, k1 is idle for the full window and gets pruned before inserting k4.
    limiter.tryAcquire('k4', 1000);
    expect(limiter.size).toBe(3);

    // At t=1100, none are expired; oldest (k2 at t=500) is evicted when inserting k5.
    limiter.tryAcquire('k5', 1100);
    expect(limiter.size).toBe(3);
  });
});
