<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { LIMITS } from '@wedding/shared';
import { useUploader } from '../composables/useUploader';
import { api } from '../lib/api';
import { ApiError } from '../lib/errors';
import type { UploadItem } from '../lib/uploader';

const props = defineProps<{ code: string }>();

type Load =
  | { state: 'loading' }
  | { state: 'ready'; label: string; paused: boolean }
  | { state: 'unknown' }
  | { state: 'offline' };

const load = ref<Load>({ state: 'loading' });
const { items, busy, add, retry, remove } = useUploader(props.code);
const picker = ref<HTMLInputElement | null>(null);

async function refresh() {
  try {
    const info = await api.tableInfo(props.code);
    load.value = { state: 'ready', label: info.label, paused: info.uploadsPaused };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) load.value = { state: 'unknown' };
    else if (load.value.state === 'loading') load.value = { state: 'offline' };
  }
}

// While uploads are paused, keep checking so guests can carry on as soon as they reopen.
let timer: ReturnType<typeof setInterval> | undefined;
const onVisible = () => {
  if (document.visibilityState === 'visible') void refresh();
};
onMounted(() => {
  void refresh();
  timer = setInterval(() => {
    if (load.value.state === 'ready' && load.value.paused) void refresh();
  }, 10_000);
  document.addEventListener('visibilitychange', onVisible);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  document.removeEventListener('visibilitychange', onVisible);
});

const canUpload = computed(() => load.value.state === 'ready' && !load.value.paused && !busy.value);

function openPicker() {
  if (!canUpload.value) return;
  picker.value?.click();
}

function onPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ''; // lets the same file be chosen again
  if (file && !busy.value) add([file]);
}

const uploaded = computed(() => items.value.filter((i) => i.status === 'done').length);
const failed = computed(() => items.value.filter((i) => i.status === 'failed').length);
const summary = computed(() => {
  const total = items.value.length;
  if (total === 0) return '';
  return `${uploaded.value} of ${total} uploaded${failed.value ? `, ${failed.value} could not be uploaded` : ''}`;
});
const allDone = computed(() => !busy.value && uploaded.value > 0 && failed.value === 0);

const percent = (item: UploadItem) => Math.round(item.progress * 100);

function statusText(item: UploadItem): string {
  switch (item.status) {
    case 'queued':
      return 'Waiting…';
    case 'preparing':
      return 'Getting ready…';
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
  <main class="mx-auto flex min-h-full max-w-md flex-col gap-6 px-5 pb-10 pt-8">
    <header class="flex flex-col gap-2">
      <p v-if="load.state === 'ready'" class="text-sm font-medium text-accent">{{ load.label }}</p>
      <h1 class="text-3xl font-semibold leading-tight">Share a moment</h1>
      <p class="text-muted">
        Photos and short videos (up to {{ LIMITS.maxVideoSeconds }} seconds) appear on the big screen after a quick
        check.
      </p>
    </header>

    <p v-if="load.state === 'loading'" class="text-muted" role="status">Loading…</p>

    <div v-else-if="load.state === 'unknown'" class="rounded-xl border border-line bg-white p-4" role="alert">
      <p class="font-medium">We didn’t recognise this table.</p>
      <p class="mt-1 text-muted">Please scan the QR code on your table again.</p>
    </div>

    <div v-else-if="load.state === 'offline'" class="rounded-xl border border-line bg-white p-4" role="alert">
      <p class="font-medium">We can’t reach the server right now.</p>
      <p class="mt-1 text-muted">Please check your connection.</p>
      <button type="button" class="mt-3 rounded-lg border border-line px-4 py-2 font-medium" @click="refresh">
        Try again
      </button>
    </div>

    <template v-else>
      <div v-if="load.state === 'ready' && load.paused" class="rounded-xl border border-line bg-white p-4" role="status">
        <p class="font-medium">Uploads are paused for a moment.</p>
        <p class="mt-1 text-muted">This page will let you know as soon as they reopen.</p>
      </div>

      <button
        type="button"
        class="min-h-14 w-full rounded-2xl bg-accent px-6 py-4 text-lg font-semibold text-white active:opacity-90 disabled:opacity-50"
        :disabled="!canUpload"
        @click="openPicker"
      >
        {{ busy ? 'Uploading…' : items.length > 0 ? 'Add another' : 'Add a photo or video' }}
      </button>
      <input ref="picker" type="file" class="hidden" accept="image/*,video/*" @change="onPicked" />

      <p v-if="allDone" class="rounded-xl bg-white p-4 font-medium" role="status">
        Thank you! Your moments will appear on the big screen after a quick check.
      </p>

      <p v-if="summary" class="text-sm text-muted" aria-live="polite">{{ summary }}</p>

      <ul v-if="items.length > 0" class="flex flex-col gap-3">
        <li
          v-for="item in items"
          :key="item.id"
          class="flex items-center gap-3 rounded-xl border border-line bg-white p-3"
        >
          <div class="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-paper">
            <img v-if="item.previewUrl" :src="item.previewUrl" alt="" class="h-full w-full object-cover" />
            <span v-else class="flex h-full w-full items-center justify-center text-xs text-muted">
              {{ item.kind === 'video' ? 'Video' : item.status === 'failed' ? '!' : '' }}
            </span>
          </div>

          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium">{{ statusText(item) }}</p>
            <div
              v-if="item.status === 'uploading'"
              class="mt-2 h-1.5 overflow-hidden rounded bg-line"
              role="progressbar"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-valuenow="percent(item)"
            >
              <div class="h-full bg-accent" :style="{ width: `${percent(item)}%` }" />
            </div>
            <p v-if="item.error" class="mt-1 text-sm text-red-700">{{ item.error.message }}</p>
          </div>

          <div class="flex shrink-0 flex-col gap-1">
            <button
              v-if="item.status === 'failed' && item.error?.retryable"
              type="button"
              class="min-h-11 rounded-lg border border-line px-3 text-sm font-medium"
              @click="retry(item.id)"
            >
              Try again
            </button>
            <button
              v-if="item.status === 'failed' || item.status === 'done'"
              type="button"
              class="min-h-11 rounded-lg px-3 text-sm text-muted"
              @click="remove(item.id)"
            >
              Dismiss
            </button>
          </div>
        </li>
      </ul>
    </template>
  </main>
</template>
