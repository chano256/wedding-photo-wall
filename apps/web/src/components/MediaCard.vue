<script setup lang="ts">
import { computed } from 'vue';
import type { AdminMediaItem } from '@wedding/shared';
import { formatDuration, timeAgo } from '../lib/format';
import { formatBytes, mediaPreviewUrl } from '../lib/media';

const props = defineProps<{ item: AdminMediaItem; busy: boolean; now: number; canDelete?: boolean }>();
defineEmits<{ approve: []; hide: []; pin: []; remove: []; inspect: [] }>();

const previewUrl = computed(() => mediaPreviewUrl(props.item));
const sourceLabel = computed(() => props.item.tableLabel ?? 'Featured');
const actorLabel = computed(() => {
  if (!props.item.moderatedBy) return null;
  if (props.item.status === 'approved') return `Approved by ${props.item.moderatedBy}`;
  if (props.item.status === 'hidden') return `Hidden by ${props.item.moderatedBy}`;
  return null;
});
</script>

<template>
  <li
    class="group flex flex-col overflow-hidden rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] shadow-xs transition hover:shadow-md"
  >
    <button
      type="button"
      class="relative aspect-square w-full cursor-pointer overflow-hidden bg-[var(--adm-surface-alt)] text-left focus-visible:outline-offset-[-3px]"
      :aria-label="`Inspect ${item.kind} from ${sourceLabel}`"
      @click="$emit('inspect')"
    >
      <img
        v-if="previewUrl"
        :src="previewUrl"
        alt=""
        loading="lazy"
        class="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
      />
      <div v-else class="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[var(--adm-muted)]">
        <svg viewBox="0 0 24 24" class="h-7 w-7 opacity-70" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <path stroke-linecap="round" stroke-linejoin="round" d="m10 9.5 5 2.5-5 2.5v-5Z" />
        </svg>
        <span class="text-xs font-medium">{{ item.status === 'processing' ? 'Processing…' : 'No preview' }}</span>
      </div>

      <span
        v-if="item.kind === 'video' && previewUrl"
        class="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-black/75 px-2 py-0.5 text-xs font-medium text-white backdrop-blur-xs"
      >
        <svg viewBox="0 0 16 16" class="h-3 w-3" fill="currentColor" aria-hidden="true">
          <path d="M5 3.5v9l7-4.5-7-4.5Z" />
        </svg>
        <span>Video<template v-if="item.durationMs"> · {{ formatDuration(item.durationMs) }}</template></span>
      </span>

      <span
        v-if="item.isFeatured"
        class="absolute left-2 top-2 rounded-md bg-[var(--adm-approve)] px-2 py-0.5 text-[11px] font-semibold tracking-wide text-white shadow-xs"
      >
        Featured
      </span>
      <span
        v-if="item.pinned"
        class="absolute right-2 top-2 rounded-md bg-amber-500 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-slate-950 shadow-xs"
      >
        Up next
      </span>

      <span
        class="pointer-events-none absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-white opacity-0 transition group-hover:opacity-100"
        aria-hidden="true"
      >
        <svg viewBox="0 0 20 20" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12.5 3.5h4v4M7.5 16.5h-4v-4M16.5 3.5 11.5 8.5M3.5 16.5l5-5" />
        </svg>
      </span>
    </button>

    <div class="flex flex-1 flex-col gap-3 p-3">
      <div class="min-w-0">
        <p class="truncate text-sm font-semibold leading-snug">{{ sourceLabel }}</p>
        <p v-if="item.caption" class="mt-0.5 truncate text-xs text-[var(--adm-ink)]/85" :title="item.caption">
          {{ item.caption }}
        </p>
        <p class="mt-0.5 text-xs text-[var(--adm-muted)] tabular-nums">
          {{ timeAgo(item.createdAt, now) }}<template v-if="item.sizeBytes"> · {{ formatBytes(item.sizeBytes) }}</template>
        </p>
        <p v-if="actorLabel" class="mt-1 truncate text-[11px] font-medium text-[var(--adm-muted)]">
          {{ actorLabel }}
        </p>
      </div>

      <!-- Stacked on narrow mobile 2-col cards, side by side on wider breakpoints. -->
      <div class="mt-auto flex flex-col gap-1.5 xl:flex-row">
        <button
          v-if="item.status === 'pending' || item.status === 'hidden'"
          type="button"
          class="min-h-11 w-full rounded-xl bg-[var(--adm-approve)] px-3 text-sm font-semibold text-white transition hover:bg-[var(--adm-approve-hover)] disabled:opacity-50"
          :disabled="busy"
          @click="$emit('approve')"
        >
          Approve
        </button>
        <button
          v-if="item.status === 'approved'"
          type="button"
          class="min-h-11 w-full rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/60 px-3 text-xs font-semibold text-[var(--adm-ink)] transition hover:bg-[var(--adm-surface-alt)] disabled:opacity-50"
          :disabled="busy || item.pinned"
          @click="$emit('pin')"
        >
          {{ item.pinned ? 'Showing next' : 'Show next' }}
        </button>
        <button
          v-if="item.status === 'approved' || item.status === 'pending'"
          type="button"
          class="min-h-11 w-full rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm font-medium text-[var(--adm-ink)] transition hover:bg-[var(--adm-surface-alt)] disabled:opacity-50"
          :disabled="busy"
          @click="$emit('hide')"
        >
          Hide
        </button>
      </div>
      <button
        v-if="canDelete && (item.status === 'pending' || item.status === 'approved' || item.status === 'hidden')"
        type="button"
        class="min-h-10 w-full rounded-xl border border-red-500/30 bg-red-500/5 px-3 text-xs font-semibold text-red-700 transition hover:bg-red-500/15 disabled:opacity-50"
        :disabled="busy"
        @click="$emit('remove')"
      >
        Delete permanently
      </button>
    </div>
  </li>
</template>
