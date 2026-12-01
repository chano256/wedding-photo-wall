import type { DisplayItem } from '@wedding/shared';

/** What the screen has already played; replaced (never mutated) on every pick. */
export interface SchedulerState {
  seen: ReadonlySet<string>;
  lastGuestId: string | null;
  lastFeaturedId: string | null;
  /** Guest items played since the last featured one. */
  guestSinceFeatured: number;
}

export const initialSchedulerState = (): SchedulerState => ({
  seen: new Set(),
  lastGuestId: null,
  lastFeaturedId: null,
  guestSinceFeatured: 0,
});

/** The item after `lastId` in `list`, wrapping around; the first item if `lastId` is gone. */
function cycleAfter(list: DisplayItem[], lastId: string | null): DisplayItem {
  const at = lastId === null ? -1 : list.findIndex((i) => i.id === lastId);
  return list[(at + 1) % list.length]!;
}

/**
 * Decide what plays next. Pure: same inputs, same answer.
 *  - A guest photo nobody has seen yet always beats an older one (newest first), so what guests
 *    just uploaded shows up soon after approval.
 *  - Once everything was seen, guest media cycles in playlist order.
 *  - One featured item is mixed in after every `everyN` guest items (cycling through them), and
 *    featured items play on their own while there is no guest media, so the screen is never empty.
 * Returns null when there is nothing to show.
 */
export function pickNext(
  items: DisplayItem[],
  state: SchedulerState,
  everyN: number,
): { item: DisplayItem; state: SchedulerState } | null {
  const guest = items.filter((i) => !i.featured);
  const featured = items.filter((i) => i.featured);
  if (guest.length === 0 && featured.length === 0) return null;

  const n = Number.isFinite(everyN) && everyN >= 1 ? Math.floor(everyN) : 4;
  const seen = new Set(state.seen);

  if (featured.length > 0 && (guest.length === 0 || state.guestSinceFeatured >= n)) {
    const item = cycleAfter(featured, state.lastFeaturedId);
    seen.add(item.id);
    return { item, state: { ...state, seen, lastFeaturedId: item.id, guestSinceFeatured: 0 } };
  }

  const item = guest.find((i) => !seen.has(i.id)) ?? cycleAfter(guest, state.lastGuestId);
  seen.add(item.id);
  return { item, state: { ...state, seen, lastGuestId: item.id, guestSinceFeatured: state.guestSinceFeatured + 1 } };
}
