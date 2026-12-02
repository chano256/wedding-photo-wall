import type { DisplayItem, DisplayPlaylist } from '@wedding/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCollageSlide,
  COLLAGE_DURATION_MS,
  COLLAGE_MIN_PHOTOS,
  pickCollagePhotos,
  type CollageSlide,
} from '../src/lib/display-collage';
import { DisplayPlayer, POLL_MS } from '../src/lib/display-player';
import { initialSchedulerState, pickNext } from '../src/lib/display-scheduler';

const item = (id: string, featured = false, kind: 'photo' | 'video' = 'photo', pinned = false): DisplayItem => ({
  id,
  kind,
  url: `https://s/${id}`,
  caption: null,
  featured,
  pinned,
});

/** Run the scheduler `count` times and return the ids it picked. */
function run(items: DisplayItem[], count: number, everyN = 4, from = initialSchedulerState()) {
  const ids: string[] = [];
  let state = from;
  for (let i = 0; i < count; i++) {
    const next = pickNext(items, state, everyN);
    if (!next) break;
    ids.push(next.item.id);
    state = next.state;
  }
  return ids;
}

describe('pickNext', () => {
  it('has nothing to show for an empty playlist', () => {
    expect(pickNext([], initialSchedulerState(), 4)).toBeNull();
  });

  it('plays only featured items while there is no guest media, cycling', () => {
    expect(run([item('f1', true), item('f2', true)], 5)).toEqual(['f1', 'f2', 'f1', 'f2', 'f1']);
  });

  it('plays only guest items when there is no featured media', () => {
    expect(run([item('g1'), item('g2')], 5)).toEqual(['g1', 'g2', 'g1', 'g2', 'g1']);
  });

  it('mixes in one featured item after every N guest items', () => {
    const items = [item('g1'), item('g2'), item('g3'), item('g4'), item('g5'), item('f1', true), item('f2', true)];
    expect(run(items, 8, 2)).toEqual(['g1', 'g2', 'f1', 'g3', 'g4', 'f2', 'g5', 'g1']);
  });

  it('shows a newly approved guest item before cycling back to older ones', () => {
    const old = [item('g1'), item('g2'), item('g3')];
    const first = run(old, 3);
    expect(first).toEqual(['g1', 'g2', 'g3']);
    let state = initialSchedulerState();
    for (let i = 0; i < 3; i++) state = pickNext(old, state, 4)!.state;
    const withNew = [item('g9'), ...old]; // newest first
    expect(run(withNew, 2, 4, state)).toEqual(['g9', 'g1']);
  });

  it('falls back to the start when the last item disappeared (hidden)', () => {
    let state = initialSchedulerState();
    const items = [item('g1'), item('g2')];
    state = pickNext(items, state, 4)!.state;
    state = pickNext(items, state, 4)!.state; // last = g2
    expect(pickNext([item('g1')], state, 4)!.item.id).toBe('g1');
  });

  it('treats a nonsense N as the default of 4', () => {
    const items = [...'12345'.split('').map((n) => item(`g${n}`)), item('f1', true)];
    expect(run(items, 6, 0)).toEqual(['g1', 'g2', 'g3', 'g4', 'f1', 'g5']);
  });

  it('does not change the state it was given', () => {
    const state = initialSchedulerState();
    pickNext([item('g1')], state, 4);
    expect(state.seen.size).toBe(0);
  });

  it('plays a pinned item next once without breaking rotation, even if already seen', () => {
    const base = [item('g1'), item('g2'), item('f1', true)];
    let state = pickNext(base, initialSchedulerState(), 4)!.state; // played g1
    // Now g1 (already seen) and f1 are pinned in the playlist.
    const withPins = [item('g1', false, 'photo', true), item('g2'), item('f1', true, 'photo', true)];
    const first = pickNext(withPins, state, 4)!;
    expect(first.item.id).toBe('g1');
    const second = pickNext(withPins, first.state, 4)!;
    expect(second.item.id).toBe('f1');
    // Once pinned items have each played once, normal rotation resumes with g2.
    const third = pickNext(withPins, second.state, 4)!;
    expect(third.item.id).toBe('g2');
    // Server clears pin, then admin pins g1 again later: it plays next again.
    const cleared = pickNext(base, third.state, 4)!;
    const repinned = pickNext([item('g1', false, 'photo', true), item('g2'), item('f1', true)], cleared.state, 4)!;
    expect(repinned.item.id).toBe('g1');
  });
});

describe('DisplayPlayer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(initial: Partial<DisplayPlaylist> = {}, offset = 0) {
    let playlist: DisplayPlaylist = { items: [], photoSeconds: 8, featuredEveryN: 4, skip: 0, ...initial };
    let failing = false;
    const shown: (string | null)[] = [];
    const online: boolean[] = [];
    const preloaded: string[][] = [];
    const reported: string[] = [];
    const asked: { screen: string; current: string | null }[] = [];
    const player = new DisplayPlayer(
      '1',
      {
        fetchPlaylist: async (screen, current) => {
          asked.push({ screen, current });
          if (failing) throw new Error('offline');
          return playlist;
        },
        onShow: (i) => shown.push(i?.id ?? null),
        onOnline: (o) => online.push(o),
        report: (screen, id) => reported.push(`${screen}:${id}`),
        preload: (items) => preloaded.push(items.map((i) => i.id)),
      },
      offset,
    );
    return {
      player,
      shown,
      online,
      preloaded,
      reported,
      asked,
      set: (p: Partial<DisplayPlaylist>) => (playlist = { ...playlist, ...p }),
      fail: (f: boolean) => (failing = f),
    };
  }

  it('shows nothing while the playlist is empty, then starts as soon as something is approved', async () => {
    const t = setup();
    await t.player.poll();
    expect(t.shown).toEqual([null]);
    t.set({ items: [item('g1')] });
    await t.player.poll();
    expect(t.shown.at(-1)).toBe('g1');
    t.player.stop();
  });

  it('plays each photo for photoSeconds, then moves on', async () => {
    const t = setup({ items: [item('g1'), item('g2')], photoSeconds: 5 });
    await t.player.poll();
    expect(t.shown).toEqual(['g1']);
    await vi.advanceTimersByTimeAsync(4999);
    expect(t.shown).toEqual(['g1']);
    await vi.advanceTimersByTimeAsync(2);
    expect(t.shown).toEqual(['g1', 'g2']);
    t.player.stop();
  });

  it('tells the server what it is showing, so the admin can see it', async () => {
    const t = setup({ items: [item('g1')] });
    await t.player.poll();
    await t.player.poll();
    expect(t.asked).toEqual([
      { screen: '1', current: null },
      { screen: '1', current: 'g1' },
    ]);
    t.player.stop();
  });

  it('skips right away when an admin presses Next', async () => {
    const t = setup({ items: [item('g1'), item('g2')], skip: 0 });
    await t.player.poll();
    await t.player.poll(); // same skip: no change
    expect(t.shown).toEqual(['g1']);
    t.set({ skip: 1 });
    await t.player.poll();
    expect(t.shown).toEqual(['g1', 'g2']);
    t.player.stop();
  });

  it('does not treat a skip counter that was already set when it started as a Next press', async () => {
    const t = setup({ items: [item('g1'), item('g2')], skip: 7 });
    await t.player.poll();
    expect(t.shown).toEqual(['g1']);
    t.player.stop();
  });

  it('leaves a photo the moment it is hidden', async () => {
    const t = setup({ items: [item('g1'), item('g2')] });
    await t.player.poll();
    t.set({ items: [item('g2')] });
    await t.player.poll();
    expect(t.shown).toEqual(['g1', 'g2']);
    t.player.stop();
  });

  it('keeps looping when polling fails, and shows offline only after repeated failures', async () => {
    const t = setup({ items: [item('g1'), item('g2')], photoSeconds: 5 });
    await t.player.poll();
    t.fail(true);
    await t.player.poll();
    await t.player.poll();
    expect(t.online).toEqual([]);
    await t.player.poll();
    expect(t.online).toEqual([false]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.shown).toEqual(['g1', 'g2']); // still looping on what it had
    t.fail(false);
    await t.player.poll();
    expect(t.online).toEqual([false, true]);
    t.player.stop();
  });

  it('polls on its own every few seconds until stopped', async () => {
    const t = setup({ items: [item('g1')] });
    t.player.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(t.asked.length).toBe(4);
    t.player.stop();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(t.asked.length).toBe(4);
  });

  it('waits for a video to end, and skips a broken file after a second', async () => {
    const t = setup({ items: [item('v1', false, 'video'), item('g1')], photoSeconds: 5 });
    await t.player.poll();
    await vi.advanceTimersByTimeAsync(6000);
    expect(t.shown).toEqual(['v1']); // a video is not cut off at photoSeconds
    t.player.itemEnded();
    expect(t.shown).toEqual(['v1', 'g1']);
    t.player.itemFailed();
    await vi.advanceTimersByTimeAsync(1001);
    expect(t.shown).toEqual(['v1', 'g1', 'v1']);
    t.player.stop();
  });

  it('gives up on a video that never ends', async () => {
    const t = setup({ items: [item('v1', false, 'video'), item('g1')] });
    await t.player.poll();
    await vi.advanceTimersByTimeAsync(15_001);
    expect(t.shown).toEqual(['v1', 'g1']);
    t.player.stop();
  });

  it('reports each photo to the server the moment it appears', async () => {
    const t = setup({ items: [item('g1'), item('g2')], photoSeconds: 5 });
    await t.player.poll();
    await vi.advanceTimersByTimeAsync(5001);
    expect(t.reported).toEqual(['1:g1', '1:g2']);
    t.player.stop();
  });

  it('preloads the next items', async () => {
    const t = setup({ items: [item('g1'), item('g2'), item('g3')] });
    await t.player.poll();
    expect(t.preloaded.at(-1)).toEqual(['g2', 'g3']);
    t.player.stop();
  });

  it('starts further along on later screens so screens differ', async () => {
    const a = setup({ items: [item('g1'), item('g2'), item('g3')] }, 0);
    const b = setup({ items: [item('g1'), item('g2'), item('g3')] }, 1);
    await a.player.poll();
    await b.player.poll();
    expect([a.shown[0], b.shown[0]]).toEqual(['g1', 'g2']);
    a.player.stop();
    b.player.stop();
  });

  it('plays a newly pinned item next after the current item finishes, then resumes normal rotation', async () => {
    const t = setup({ items: [item('g1'), item('g2'), item('g3')], photoSeconds: 5 });
    await t.player.poll();
    expect(t.shown).toEqual(['g1']);

    // Admin pins g3; next poll picks it up without cutting g1 short, and preloads g3.
    t.set({ items: [item('g3', false, 'photo', true), item('g1'), item('g2')] });
    await t.player.poll();
    expect(t.shown).toEqual(['g1']);
    expect(t.preloaded.at(-1)).toEqual(['g3', 'g2']);

    await vi.advanceTimersByTimeAsync(5001);
    expect(t.shown).toEqual(['g1', 'g3']);

    // Server cleared pin after g3 started showing; next item continues to g2.
    t.set({ items: [item('g1'), item('g2'), item('g3')] });
    await t.player.poll();
    await vi.advanceTimersByTimeAsync(5001);
    expect(t.shown).toEqual(['g1', 'g3', 'g2']);
    t.player.stop();
  });

  it('prunes removed items from scheduler seen state so memory stays bounded', () => {
    let state = initialSchedulerState();
    const batch1 = Array.from({ length: 10 }, (_, i) => item(`a${i}`));
    for (let i = 0; i < 10; i++) state = pickNext(batch1, state, 4)!.state;
    expect(state.seen.size).toBe(10);

    // Replace playlist with 3 new items: old 10 IDs are pruned from seen.
    const batch2 = [item('b1'), item('b2'), item('b3')];
    state = pickNext(batch2, state, 4)!.state;
    expect(state.seen.size).toBe(1);
    expect([...state.seen]).toEqual(['b1']);
  });

  it('survives a 5-minute network outage while looping and catches up on reconnect', async () => {
    const t = setup({ items: [item('g1'), item('g2'), item('f1', true)], photoSeconds: 8, featuredEveryN: 2 });
    t.player.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.shown).toEqual(['g1']);

    // Drop the network for 5 minutes (60 consecutive 5s polls fail).
    t.fail(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(t.online).toEqual([false]);
    // Keeps advancing through cached playlist items during the entire 5-minute outage.
    expect(t.shown.length).toBeGreaterThan(20);
    expect(t.shown.every((id) => id !== null)).toBe(true);

    // Network returns with g1 hidden and g9 newly approved.
    t.fail(false);
    t.set({ items: [item('g9'), item('g2'), item('f1', true)] });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(t.online).toEqual([false, true]);
    // Once the current item finishes (or immediately if g1 was on screen), g9 is shown next.
    await vi.advanceTimersByTimeAsync(8000);
    expect(t.shown.slice(-5)).toContain('g9');
    t.player.stop();
  });

  it('runs 4 hours unattended with mixed photos, videos, pins, and hides without stalling', async () => {
    const t = setup({
      items: [item('g1'), item('v1', false, 'video'), item('g2'), item('f1', true)],
      photoSeconds: 8,
      featuredEveryN: 3,
    });
    t.player.start();
    await vi.advanceTimersByTimeAsync(0);

    // Simulate 4 hours in 10-minute increments, driving video completion and periodic playlist updates.
    const fourHoursMs = 4 * 60 * 60 * 1000;
    const stepMs = 8000;
    for (let elapsed = 0; elapsed < fourHoursMs; elapsed += stepMs) {
      if (t.shown.at(-1) === 'v1') t.player.itemEnded();
      if (elapsed === 60 * 60_000) {
        t.set({ items: [item('g3', false, 'photo', true), item('g1'), item('v1', false, 'video'), item('f1', true)] });
      }
      if (elapsed === 2 * 60 * 60_000) {
        t.set({ items: [item('g1'), item('v1', false, 'video'), item('g2'), item('f1', true)] });
      }
      await vi.advanceTimersByTimeAsync(stepMs);
    }

    expect(t.shown.length).toBeGreaterThan(1500);
    expect(t.online).toEqual([]); // stayed healthy throughout
    expect(t.shown).toContain('g3');
    t.player.stop();
  });
});

describe('Polaroid stack collage', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('requires at least COLLAGE_MIN_PHOTOS photos and prefers guest photos first', () => {
    const tooFew = Array.from({ length: COLLAGE_MIN_PHOTOS - 1 }, (_, i) => item(`p${i}`));
    expect(pickCollagePhotos(tooFew)).toEqual([]);

    const mixed = [
      item('f1', true),
      item('v1', false, 'video'),
      ...Array.from({ length: 7 }, (_, i) => item(`g${i}`)),
      item('f2', true),
    ];
    const picked = pickCollagePhotos(mixed, 8, 0);
    expect(picked).toHaveLength(8);
    expect(picked.some((p) => p.id === 'v1')).toBe(false);
    expect(picked.slice(0, 7).map((p) => p.id)).toEqual(['g0', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6']);
    expect(picked[7]?.id).toBe('f1');

    const slide = buildCollageSlide(mixed, 42, 0)!;
    expect(slide.totalMoments).toBe(42);
    expect(slide.cards).toHaveLength(8);
  });

  it('triggers every collageEveryN slides and cancels immediately on admin Next', async () => {
    const photos = Array.from({ length: 6 }, (_, i) => item(`g${i}`));
    let playlist: DisplayPlaylist = {
      items: photos,
      photoSeconds: 5,
      featuredEveryN: 4,
      skip: 0,
      totalGuestCount: 18,
    };
    const collages: Array<CollageSlide | null> = [];
    const shown: string[] = [];

    const player = new DisplayPlayer(
      '1',
      {
        fetchPlaylist: async () => playlist,
        onShow: (next) => {
          if (next) shown.push(next.id);
        },
        onCollage: (next) => collages.push(next),
        onOnline: () => undefined,
        preload: () => undefined,
      },
      0,
      3,
    );

    await player.poll(); // slide 1 (g0)
    await vi.advanceTimersByTimeAsync(5000); // slide 2 (g1)
    await vi.advanceTimersByTimeAsync(5000); // slide 3 (g2) -> slidesSinceCollage === 3
    expect(shown).toEqual(['g0', 'g1', 'g2']);
    expect(collages).toEqual([]);

    await vi.advanceTimersByTimeAsync(5000); // triggers collage!
    expect(collages.at(-1)?.cards).toHaveLength(6);
    expect(collages.at(-1)?.totalMoments).toBe(18);

    // Ends cleanly after COLLAGE_DURATION_MS if not interrupted
    await vi.advanceTimersByTimeAsync(COLLAGE_DURATION_MS);
    expect(collages.at(-1)).toBeNull();
    expect(shown.at(-1)).toBe('g3');

    // Trigger another collage after 3 more slides (g3, g4, g5)
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(collages.at(-1)).not.toBeNull();

    // Admin clicks Next -> immediately clears collage and advances
    playlist = { ...playlist, skip: 1 };
    await player.poll();
    expect(collages.at(-1)).toBeNull();
    player.stop();
  });
});
