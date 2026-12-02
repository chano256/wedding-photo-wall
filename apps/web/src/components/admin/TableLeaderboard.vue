<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AdminTableMetric, AdminTableMetrics } from '@wedding/shared';

const props = defineProps<{
  metrics: AdminTableMetrics | null;
}>();

const open = ref(false);

const tables = computed(() => props.metrics?.tables ?? []);
const totals = computed(() => props.metrics?.totals ?? null);

const maxApproved = computed(() => {
  const top = tables.value[0]?.approvedCount ?? 0;
  return top > 0 ? top : 1;
});

const leaderSummary = computed(() => {
  const list = tables.value;
  const first = list[0];
  if (!first || first.approvedCount === 0) {
    return 'No approved guest uploads yet';
  }
  const tied = list.filter(
    (t) => t.approvedCount === first.approvedCount && t.uniqueDevices === first.uniqueDevices,
  );
  if (tied.length > 1) {
    const names = tied.slice(0, 2).map((t) => t.label).join(' & ');
    const more = tied.length > 2 ? ` +${tied.length - 2}` : '';
    return `Tied #1: ${names}${more} · ${first.approvedCount} approved`;
  }
  return `#1 ${first.label} · ${first.approvedCount} approved`;
});

function rankLabel(row: AdminTableMetric, index: number): string {
  if (row.approvedCount === 0) return '—';
  // Same approved count and unique devices share the same rank.
  let rank = 1;
  for (let i = 0; i < index; i++) {
    const prev = tables.value[i]!;
    if (prev.approvedCount !== row.approvedCount || prev.uniqueDevices !== row.uniqueDevices) {
      rank = i + 2;
    }
  }
  return `#${rank}`;
}

function barWidth(row: AdminTableMetric): string {
  if (row.approvedCount <= 0) return '0%';
  return `${Math.max(6, Math.round((row.approvedCount / maxApproved.value) * 100))}%`;
}

function breakdownText(row: AdminTableMetric): string {
  const parts: string[] = [];
  if (row.approvedPhotos > 0) parts.push(`${row.approvedPhotos} ${row.approvedPhotos === 1 ? 'photo' : 'photos'}`);
  if (row.approvedVideos > 0) parts.push(`${row.approvedVideos} ${row.approvedVideos === 1 ? 'video' : 'videos'}`);
  return parts.length > 0 ? parts.join(' · ') : 'No uploads yet';
}
</script>

<template>
  <section
    v-if="metrics && tables.length > 0"
    class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] shadow-xs"
    aria-label="Table leaderboard"
  >
    <button
      type="button"
      class="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-[var(--adm-surface-alt)]/50"
      :class="open ? 'rounded-t-2xl border-b border-[var(--adm-border)]' : 'rounded-2xl'"
      :aria-expanded="open"
      @click="open = !open"
    >
      <div class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <h2 class="text-sm font-semibold tracking-tight">Table leaderboard</h2>
        <span
          class="truncate rounded-full border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-2.5 py-0.5 text-xs font-medium text-[var(--adm-muted)] tabular-nums"
        >
          {{ leaderSummary }}
        </span>
      </div>
      <span class="shrink-0 text-xs font-semibold text-[var(--adm-muted)]">
        {{ open ? 'Hide' : 'Show' }}
      </span>
    </button>

    <div v-if="open" class="flex flex-col gap-4 p-4">
      <div v-if="totals" class="grid grid-cols-3 gap-2.5">
        <div class="rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/55 px-3 py-2.5">
          <p class="text-[11px] font-medium text-[var(--adm-muted)]">Approved</p>
          <p class="mt-0.5 text-lg font-semibold leading-tight tabular-nums">{{ totals.approvedCount }}</p>
        </div>
        <div class="rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/55 px-3 py-2.5">
          <p class="text-[11px] font-medium text-[var(--adm-muted)]">Active tables</p>
          <p class="mt-0.5 text-lg font-semibold leading-tight tabular-nums">
            {{ totals.activeTables }}<span class="text-xs font-normal text-[var(--adm-muted)]"> / {{ tables.length }}</span>
          </p>
        </div>
        <div class="rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/55 px-3 py-2.5">
          <p class="text-[11px] font-medium text-[var(--adm-muted)]">Unique phones</p>
          <p class="mt-0.5 text-lg font-semibold leading-tight tabular-nums">{{ totals.uniqueDevices }}</p>
        </div>
      </div>

      <ol class="flex flex-col gap-2">
        <li
          v-for="(row, index) in tables"
          :key="row.tableId"
          class="rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/40 px-3 py-2.5"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2.5">
              <span
                class="inline-flex min-w-7 shrink-0 items-center justify-center rounded-lg px-1.5 py-0.5 text-xs font-bold tabular-nums"
                :class="
                  rankLabel(row, index) === '#1'
                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                    : row.approvedCount > 0
                      ? 'bg-[var(--adm-surface)] text-[var(--adm-ink)] border border-[var(--adm-border)]'
                      : 'text-[var(--adm-muted)]'
                "
              >
                {{ rankLabel(row, index) }}
              </span>
              <div class="min-w-0">
                <p class="truncate text-sm font-semibold leading-tight">{{ row.label }}</p>
                <p class="mt-0.5 text-xs text-[var(--adm-muted)] tabular-nums">
                  {{ breakdownText(row) }}
                  <span v-if="row.uniqueDevices > 0">
                    · {{ row.uniqueDevices }} {{ row.uniqueDevices === 1 ? 'phone' : 'phones' }}
                  </span>
                  <span v-if="row.pendingCount > 0" class="text-amber-600 dark:text-amber-400">
                    · +{{ row.pendingCount }} waiting
                  </span>
                </p>
              </div>
            </div>

            <div class="shrink-0 text-right tabular-nums">
              <p class="text-base font-bold leading-tight">{{ row.approvedCount }}</p>
              <p class="text-[11px] text-[var(--adm-muted)]">approved</p>
            </div>
          </div>

          <div
            v-if="row.approvedCount > 0"
            class="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--adm-border)]/60"
            aria-hidden="true"
          >
            <div
              class="h-full rounded-full transition-all duration-300"
              :class="rankLabel(row, index) === '#1' ? 'bg-amber-500' : 'bg-[var(--adm-accent)]'"
              :style="{ width: barWidth(row) }"
            />
          </div>
        </li>
      </ol>

      <p class="text-xs text-[var(--adm-muted)]">
        Ranked by approved guest uploads (tie-breaker: unique phones). Hidden and featured items are excluded.
      </p>
    </div>
  </section>
</template>

