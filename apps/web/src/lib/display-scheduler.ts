import type { DisplayItem } from '@wedding/shared';

/** What the screen has already played; replaced (never mutated) on every pick. */
export interface SchedulerState {
  seen: ReadonlySet<string>;
  /** Pinned items already played during the current pin, so a pin plays once before cycling resumes. */
  playedPins: ReadonlySet<string>;
  lastGuestId: string | null;
  lastFeaturedId: string | null;
  /** Guest items played since the last featured one. */
  guestSinceFeatured: number;
}

export const initialSchedulerState = (): SchedulerState => ({
  seen: new Set(),
  playedPins: new Set(),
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
 *  - Pinned items jump to the front once (without disturbing normal rotation counters).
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
  const currentIds = new Set(items.map((i) => i.id));
  const seen = new Set([...state.seen].filter((id) => currentIds.has(id)));
  const currentlyPinned = new Set(items.filter((i) => i.pinned).map((i) => i.id));
  const playedPins = new Set([...state.playedPins].filter((id) => currentlyPinned.has(id)));

  const pinnedItem = items.find((i) => i.pinned && !playedPins.has(i.id));
  if (pinnedItem) {
    seen.add(pinnedItem.id);
    playedPins.add(pinnedItem.id);
    return { item: pinnedItem, state: { ...state, seen, playedPins } };
  }

  if (featured.length > 0 && (guest.length === 0 || state.guestSinceFeatured >= n)) {
    const item = cycleAfter(featured, state.lastFeaturedId);
    seen.add(item.id);
    return { item, state: { ...state, seen, playedPins, lastFeaturedId: item.id, guestSinceFeatured: 0 } };
  }

  const item = guest.find((i) => !seen.has(i.id)) ?? cycleAfter(guest, state.lastGuestId);
  seen.add(item.id);
  return { item, state: { ...state, seen, playedPins, lastGuestId: item.id, guestSinceFeatured: state.guestSinceFeatured + 1 } };
}
