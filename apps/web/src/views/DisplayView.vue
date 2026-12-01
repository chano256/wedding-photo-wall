<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { DisplayItem, DisplayPlaylist } from '@wedding/shared';
import { DisplayPlayer } from '../lib/display-player';
import { createRequest } from '../lib/http';

// /display            first screen
// /display?screen=2   a second screen: it has its own name (so the admin can skip it) and starts
//                     a step further along, so neighbouring screens do not show the same photo.
const params = new URLSearchParams(window.location.search);
const screen = /^[A-Za-z0-9_-]{1,20}$/.test(params.get('screen') ?? '') ? params.get('screen')! : '1';
const offset = Math.max(0, (Number.parseInt(screen, 10) || 1) - 1);

const request = createRequest((...args) => fetch(...args));
const item = ref<DisplayItem | null>(null);
const online = ref(true);
const video = ref<HTMLVideoElement | null>(null);

const MAX_PRELOADED_URLS = 200;
const preloadedUrls = new Set<string>();
function markPreloaded(url: string): boolean {
  if (preloadedUrls.has(url)) return false;
  if (preloadedUrls.size >= MAX_PRELOADED_URLS) preloadedUrls.clear();
  preloadedUrls.add(url);
  return true;
}

const player = new DisplayPlayer(
  screen,
  {
    fetchPlaylist: (name, current) =>
      request<DisplayPlaylist>(
        `/api/display/playlist?screen=${encodeURIComponent(name)}${current ? `&current=${current}` : ''}`,
      ),
    onShow: (next) => (item.value = next),
    report: (name, id) => {
      void fetch(`/api/display/now?screen=${encodeURIComponent(name)}${id ? `&current=${id}` : ''}`).catch(() => undefined);
    },
    onOnline: (value) => (online.value = value),
    preload: (items) => {
      for (const i of items) {
        if (i.posterUrl && markPreloaded(i.posterUrl)) new Image().src = i.posterUrl;
        if (!markPreloaded(i.url)) continue;
        if (i.kind === 'photo') new Image().src = i.url; // fills the browser cache
        else void fetch(i.url).catch(() => undefined);
      }
    },
  },
  offset,
);

// Keep the laptop awake when the browser allows it (needs https; the OS sleep setting still
// matters on the day, see the runbook).
let wakeLock: { release(): Promise<void> } | null = null;
async function keepAwake() {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } };
    wakeLock = (await nav.wakeLock?.request('screen')) ?? null;
  } catch {
    /* not allowed or not supported: ignore */
  }
}
const onVisible = () => {
  if (document.visibilityState === 'visible') void keepAwake();
};

onMounted(() => {
  player.start();
  void keepAwake();
  document.addEventListener('visibilitychange', onVisible);
});
onBeforeUnmount(() => {
  player.stop();
  document.removeEventListener('visibilitychange', onVisible);
  void wakeLock?.release();
});

/** Some browsers refuse autoplay even when muted; if so, skip the video rather than freeze. */
function startVideo(event: Event) {
  const el = (event.currentTarget as HTMLVideoElement | null) ?? video.value;
  if (!el) return;
  el.muted = true;
  void el.play().catch((err: unknown) => {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    player.itemFailed();
  });
}
</script>

<template>
  <main class="relative h-full w-full cursor-none overflow-hidden bg-stage text-white">
    <Transition name="fade" mode="out-in">
      <img
        v-if="item && item.kind === 'photo'"
        :key="item.id"
        :src="item.url"
        alt=""
        class="h-full w-full object-contain"
        @error="player.itemFailed()"
      />
      <video
        v-else-if="item && item.kind === 'video'"
        :key="item.id"
        ref="video"
        :src="item.url"
        :poster="item.posterUrl ?? undefined"
        class="h-full w-full object-contain"
        autoplay
        muted
        playsinline
        preload="auto"
        @loadeddata="startVideo"
        @ended="player.itemEnded()"
        @error="player.itemFailed()"
      />
      <div v-else key="empty" class="flex h-full items-center justify-center">
        <p class="text-3xl text-white/70">Waiting for the first photo</p>
      </div>
    </Transition>

    <p
      v-if="item?.caption"
      class="absolute inset-x-0 bottom-0 bg-black/50 px-8 py-4 text-center text-3xl"
    >
      {{ item.caption }}
    </p>

    <!-- Tiny and dim on purpose: the helper can see the connection dropped, guests barely notice. -->
    <span
      v-if="!online"
      class="absolute right-3 top-3 h-3 w-3 rounded-full bg-amber-400/80"
      title="Offline: still showing saved photos"
    />
  </main>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.4s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
