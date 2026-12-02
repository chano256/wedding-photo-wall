<script setup lang="ts">
import { ref } from 'vue';
import type { UploadItem } from '../../lib/uploader';

const props = defineProps<{
  passcodeRequired: boolean;
  items: UploadItem[];
}>();

const emit = defineEmits<{
  add: [files: File[], caption: string, passcode: string];
  retry: [id: number];
  remove: [id: number];
}>();

const caption = ref('');
const passcode = ref('');
const dragging = ref(false);
const picker = ref<HTMLInputElement | null>(null);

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
      return 'Finishing…';
    case 'done':
      return item.resultStatus === 'processing' ? 'Uploaded — processing video' : 'Uploaded — live on screen';
    case 'failed':
      return 'Could not upload';
  }
}

function submitFiles(files: File[]) {
  if (files.length === 0) return;
  if (props.passcodeRequired && !passcode.value.trim()) return;
  emit('add', files, caption.value, passcode.value);
  caption.value = '';
}

function onPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  submitFiles(files);
}

function onDrop(event: DragEvent) {
  dragging.value = false;
  const files = Array.from(event.dataTransfer?.files ?? []);
  submitFiles(files);
}
</script>

<template>
  <section
    class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-5 shadow-xs sm:p-6"
    aria-label="Featured media"
  >
    <div class="max-w-2xl">
      <h2 class="text-lg font-semibold tracking-tight">Our photos &amp; videos (featured)</h2>
      <p class="mt-1 text-sm text-[var(--adm-muted)]">
        Appears on the big screen right away, mixed in with guest uploads. You can select or drop multiple files at once.
      </p>
    </div>

    <div class="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div v-if="passcodeRequired" class="flex flex-col gap-1.5">
        <label for="featured-passcode" class="text-sm font-medium">Featured passcode</label>
        <input
          id="featured-passcode"
          v-model="passcode"
          type="password"
          autocomplete="off"
          placeholder="Passcode to upload"
          class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-sm text-[var(--adm-ink)]"
        />
      </div>

      <div class="flex flex-col gap-1.5" :class="{ 'sm:col-span-2': !passcodeRequired }">
        <label for="featured-caption" class="text-sm font-medium">Caption (optional)</label>
        <input
          id="featured-caption"
          v-model="caption"
          name="caption"
          type="text"
          maxlength="200"
          placeholder="Optional caption shown on the screen"
          class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-sm text-[var(--adm-ink)]"
        />
      </div>
    </div>

    <div
      class="mt-4 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition sm:p-8"
      :class="
        dragging
          ? 'border-[var(--adm-approve)] bg-[var(--adm-approve)]/10'
          : 'border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/50'
      "
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <div class="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--adm-surface)] text-[var(--adm-ink)] shadow-xs">
        <svg viewBox="0 0 24 24" class="h-6 w-6" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 16V4m0 0-4 4m4-4 4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
        </svg>
      </div>
      <p class="text-sm font-medium">Drag and drop photos or short videos here</p>
      <p class="mt-1 text-xs text-[var(--adm-muted)]">Photos are resized automatically; videos up to 10 seconds.</p>
      <button
        type="button"
        class="mt-4 min-h-11 rounded-xl bg-[var(--adm-approve)] px-5 text-sm font-semibold text-white transition hover:bg-[var(--adm-approve-hover)] disabled:opacity-50"
        :disabled="passcodeRequired && !passcode.trim()"
        @click="picker?.click()"
      >
        Add featured media
      </button>
      <input
        ref="picker"
        type="file"
        class="hidden"
        multiple
        accept="image/*,video/*"
        @change="onPicked"
      />
    </div>

    <div v-if="items.length > 0" class="mt-5 flex flex-col gap-2.5" role="list">
      <div
        v-for="item in items"
        :key="item.id"
        role="listitem"
        class="flex items-center gap-3 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/40 p-3"
      >
        <div class="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)]">
          <img v-if="item.previewUrl" :src="item.previewUrl" alt="" class="h-full w-full object-cover" />
          <span v-else class="flex h-full w-full items-center justify-center text-xs text-[var(--adm-muted)]">
            {{ item.kind === 'video' ? 'Video' : '' }}
          </span>
        </div>

        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium">{{ item.name }}</p>
          <p class="text-xs text-[var(--adm-muted)] tabular-nums">{{ statusText(item) }}</p>
          <div
            v-if="item.status === 'uploading'"
            class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--adm-border)]"
            role="progressbar"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="percent(item)"
            :aria-label="`Uploading ${item.name}`"
          >
            <div class="h-full bg-[var(--adm-approve)] transition-[width] duration-150" :style="{ width: `${percent(item)}%` }" />
          </div>
          <p v-if="item.error" class="mt-1 text-xs text-red-600" role="alert">{{ item.error.message }}</p>
        </div>

        <div class="flex shrink-0 items-center gap-1.5">
          <button
            v-if="item.status === 'failed' && item.error?.retryable"
            type="button"
            class="min-h-10 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-xs font-semibold"
            @click="$emit('retry', item.id)"
          >
            Try again
          </button>
          <button
            v-if="item.status === 'failed' || item.status === 'done'"
            type="button"
            class="min-h-10 rounded-xl px-3 text-xs font-medium text-[var(--adm-muted)] hover:bg-[var(--adm-surface-alt)] hover:text-[var(--adm-ink)]"
            @click="$emit('remove', item.id)"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
