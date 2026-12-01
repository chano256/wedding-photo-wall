/**
 * What the venue screens are doing right now, kept in memory (no database, no WebSockets).
 * Each screen reports itself every time it polls the playlist; the admin page reads this to show
 * "on screen now" and to press Next. A restart forgets it, and screens simply report again.
 */

export const SCREEN_NAME_PATTERN = /^[A-Za-z0-9_-]{1,20}$/;

/** A screen that has not polled for this long is considered gone. */
export const SCREEN_ACTIVE_MS = 30_000;
const MAX_SCREENS = 50;

interface ScreenState {
  current: string | null;
  seenAt: number;
  skip: number;
}

export interface ActiveScreen {
  screen: string;
  current: string | null;
  secondsSinceSeen: number;
}

export class DisplayState {
  private readonly screens = new Map<string, ScreenState>();

  /** Record a poll. Returns the screen's skip counter. */
  touch(screen: string, current: string | null, now: number): number {
    let state = this.screens.get(screen);
    if (!state) {
      this.evictIfFull(now);
      state = { current: null, seenAt: now, skip: 0 };
      this.screens.set(screen, state);
    }
    state.current = current;
    state.seenAt = now;
    return state.skip;
  }

  /** Ask a screen to move on. Returns the new counter, or null if the screen is not active. */
  skip(screen: string, now: number): number | null {
    const state = this.screens.get(screen);
    if (!state || now - state.seenAt > SCREEN_ACTIVE_MS) return null;
    state.skip += 1;
    return state.skip;
  }

  active(now: number): ActiveScreen[] {
    return [...this.screens.entries()]
      .filter(([, s]) => now - s.seenAt <= SCREEN_ACTIVE_MS)
      .map(([screen, s]) => ({ screen, current: s.current, secondsSinceSeen: Math.max(0, Math.round((now - s.seenAt) / 1000)) }))
      .sort((a, b) => a.screen.localeCompare(b.screen, undefined, { numeric: true }));
  }

  private evictIfFull(now: number) {
    if (this.screens.size < MAX_SCREENS) return;
    for (const [name, s] of this.screens) if (now - s.seenAt > SCREEN_ACTIVE_MS) this.screens.delete(name);
    if (this.screens.size < MAX_SCREENS) return;
    const oldest = [...this.screens.entries()].sort((a, b) => a[1].seenAt - b[1].seenAt)[0];
    if (oldest) this.screens.delete(oldest[0]);
  }
}
