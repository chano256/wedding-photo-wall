<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import type { AdminMediaItem } from '@wedding/shared';
import { attachDialogLightDismiss } from '../../lib/dialog';
import { formatDuration, timeAgo } from '../../lib/format';
import { formatBytes } from '../../lib/media';

const props = defineProps<{
  item: AdminMediaItem | null;
  busy: boolean;
  now: number;
  hasPrev: boolean;
  hasNext: boolean;
  canDelete?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  prev: [];
  next: [];
  approve: [item: AdminMediaItem];
  hide: [item: AdminMediaItem];
  pin: [item: AdminMediaItem];
  remove: [item: AdminMediaItem];
}>();

const dialogEl = ref<HTMLDialogElement | null>(null);
let detachDismiss: (() => void) | undefined;

watch(
  () => props.item,
  (next) => {
    const el = dialogEl.value;
    if (!el) return;
    if (next && !el.open) {
      el.showModal();
      detachDismiss?.();
      detachDismiss = attachDialogLightDismiss(el);
    } else if (!next && el.open) {
      el.close();
    }
  },
);

function onClose() {
  const el = dialogEl.value;
  if (el) el.returnValue = '';
  detachDismiss?.();
  detachDismiss = undefined;
  emit('close');
}

function onKeydown(event: KeyboardEvent) {
  if (!props.item) return;
  const tag = (event.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (event.key === 'ArrowLeft' && props.hasPrev) {
    event.preventDefault();
    emit('prev');
  } else if (event.key === 'ArrowRight' && props.hasNext) {
    event.preventDefault();
    emit('next');
  }
}

onBeforeUnmount(() => {
  detachDismiss?.();
});
</script>

<template>
  <dialog
    ref="dialogEl"
    v-bind="{ closedby: 'any' }"
    aria-labelledby="lightbox-title"
    class="m-auto max-h-[92dvh] w-[min(95vw,56rem)] overflow-hidden rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-0 text-[var(--adm-ink)] shadow-2xl backdrop:bg-black/75 backdrop:backdrop-blur-xs"
    @close="onClose"
    @keydown="onKeydown"
  >
    <div v-if="item" class="flex max-h-[92dvh] flex-col">
      <header class="flex items-center justify-between gap-3 border-b border-[var(--adm-border)] px-4 py-3 sm:px-5">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <h1 id="lightbox-title" class="truncate text-base font-semibold">
              {{ item.tableLabel ?? 'Featured' }}
            </h1>
            <span
              v-if="item.isFeatured"
              class="rounded-md bg-[var(--adm-approve)] px-2 py-0.5 text-[11px] font-semibold text-white"
            >
              Featured
            </span>
            <span
              v-if="item.pinned"
              class="rounded-md bg-amber-500 px-2 py-0.5 text-[11px] font-semibold text-slate-950"
            >
              Up next
            </span>
          </div>
          <p class="text-xs text-[var(--adm-muted)] tabular-nums">
            {{ timeAgo(item.createdAt, now) }}
            <template v-if="item.sizeBytes"> · {{ formatBytes(item.sizeBytes) }}</template>
            <template v-if="item.durationMs"> · {{ formatDuration(item.durationMs) }}</template>
            <template v-if="item.moderatedBy && item.status === 'approved'"> · Approved by {{ item.moderatedBy }}</template>
            <template v-else-if="item.moderatedBy && item.status === 'hidden'"> · Hidden by {{ item.moderatedBy }}</template>
          </p>
        </div>

        <button
          type="button"
          autofocus
          class="min-h-10 shrink-0 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-3.5 text-sm font-medium text-[var(--adm-ink)] hover:opacity-85"
          @click="dialogEl?.close()"
        >
          Close
        </button>
      </header>

      <div class="relative flex min-h-60 flex-1 items-center justify-center overflow-auto bg-black/95 p-3 sm:p-5">
        <img
          v-if="item.kind === 'photo'"
          :src="item.url"
          alt=""
          class="max-h-[65dvh] max-w-full rounded-lg object-contain"
        />
        <video
          v-else
          :key="item.id"
          :src="item.url"
          :poster="item.thumbUrl ?? undefined"
          controls
          playsinline
          autoplay
          muted
          class="max-h-[65dvh] max-w-full rounded-lg object-contain"
        />
      </div>

      <p v-if="item.caption" class="border-t border-[var(--adm-border)] px-4 py-2.5 text-sm text-[var(--adm-ink)] sm:px-5">
        {{ item.caption }}
      </p>

      <footer class="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--adm-border)] bg-[var(--adm-surface)] px-4 py-3 sm:px-5">
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-3.5 text-sm font-medium disabled:opacity-40"
            :disabled="!hasPrev"
            aria-label="Previous item"
            @click="$emit('prev')"
          >
            ← Prev
          </button>
          <button
            type="button"
            class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-3.5 text-sm font-medium disabled:opacity-40"
            :disabled="!hasNext"
            aria-label="Next item"
            @click="$emit('next')"
          >
            Next →
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button
            v-if="item.status === 'pending' || item.status === 'hidden'"
            type="button"
            class="min-h-11 rounded-xl bg-[var(--adm-approve)] px-4 text-sm font-semibold text-white transition hover:bg-[var(--adm-approve-hover)] disabled:opacity-50"
            :disabled="busy"
            @click="$emit('approve', item)"
          >
            Approve
          </button>
          <button
            v-if="item.status === 'approved'"
            type="button"
            class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-4 text-sm font-semibold disabled:opacity-50"
            :disabled="busy || item.pinned"
            @click="$emit('pin', item)"
          >
            {{ item.pinned ? 'Showing next' : 'Show next' }}
          </button>
          <button
            v-if="item.status === 'approved' || item.status === 'pending'"
            type="button"
            class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-4 text-sm font-medium hover:bg-[var(--adm-surface-alt)] disabled:opacity-50"
            :disabled="busy"
            @click="$emit('hide', item)"
          >
            Hide
          </button>
          <button
            v-if="canDelete && (item.status === 'pending' || item.status === 'approved' || item.status === 'hidden')"
            type="button"
            class="min-h-11 rounded-xl border border-red-500/35 bg-red-500/10 px-4 text-sm font-semibold text-red-700 hover:bg-red-500/20 disabled:opacity-50"
            :disabled="busy"
            @click="$emit('remove', item)"
          >
            Delete
          </button>
        </div>
      </footer>
    </div>
  </dialog>
</template>
