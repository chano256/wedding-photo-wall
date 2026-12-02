<script setup lang="ts">
import type { AdminDisplayScreen } from '@wedding/shared';
import { mediaPreviewUrl } from '../../lib/media';

defineProps<{
  screens: AdminDisplayScreen[];
}>();

defineEmits<{
  next: [screen: string];
  hide: [screen: AdminDisplayScreen];
}>();
</script>

<template>
  <section
    v-if="screens.length > 0"
    class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-4 shadow-xs"
    aria-label="Venue screens"
  >
    <div class="mb-3 flex items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <span class="relative flex h-2.5 w-2.5" aria-hidden="true">
          <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
          <span class="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
        </span>
        <h2 class="text-sm font-semibold tracking-tight">On the big screen now</h2>
      </div>
      <span class="text-xs font-medium text-[var(--adm-muted)] tabular-nums">
        {{ screens.length }} {{ screens.length === 1 ? 'display' : 'displays' }} active
      </span>
    </div>

    <div role="list" class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      <div
        v-for="s in screens"
        :key="s.screen"
        role="listitem"
        :data-screen="s.screen"
        class="flex items-center gap-3 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/55 p-2.5"
      >
        <img
          v-if="s.current && mediaPreviewUrl(s.current)"
          :src="mediaPreviewUrl(s.current)!"
          alt=""
          class="h-14 w-14 shrink-0 rounded-lg border border-[var(--adm-border)] object-cover"
        />
        <div
          v-else
          class="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)] text-xs font-medium text-[var(--adm-muted)]"
        >
          {{ s.current ? 'Video' : 'Empty' }}
        </div>

        <div class="min-w-0 flex-1">
          <p class="text-sm font-semibold leading-tight">Screen {{ s.screen }}</p>
          <p class="mt-0.5 truncate text-xs text-[var(--adm-muted)]">
            {{ s.current?.tableLabel ?? (s.current ? 'Featured' : 'Nothing yet') }}
          </p>
        </div>

        <div class="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            class="min-h-11 rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-xs font-semibold text-[var(--adm-ink)] transition hover:bg-[var(--adm-surface-alt)]"
            @click="$emit('next', s.screen)"
          >
            Next
          </button>
          <button
            v-if="s.current"
            type="button"
            class="min-h-11 rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-xs font-semibold text-[var(--adm-ink)] transition hover:bg-red-500/10 hover:text-red-600"
            @click="$emit('hide', s)"
          >
            Hide
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
