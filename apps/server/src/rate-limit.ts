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
