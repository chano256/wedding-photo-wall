export type Acquire = { ok: true } | { ok: false; retryAfterMs: number };

/**
 * In-memory sliding window limiter. One server process serves the whole event, so memory is
 * enough; it is a safety net against runaway clients, not the main fairness mechanism.
 */
export class SlidingWindowLimiter {
  private hits: number[] = [];

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  tryAcquire(now: number): Acquire {
    const cutoff = now - this.windowMs;
    let drop = 0;
    while (drop < this.hits.length && this.hits[drop]! <= cutoff) drop++;
    if (drop > 0) this.hits = this.hits.slice(drop);

    if (this.hits.length >= this.max) {
      return { ok: false, retryAfterMs: this.hits[0]! + this.windowMs - now };
    }
    this.hits.push(now);
    return { ok: true };
  }
}

/**
 * Bounded per-key sliding window limiter (for example, client IP ceiling behind a trusted proxy).
 * Idle keys are pruned when capacity is reached so memory remains bounded.
 */
export class KeyedSlidingWindowLimiter {
  private readonly entries = new Map<string, { limiter: SlidingWindowLimiter; lastSeen: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys = 2000,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  tryAcquire(key: string, now: number): Acquire {
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.maxKeys) {
        this.prune(now);
      }
      entry = { limiter: new SlidingWindowLimiter(this.max, this.windowMs), lastSeen: now };
      this.entries.set(key, entry);
    } else {
      entry.lastSeen = now;
    }
    return entry.limiter.tryAcquire(now);
  }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.lastSeen >= this.windowMs) {
        this.entries.delete(key);
      }
    }
    if (this.entries.size < this.maxKeys) return;

    // Still at cap: evict the least recently seen entry.
    let oldestKey: string | undefined;
    let oldestSeen = Infinity;
    for (const [key, entry] of this.entries) {
      if (entry.lastSeen < oldestSeen) {
        oldestSeen = entry.lastSeen;
        oldestKey = key;
      }
    }
    if (oldestKey !== undefined) {
      this.entries.delete(oldestKey);
    }
  }
}

/**
 * Counts failures (for example wrong passcodes). After `maxFailures` within `windowMs` it locks
 * for `lockMs`, then starts counting again from zero. Attempts made while locked are refused
 * without being counted, so a flood cannot extend the lock. A success clears the slate.
 */
export class FailureLimiter {
  private failures: number[] = [];
  private lockedUntil = 0;

  constructor(
    private readonly maxFailures: number,
    private readonly windowMs: number,
    private readonly lockMs: number,
  ) {}

  /** Milliseconds until attempts are allowed again, or 0 when not locked. */
  lockedForMs(now: number): number {
    return Math.max(0, this.lockedUntil - now);
  }

  recordFailure(now: number): void {
    this.failures = this.failures.filter((t) => t > now - this.windowMs);
    this.failures.push(now);
    if (this.failures.length >= this.maxFailures) {
      this.lockedUntil = now + this.lockMs;
      this.failures = [];
    }
  }

  reset(): void {
    this.failures = [];
    this.lockedUntil = 0;
  }
}
