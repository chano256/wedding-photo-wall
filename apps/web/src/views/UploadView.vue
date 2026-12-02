<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { DEFAULT_THEME_ACCENT, LIMITS } from '@wedding/shared';
import { useUploader } from '../composables/useUploader';
import { api } from '../lib/api';
import { ApiError } from '../lib/errors';
import { weddingThemeVars } from '../lib/theme';
import { isInAppBrowser, MAX_QUEUED_ITEMS, readCachedTableInfo, writeCachedTableInfo } from '../lib/upload-store';
import type { UploadItem } from '../lib/uploader';

const props = defineProps<{ code: string }>();

type Load =
  | { state: 'loading' }
  | { state: 'ready'; label: string; paused: boolean }
  | { state: 'unknown' }
  | { state: 'offline' };

const load = ref<Load>({ state: 'loading' });
const themeAccent = ref(DEFAULT_THEME_ACCENT);
const themeStyle = computed(() => weddingThemeVars(themeAccent.value));
const { items, busy, online, waitingCount, canQueueMore, previouslySentCount, add, retry, remove } = useUploader(
  props.code,
);
const picker = ref<HTMLInputElement | null>(null);
const inAppBrowser = typeof navigator !== 'undefined' && isInAppBrowser(navigator.userAgent);

async function refresh() {
  try {
    const info = await api.tableInfo(props.code);
    themeAccent.value = info.themeAccent;
    writeCachedTableInfo(props.code, { label: info.label, themeAccent: info.themeAccent });
    load.value = { state: 'ready', label: info.label, paused: info.uploadsPaused };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      load.value = { state: 'unknown' };
    } else if (load.value.state === 'loading') {
      const cached = readCachedTableInfo(props.code);
      if (cached) {
        themeAccent.value = cached.themeAccent;
        load.value = { state: 'ready', label: cached.label, paused: false };
      } else {
        load.value = { state: 'offline' };
      }
    }
  }
}

// While uploads are paused, keep checking so guests can carry on as soon as they reopen.
let timer: ReturnType<typeof setInterval> | undefined;
const onVisible = () => {
  if (document.visibilityState === 'visible') void refresh();
};
const onOnline = () => {
  void refresh();
};
onMounted(() => {
  void refresh();
  timer = setInterval(() => {
    if (load.value.state === 'ready' && load.value.paused) void refresh();
  }, 10_000);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', onOnline);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('online', onOnline);
});

const canUpload = computed(() => load.value.state === 'ready' && !load.value.paused && canQueueMore.value);

function openPicker() {
  if (!canUpload.value) return;
  picker.value?.click();
}

function onPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ''; // lets the same file be chosen again
  if (file && canQueueMore.value) add([file]);
}

const uploaded = computed(() => items.value.filter((i) => i.status === 'done').length);
const failed = computed(() => items.value.filter((i) => i.status === 'failed').length);
const summary = computed(() => {
  const total = items.value.length;
  if (total === 0) return '';
  const parts = [`${uploaded.value} of ${total} uploaded`];
  if (waitingCount.value > 0) parts.push(`${waitingCount.value} waiting for signal`);
  if (failed.value > 0) parts.push(`${failed.value} could not be uploaded`);
  return parts.join(', ');
});
const allDone = computed(() => !busy.value && waitingCount.value === 0 && uploaded.value > 0 && failed.value === 0);

const ctaLabel = computed(() => {
  if (busy.value) return 'Uploading…';
  if (!canQueueMore.value) return `Queue full (${MAX_QUEUED_ITEMS} saved) — waiting for signal…`;
  if (!online.value) return 'Save photo for when signal returns';
  return items.value.length > 0 ? 'Add another' : 'Add a photo or video';
});

const percent = (item: UploadItem) => Math.round(item.progress * 100);

function statusText(item: UploadItem): string {
  switch (item.status) {
    case 'queued':
      return 'Waiting…';
    case 'preparing':
      return 'Getting ready…';
    case 'waiting_online':
      return 'Saved — waiting for signal…';
    case 'uploading':
      return `Uploading… ${percent(item)}%`;
    case 'finishing':
      return 'Almost done…';
    case 'done':
      return 'Uploaded';
    case 'failed':
      return 'Could not upload';
  }
}
</script>

<template>
  <div class="relative min-h-full overflow-x-hidden bg-paper text-ink" :style="themeStyle">
    <div
      class="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-surface-soft/90 via-paper/60 to-transparent"
      aria-hidden="true"
    />

    <main class="relative mx-auto flex min-h-full max-w-md flex-col gap-6 px-5 pb-12 pt-9">
      <header class="flex flex-col items-start gap-3">
        <span
          v-if="load.state === 'ready'"
          class="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1 text-xs font-semibold tracking-wide text-accent shadow-xs"
        >
          <span class="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
          {{ load.label }}
        </span>

        <div class="space-y-2">
          <h1 class="font-serif text-4xl font-normal tracking-tight text-ink">Share a moment</h1>
          <p class="text-[15px] leading-relaxed text-muted">
            Photos and short videos (up to {{ LIMITS.maxVideoSeconds }} seconds) appear on the big screen after a quick
            check.
          </p>
        </div>
      </header>

      <div
        v-if="load.state === 'loading'"
        class="rounded-2xl border border-line bg-surface p-5 text-sm text-muted shadow-xs"
        role="status"
      >
        Loading your table…
      </div>

      <div
        v-else-if="load.state === 'unknown'"
        class="rounded-2xl border border-line bg-surface p-6 shadow-xs"
        role="alert"
      >
        <p class="font-serif text-xl text-ink">We didn’t recognise this table.</p>
        <p class="mt-1.5 text-sm leading-relaxed text-muted">Please scan the QR code on your table again.</p>
      </div>

      <div
        v-else-if="load.state === 'offline'"
        class="rounded-2xl border border-line bg-surface p-6 shadow-xs"
        role="alert"
      >
        <p class="font-serif text-xl text-ink">We can’t reach the server right now.</p>
        <p class="mt-1.5 text-sm text-muted">Please check your connection and try again.</p>
        <button
          type="button"
          class="mt-4 min-h-11 rounded-xl border border-line bg-surface-soft px-4 text-sm font-semibold text-ink transition active:scale-[0.99]"
          @click="refresh"
        >
          Try again
        </button>
      </div>

      <template v-else>
        <div
          v-if="load.state === 'ready' && load.paused"
          class="rounded-2xl border border-amber-300/70 bg-amber-50/90 p-4 text-amber-950 shadow-xs"
          role="status"
        >
          <p class="text-sm font-semibold">Uploads are paused for a moment.</p>
          <p class="mt-1 text-sm text-amber-900/80">This page will let you know as soon as they reopen.</p>
        </div>

        <div
          v-if="!online || waitingCount > 0"
          class="rounded-2xl border border-amber-300/70 bg-amber-50/90 p-4 text-amber-950 shadow-xs"
          role="status"
        >
          <p class="text-sm font-semibold">
            {{ !online ? 'No signal right now — offline mode active' : 'Waiting for signal to finish uploading' }}
          </p>
          <p class="mt-1 text-sm text-amber-900/85">
            Your {{ waitingCount > 1 ? 'photos are' : 'photo is' }} saved on this phone and will upload automatically
            when signal returns. Keep this tab open or check back in a moment.
          </p>
          <p v-if="inAppBrowser && waitingCount > 0" class="mt-2 text-xs text-amber-900/80">
            Tip: Tap the menu (⋯) and choose “Open in Chrome / Safari” so saved photos stay safe if you close this
            screen.
          </p>
        </div>

        <!-- Keep this CTA as the first <button> in the DOM when ready (relied on by E2E checks). -->
        <button
          type="button"
          class="group relative flex min-h-16 w-full items-center justify-center gap-3 rounded-2xl bg-accent px-6 py-4 text-lg font-semibold text-accent-ink shadow-md shadow-accent/20 transition hover:bg-accent-hover active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
          :disabled="!canUpload"
          @click="openPicker"
        >
          <svg
            viewBox="0 0 24 24"
            class="h-6 w-6 shrink-0 transition group-hover:scale-105"
            fill="none"
            stroke="currentColor"
            stroke-width="1.9"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M4 8a2 2 0 0 1 2-2h2.2l1.2-1.8a1.5 1.5 0 0 1 1.25-.7h2.7a1.5 1.5 0 0 1 1.25.7L15.8 6H18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z"
            />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
          <span>{{ ctaLabel }}</span>
        </button>
        <input ref="picker" type="file" class="hidden" accept="image/*,video/*" @change="onPicked" />

        <div
          v-if="allDone"
          class="flex items-start gap-3 rounded-2xl border border-sage/25 bg-sage/10 p-4 text-sage shadow-xs"
          role="status"
        >
          <svg
            viewBox="0 0 24 24"
            class="mt-0.5 h-5 w-5 shrink-0"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            aria-hidden="true"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7" />
          </svg>
          <p class="text-sm font-medium leading-relaxed">
            Thank you! Your moments will appear on the big screen after a quick check.
          </p>
        </div>

        <div
          v-else-if="previouslySentCount > 0 && items.length === 0"
          class="flex items-center gap-2.5 rounded-2xl border border-sage/25 bg-sage/10 px-4 py-3 text-sage shadow-xs"
          role="status"
        >
          <svg
            viewBox="0 0 24 24"
            class="h-4 w-4 shrink-0"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            aria-hidden="true"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7" />
          </svg>
          <p class="text-sm font-medium">
            {{ previouslySentCount === 1 ? '1 moment' : `${previouslySentCount} moments` }} already sent from this phone.
          </p>
        </div>

        <p v-if="summary" class="text-xs font-medium tracking-wide text-muted uppercase" aria-live="polite">
          {{ summary }}
        </p>

        <ul v-if="items.length > 0" class="flex flex-col gap-3">
          <li
            v-for="item in items"
            :key="item.id"
            class="flex items-center gap-3.5 rounded-2xl border border-line bg-surface p-3 shadow-xs"
          >
            <div class="h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-line bg-surface-soft">
              <img v-if="item.previewUrl" :src="item.previewUrl" alt="" class="h-full w-full object-cover" />
              <span v-else class="flex h-full w-full items-center justify-center text-xs font-medium text-muted">
                {{ item.kind === 'video' ? 'Video' : item.status === 'failed' ? '!' : '' }}
              </span>
            </div>

            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <span
                  class="inline-block h-2 w-2 shrink-0 rounded-full"
                  :class="
                    item.status === 'done'
                      ? 'bg-sage'
                      : item.status === 'failed'
                        ? 'bg-red-600'
                        : item.status === 'waiting_online'
                          ? 'bg-amber-500'
                          : 'bg-accent animate-pulse'
                  "
                  aria-hidden="true"
                />
                <p class="text-sm font-semibold text-ink tabular-nums">{{ statusText(item) }}</p>
              </div>

              <div
                v-if="item.status === 'uploading'"
                class="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-soft"
                role="progressbar"
                aria-valuemin="0"
                aria-valuemax="100"
                :aria-valuenow="percent(item)"
              >
                <div
                  class="h-full rounded-full bg-accent transition-[width] duration-150"
                  :style="{ width: `${percent(item)}%` }"
                />
              </div>

              <p v-if="item.error" class="mt-1 text-xs leading-snug text-red-700">{{ item.error.message }}</p>
            </div>

            <div class="flex shrink-0 flex-col gap-1">
              <button
                v-if="(item.status === 'failed' && item.error?.retryable) || item.status === 'waiting_online'"
                type="button"
                class="min-h-10 rounded-xl border border-line bg-surface-soft px-3 text-xs font-semibold text-ink transition hover:bg-line/50"
                @click="retry(item.id)"
              >
                {{ item.status === 'waiting_online' ? 'Try now' : 'Try again' }}
              </button>
              <button
                v-if="item.status === 'failed' || item.status === 'done' || item.status === 'waiting_online'"
                type="button"
                class="min-h-10 rounded-xl px-3 text-xs font-medium text-muted transition hover:bg-surface-soft hover:text-ink"
                @click="remove(item.id)"
              >
                Dismiss
              </button>
            </div>
          </li>
        </ul>
      </template>

      <footer class="mt-auto pt-4 text-center text-xs text-muted/80">
        Private wedding gallery · Shared on screen &amp; kept privately for the couple.
      </footer>
    </main>
  </div>
</template>
