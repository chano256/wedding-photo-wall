<script setup lang="ts">
import { computed } from 'vue';
import type { AdminMediaItem } from '@wedding/shared';
import { formatDuration, timeAgo } from '../lib/format';
import { formatBytes, mediaPreviewUrl } from '../lib/media';

const props = defineProps<{ item: AdminMediaItem; busy: boolean; now: number }>();
defineEmits<{ approve: []; hide: []; pin: [] }>();

const previewUrl = computed(() => mediaPreviewUrl(props.item));
</script>

<template>
  <li class="flex flex-col overflow-hidden rounded-xl border border-line bg-white">
    <div class="relative aspect-square bg-paper">
      <img
        v-if="previewUrl"
        :src="previewUrl"
        alt=""
        loading="lazy"
        class="h-full w-full object-cover"
      />
      <div v-else class="flex h-full w-full flex-col items-center justify-center gap-1 text-muted">
        <span class="text-lg font-medium">Video</span>
        <span class="text-xs">{{ item.status === 'processing' ? 'Processing…' : 'No preview' }}</span>
      </div>
      <span
        v-if="item.kind === 'video' && previewUrl"
        class="absolute bottom-2 left-2 rounded bg-black/70 px-2 py-0.5 text-xs font-medium text-white"
      >
        Video<template v-if="item.durationMs"> · {{ formatDuration(item.durationMs) }}</template>
      </span>
      <span v-if="item.isFeatured" class="absolute left-2 top-2 rounded bg-accent px-2 py-0.5 text-xs font-medium text-white">
        Featured
      </span>
      <span v-if="item.pinned" class="absolute right-2 top-2 rounded bg-ink px-2 py-0.5 text-xs font-medium text-white">
        Up next
      </span>
    </div>

    <div class="flex flex-1 flex-col gap-3 p-3">
      <div>
        <p class="font-medium">{{ item.tableLabel ?? 'Ours' }}</p>
        <p v-if="item.caption" class="truncate text-sm" :title="item.caption">{{ item.caption }}</p>
        <p class="text-sm text-muted">
          {{ timeAgo(item.createdAt, now) }}<template v-if="item.sizeBytes"> · {{ formatBytes(item.sizeBytes) }}</template>
        </p>
      </div>

      <!-- Stacked on phones (two cards per row leaves no room side by side), side by side when wider. -->
      <div class="mt-auto flex flex-col gap-2 xl:flex-row">
        <button
          v-if="item.status === 'pending' || item.status === 'hidden'"
          type="button"
          class="min-h-12 w-full rounded-lg bg-accent px-3 font-semibold text-white disabled:opacity-50"
          :disabled="busy"
          @click="$emit('approve')"
        >
          Approve
        </button>
        <button
          v-if="item.status === 'approved'"
          type="button"
          class="min-h-12 w-full rounded-lg border border-line px-3 font-medium disabled:opacity-50"
          :disabled="busy || item.pinned"
          @click="$emit('pin')"
        >
          {{ item.pinned ? 'Showing next' : 'Show next' }}
        </button>
        <button
          v-if="item.status === 'approved' || item.status === 'pending'"
          type="button"
          class="min-h-12 w-full rounded-lg border border-line px-3 font-medium disabled:opacity-50"
          :disabled="busy"
          @click="$emit('hide')"
        >
          Hide
        </button>
      </div>
    </div>
  </li>
</template>
