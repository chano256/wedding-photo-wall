import { LIMITS, type DisplayItem, type DisplayPlaylist } from '@wedding/shared';
import {
  buildCollageSlide,
  COLLAGE_DURATION_MS,
  COLLAGE_EVERY_N,
  type CollageSlide,
} from './display-collage';
import { initialSchedulerState, pickNext, type SchedulerState } from './display-scheduler';

export const POLL_MS = 5000;
/** After this many failed polls in a row the screen shows a small "offline" mark (it keeps playing). */
const OFFLINE_AFTER_FAILURES = 3;
/** A broken file is skipped after this long, so a bad link can never freeze the screen. */
const FAILED_ITEM_MS = 1000;
/** Safety net if a video never reports that it ended. */
const VIDEO_MAX_MS = (LIMITS.maxVideoSeconds + 5) * 1000;
/** How many upcoming items are fetched into the browser cache ahead of time. */
const PRELOAD_AHEAD = 2;

export interface DisplayPlayerDeps {
  fetchPlaylist(screen: string, current: string | null): Promise<DisplayPlaylist>;
  /** Show this item (null: nothing to show yet). */
  onShow(item: DisplayItem | null): void;
  /** Optional hook to render a periodic photo stack collage. */
  onCollage?(collage: CollageSlide | null): void;
  onOnline(online: boolean): void;
  /** Optional hook to receive the couple's wedding theme accent color. */
  onThemeAccent?(accent: string): void;
  /** Tell the server what is on screen right now (best effort; failures are ignored). */
  report?(screen: string, current: string | null): void;
  /** Start downloading files that will play soon. */
  preload(items: DisplayItem[]): void;
}

/**
 * Drives one venue screen: polls the playlist, picks what to show, times photos, and reacts to
 * admin actions (Next, Hide) that arrive through the playlist. DOM-free so it can be unit tested.
 */
export class DisplayPlayer {
  private playlist: DisplayPlaylist | null = null;
  private state: SchedulerState = initialSchedulerState();
  private current: DisplayItem | null = null;
  private activeCollage: CollageSlide | null = null;
  private slidesSinceCollage = 0;
  private collageRound = 0;
  private lastSkip: number | null = null;
  private failures = 0;
  private online = true;
  private started = false;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private itemTimer: ReturnType<typeof setTimeout> | undefined;
  private first = true;

  /** `offset` starts this screen that many items further along, so several screens differ. */
  constructor(
    private readonly screen: string,
    private readonly deps: DisplayPlayerDeps,
    private readonly offset = 0,
    private readonly collageEveryN = COLLAGE_EVERY_N,
  ) {}

  start() {
    if (this.started) return;
    this.started = true;
    void this.poll();
  }

  stop() {
    this.started = false;
    clearTimeout(this.pollTimer);
    clearTimeout(this.itemTimer);
  }

  /** The view calls this when a video finished playing. */
  itemEnded() {
    this.advance();
  }

  /** The view calls this when the current file could not be loaded or played. */
  itemFailed() {
    clearTimeout(this.itemTimer);
    this.itemTimer = setTimeout(() => this.advance(), FAILED_ITEM_MS);
  }

  /** One poll. Exposed for tests; start() keeps calling it. */
  async poll() {
    try {
      const playlist = await this.deps.fetchPlaylist(this.screen, this.current?.id ?? null);
      this.playlist = playlist;
      this.failures = 0;
      this.setOnline(true);
      if (playlist.themeAccent) this.deps.onThemeAccent?.(playlist.themeAccent);

      const skipped = this.lastSkip !== null && playlist.skip !== this.lastSkip;
      this.lastSkip = playlist.skip;

      if (this.activeCollage) {
        const playlistIds = new Set(playlist.items.map((i) => i.id));
        const collageBroken = this.activeCollage.cards.some((c) => !playlistIds.has(c.item.id));
        const hasNewPin = playlist.items.some((i) => i.pinned && !this.state.playedPins.has(i.id));
        if (skipped || collageBroken || hasNewPin) {
          this.advance();
        } else {
          this.preloadUpcoming();
        }
      } else {
        const stillThere = this.current !== null && playlist.items.some((i) => i.id === this.current!.id);

        if (skipped || this.current === null || !stillThere) {
          // Next was pressed, nothing is showing yet, or the photo on screen was hidden: move on now.
          this.advance();
        } else {
          this.preloadUpcoming();
        }
      }
    } catch {
      this.failures += 1;
      if (this.failures >= OFFLINE_AFTER_FAILURES) this.setOnline(false);
      // Keep playing what we have.
    } finally {
      if (this.started) this.pollTimer = setTimeout(() => void this.poll(), POLL_MS);
    }
  }

  private advance() {
    clearTimeout(this.itemTimer);
    const playlist = this.playlist;
    const hasPendingPin =
      playlist?.items.some((i) => i.pinned && !this.state.playedPins.has(i.id)) ?? false;

    if (
      playlist &&
      this.deps.onCollage &&
      !this.activeCollage &&
      this.collageEveryN > 0 &&
      this.slidesSinceCollage >= this.collageEveryN &&
      !hasPendingPin
    ) {
      const totalMoments =
        playlist.totalGuestCount ?? playlist.items.filter((i) => !i.featured).length;
      const collage = buildCollageSlide(playlist.items, totalMoments, this.collageRound);
      if (collage) {
        this.activeCollage = collage;
        this.slidesSinceCollage = 0;
        this.collageRound += 1;
        this.deps.onCollage(collage);
        this.preloadUpcoming();
        this.itemTimer = setTimeout(() => this.advance(), COLLAGE_DURATION_MS);
        return;
      }
    }

    if (this.activeCollage) {
      this.activeCollage = null;
      this.deps.onCollage?.(null);
    }

    let picked = playlist ? pickNext(playlist.items, this.state, playlist.featuredEveryN) : null;
    if (picked && this.first) {
      for (let i = 0; i < this.offset; i++) {
        const more = pickNext(playlist!.items, picked.state, playlist!.featuredEveryN);
        if (more) picked = more;
      }
    }
    if (!picked || !playlist) {
      this.current = null;
      this.deps.onShow(null);
      return;
    }
    this.first = false;
    this.state = picked.state;
    this.current = picked.item;
    if (!picked.item.pinned) {
      this.slidesSinceCollage += 1;
    }
    this.deps.onShow(picked.item);
    this.deps.report?.(this.screen, picked.item.id);
    this.preloadUpcoming();

    const limit = picked.item.kind === 'video' ? VIDEO_MAX_MS : playlist.photoSeconds * 1000;
    this.itemTimer = setTimeout(() => this.advance(), limit);
  }

  private preloadUpcoming() {
    const playlist = this.playlist;
    if (!playlist) return;
    const upcoming: DisplayItem[] = [];
    let state = this.state;
    for (let i = 0; i < PRELOAD_AHEAD; i++) {
      const next = pickNext(playlist.items, state, playlist.featuredEveryN);
      if (!next) break;
      upcoming.push(next.item);
      state = next.state;
    }
    this.deps.preload(upcoming);
  }

  private setOnline(online: boolean) {
    if (online === this.online) return;
    this.online = online;
    this.deps.onOnline(online);
  }
}
