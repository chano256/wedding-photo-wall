<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { DEFAULT_THEME_ACCENT, type DisplayItem, type DisplayPlaylist } from '@wedding/shared';
import type { CollageSlide } from '../lib/display-collage';
import { DisplayPlayer } from '../lib/display-player';
import { createRequest } from '../lib/http';
import { displayThemeVars } from '../lib/theme';

// /display            first screen
// /display?screen=2   a second screen: it has its own name (so the admin can skip it) and starts
//                     a step further along, so neighbouring screens do not show the same photo.
const params = new URLSearchParams(window.location.search);
const screen = /^[A-Za-z0-9_-]{1,20}$/.test(params.get('screen') ?? '') ? params.get('screen')! : '1';
const offset = Math.max(0, (Number.parseInt(screen, 10) || 1) - 1);

const request = createRequest((...args) => fetch(...args));
const item = ref<DisplayItem | null>(null);
const collage = ref<CollageSlide | null>(null);
const collageSeq = ref(0);
const online = ref(true);
const themeAccent = ref(DEFAULT_THEME_ACCENT);
const themeStyle = computed(() => displayThemeVars(themeAccent.value));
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
    onCollage: (next) => {
      if (next) collageSeq.value += 1;
      collage.value = next;
    },
    report: (name, id) => {
      void fetch(`/api/display/now?screen=${encodeURIComponent(name)}${id ? `&current=${id}` : ''}`).catch(() => undefined);
    },
    onOnline: (value) => (online.value = value),
    onThemeAccent: (accent) => (themeAccent.value = accent),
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
  <main class="relative h-full w-full cursor-none overflow-hidden bg-stage text-white" :style="themeStyle">
    <Transition name="crossfade">
      <section
        v-if="collage"
        :key="`collage-${collageSeq}`"
        class="absolute inset-0 flex flex-col justify-between bg-gradient-to-br from-slate-950 via-stone-950 to-slate-900 p-8 sm:p-10"
      >
        <header
          class="flex items-baseline justify-between gap-4 border-b pb-4"
          style="border-color: color-mix(in srgb, var(--display-accent) 35%, transparent)"
        >
          <h2 class="font-serif text-3xl font-semibold tracking-tight text-amber-50 sm:text-4xl">
            Moments from Tonight
          </h2>
          <p class="inline-flex items-center gap-2 text-lg font-medium text-white/85 sm:text-xl">
            <span
              class="inline-block h-2.5 w-2.5 rounded-full"
              style="background-color: var(--display-accent)"
              aria-hidden="true"
            />
            {{ collage.totalMoments }} {{ collage.totalMoments === 1 ? 'memory' : 'memories' }} shared
          </p>
        </header>

        <div
          class="my-auto grid flex-1 items-center gap-6 py-6"
          :class="collage.cards.length <= 6 ? 'grid-cols-3' : 'grid-cols-4'"
        >
          <figure
            v-for="card in collage.cards"
            :key="card.item.id"
            class="polaroid-in mx-auto flex w-full max-w-[22rem] flex-col rounded-sm bg-white p-2.5 pb-6 text-stone-800 shadow-2xl"
            :style="{
              '--card-rotate': `${card.rotateDeg}deg`,
              '--card-offset-y': `${card.offsetY}px`,
              animationDelay: `${card.delayMs}ms`,
            }"
          >
            <div class="aspect-[4/3] w-full overflow-hidden bg-stone-200">
              <img :src="card.item.url" alt="" class="h-full w-full object-cover" />
            </div>
            <figcaption class="mt-2 truncate text-center text-sm font-medium text-stone-600">
              {{ card.item.tableLabel || card.item.caption || 'Wedding Wall' }}
            </figcaption>
          </figure>
        </div>
      </section>

      <div
        v-else-if="item && item.kind === 'photo'"
        :key="`photo-${item.id}`"
        class="absolute inset-0 overflow-hidden bg-stage"
      >
        <img
          :src="item.url"
          alt=""
          aria-hidden="true"
          class="absolute inset-0 h-full w-full scale-110 object-cover opacity-45 blur-2xl brightness-75"
        />
        <img
          :src="item.url"
          alt=""
          class="ken-burns relative z-10 h-full w-full object-contain drop-shadow-2xl"
          @error="player.itemFailed()"
        />
      </div>

      <div
        v-else-if="item && item.kind === 'video'"
        :key="`video-${item.id}`"
        class="absolute inset-0 flex items-center justify-center bg-stage"
      >
        <video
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
      </div>

      <div
        v-else
        key="empty"
        class="absolute inset-0 flex flex-col items-center justify-center px-8 text-center"
        style="background: radial-gradient(circle at 50% 42%, var(--display-accent-glow), #0b0d12 58%, #000000 100%)"
      >
        <div
          class="mb-6 flex h-16 w-16 items-center justify-center rounded-2xl border bg-white/5"
          style="border-color: color-mix(in srgb, var(--display-accent) 45%, transparent); color: var(--display-accent-soft)"
        >
          <svg viewBox="0 0 24 24" class="h-8 w-8" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M4 8a2 2 0 0 1 2-2h2.2l1.2-1.8a1.5 1.5 0 0 1 1.25-.7h2.7a1.5 1.5 0 0 1 1.25.7L15.8 6H18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z"
            />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
        </div>
        <p class="font-serif text-4xl tracking-tight text-amber-50/90 sm:text-5xl">Waiting for the first photo</p>
        <p class="mt-3 text-lg text-white/55 sm:text-xl">Scan the QR code at your table to share a moment</p>
      </div>
    </Transition>

    <div
      v-if="!collage && item && (item.tableLabel || item.caption)"
      class="pointer-events-none absolute inset-x-0 bottom-6 z-20 flex justify-center px-6"
    >
      <div
        class="inline-flex max-w-4xl flex-wrap items-center justify-center gap-3 rounded-2xl border border-white/15 bg-black/55 px-6 py-3 text-center shadow-xl backdrop-blur-md"
      >
        <span
          v-if="item.tableLabel"
          class="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-0.5 text-lg font-semibold tracking-wide text-amber-100"
        >
          <span
            class="inline-block h-2 w-2 rounded-full"
            style="background-color: var(--display-accent)"
            aria-hidden="true"
          />
          {{ item.tableLabel }}
        </span>
        <p v-if="item.caption" class="text-2xl font-medium text-white sm:text-3xl">
          {{ item.caption }}
        </p>
      </div>
    </div>

    <!-- Tiny and dim on purpose: the helper can see the connection dropped, guests barely notice. -->
    <span
      v-if="!online"
      class="absolute right-3 top-3 z-30 h-3 w-3 rounded-full bg-amber-400/80"
      title="Offline: still showing saved photos"
    />
  </main>
</template>

<style scoped>
.crossfade-enter-active,
.crossfade-leave-active {
  transition: opacity 0.85s ease-in-out;
}
.crossfade-enter-from,
.crossfade-leave-to {
  opacity: 0;
}

.ken-burns {
  animation: ken-burns 12s ease-out forwards;
}

.polaroid-in {
  transform: translateY(var(--card-offset-y, 0px)) rotate(var(--card-rotate, 0deg));
  animation: polaroid-pop 0.6s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes ken-burns {
  from {
    transform: scale(1);
  }
  to {
    transform: scale(1.045);
  }
}

@keyframes polaroid-pop {
  from {
    opacity: 0;
    transform: translateY(calc(var(--card-offset-y, 0px) + 18px))
      rotate(var(--card-rotate, 0deg))
      scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(var(--card-offset-y, 0px)) rotate(var(--card-rotate, 0deg)) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .crossfade-enter-active,
  .crossfade-leave-active {
    transition: opacity 0.2s ease;
  }
  .ken-burns,
  .polaroid-in {
    animation: none;
  }
}
</style>
