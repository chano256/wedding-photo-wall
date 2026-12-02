<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { LIMITS, type AdminTable } from '@wedding/shared';
import { buildQrCardsUrl, tableQrSvgUrl, type QrCardsPrintOptions } from '../../lib/admin-api';
import { attachDialogLightDismiss } from '../../lib/dialog';

const props = defineProps<{
  tables: AdminTable[];
  canCreate: boolean;
  creatingTables: boolean;
  createFeedback: { ok: boolean; text: string } | null;
  tableBusy: Record<number, boolean>;
  tableFeedback: Record<number, { ok: boolean; text: string }>;
}>();

const emit = defineEmits<{
  create: [count: number];
  rename: [table: AdminTable, label: string];
}>();

const newTableCount = ref(props.tables.length > 0 ? 1 : 10);
const drafts = ref<Record<number, string>>({});
const copiedId = ref<number | null>(null);
let copyTimer: ReturnType<typeof setTimeout> | undefined;

watch(
  () => props.tables,
  (next) => {
    drafts.value = Object.fromEntries(next.map((t) => [t.id, t.label]));
    if (next.length > 0 && newTableCount.value === 10) {
      newTableCount.value = 1;
    }
  },
  { immediate: true },
);

const qrPrint = ref<{
  paper: NonNullable<QrCardsPrintOptions['paper']>;
  layout: NonNullable<QrCardsPrintOptions['layout']>;
  title: string;
  subtitle: string;
  wifiSsid: string;
  wifiPassword: string;
  wifiSecurity: NonNullable<QrCardsPrintOptions['wifiSecurity']>;
}>({
  paper: 'a4',
  layout: '4up',
  title: '',
  subtitle: '',
  wifiSsid: '',
  wifiPassword: '',
  wifiSecurity: 'WPA',
});

const allQrCardsUrl = computed(() =>
  buildQrCardsUrl({
    paper: qrPrint.value.paper,
    layout: qrPrint.value.layout,
    title: qrPrint.value.title,
    subtitle: qrPrint.value.subtitle,
    wifiSsid: qrPrint.value.wifiSsid,
    wifiPassword: qrPrint.value.wifiPassword,
    wifiSecurity: qrPrint.value.wifiSecurity,
  }),
);

function singleQrCardUrl(tableId: number): string {
  return buildQrCardsUrl({
    tableId,
    paper: qrPrint.value.paper,
    layout: '1up',
    title: qrPrint.value.title,
    subtitle: qrPrint.value.subtitle,
    wifiSsid: qrPrint.value.wifiSsid,
    wifiPassword: qrPrint.value.wifiPassword,
    wifiSecurity: qrPrint.value.wifiSecurity,
  });
}

function tableShareUrl(code: string): string {
  return `${window.location.origin}/t/${code}`;
}

async function copyTableUrl(table: AdminTable) {
  try {
    await navigator.clipboard?.writeText(tableShareUrl(table.code));
    copiedId.value = table.id;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copiedId.value = null;
    }, 2000);
  } catch {
    /* clipboard blocked in insecure contexts; ignore */
  }
}

/* ------------------------------- QR modal ------------------------------- */
const qrModalDialog = ref<HTMLDialogElement | null>(null);
const qrModalTable = ref<AdminTable | null>(null);
let detachDismiss: (() => void) | undefined;

async function openQrModal(table: AdminTable) {
  qrModalTable.value = table;
  await nextTick();
  const el = qrModalDialog.value;
  if (!el) return;
  if (!el.open) {
    el.returnValue = '';
    el.showModal();
    detachDismiss?.();
    detachDismiss = attachDialogLightDismiss(el);
  }
}

function closeQrModal() {
  qrModalDialog.value?.close();
}

function onQrModalClose() {
  if (qrModalDialog.value) qrModalDialog.value.returnValue = '';
  detachDismiss?.();
  detachDismiss = undefined;
  qrModalTable.value = null;
}

onBeforeUnmount(() => {
  clearTimeout(copyTimer);
  detachDismiss?.();
});
</script>

<template>
  <div class="flex flex-col gap-4">
    <div v-if="canCreate || tables.length > 0" class="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <section v-if="canCreate" class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-5 shadow-xs">
        <h2 class="text-base font-semibold tracking-tight">Add tables</h2>
        <p class="mt-1 text-xs leading-relaxed text-[var(--adm-muted)]">
          Generate new seating tables with unique QR codes. Existing QR cards never change.
        </p>

        <form class="mt-4 flex flex-col gap-3" @submit.prevent="emit('create', newTableCount)">
          <label class="flex flex-col gap-1.5 text-xs font-medium text-[var(--adm-muted)]">
            <span>Number of tables to add</span>
            <input
              v-model.number="newTableCount"
              type="number"
              min="1"
              :max="LIMITS.maxTables"
              required
              class="min-h-11 w-full rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-sm text-[var(--adm-ink)] tabular-nums"
            />
          </label>
          <button
            type="submit"
            class="min-h-11 rounded-xl bg-[var(--adm-approve)] px-4 text-sm font-semibold text-white transition hover:bg-[var(--adm-approve-hover)] disabled:opacity-50"
            :disabled="creatingTables"
          >
            {{ creatingTables ? 'Creating…' : 'Create tables' }}
          </button>
          <p
            v-if="createFeedback?.text"
            class="text-xs font-medium"
            :class="createFeedback.ok ? 'text-[var(--adm-approve)]' : 'text-red-600'"
            role="status"
          >
            {{ createFeedback.text }}
          </p>
        </form>
      </section>

      <section
        v-if="tables.length > 0"
        class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-5 shadow-xs"
        :class="canCreate ? 'lg:col-span-2' : 'lg:col-span-3'"
      >
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold tracking-tight">Print QR cards</h2>
            <p class="mt-1 text-xs text-[var(--adm-muted)]">
              Opens a print-ready sheet for <code class="rounded bg-[var(--adm-surface-alt)] px-1 py-0.5">{{ tableShareUrl('…') }}</code>.
            </p>
          </div>
          <a
            :href="allQrCardsUrl"
            target="_blank"
            rel="noopener"
            class="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--adm-accent)] px-4 text-sm font-semibold text-[var(--adm-accent-ink)] transition hover:opacity-90"
          >
            Print all QR cards ({{ tables.length }})
          </a>
        </div>

        <div class="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label class="flex flex-col gap-1 text-xs font-medium text-[var(--adm-muted)]">
            <span>Paper</span>
            <select
              v-model="qrPrint.paper"
              class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-ink)]"
            >
              <option value="a4">A4</option>
              <option value="letter">US Letter</option>
            </select>
          </label>
          <label class="flex flex-col gap-1 text-xs font-medium text-[var(--adm-muted)]">
            <span>Cards per sheet</span>
            <select
              v-model="qrPrint.layout"
              class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-ink)]"
            >
              <option value="4up">4 per sheet (2×2)</option>
              <option value="2up">2 per sheet</option>
              <option value="1up">1 per sheet (large)</option>
            </select>
          </label>
          <label class="flex flex-col gap-1 text-xs font-medium text-[var(--adm-muted)]">
            <span>Card title (optional)</span>
            <input
              v-model="qrPrint.title"
              type="text"
              maxlength="80"
              placeholder="Share Your Moments"
              class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-ink)]"
            />
          </label>
          <label class="flex flex-col gap-1 text-xs font-medium text-[var(--adm-muted)]">
            <span>Subtitle (optional)</span>
            <input
              v-model="qrPrint.subtitle"
              type="text"
              maxlength="140"
              placeholder="Scan to add photos & 10s videos"
              class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-ink)]"
            />
          </label>
        </div>

        <details class="mt-3 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/40 px-3.5 py-2.5">
          <summary class="cursor-pointer text-xs font-medium text-[var(--adm-muted)]">
            Optional: include Venue Wi-Fi QR on cards
          </summary>
          <div class="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <label class="flex flex-col gap-1 text-xs text-[var(--adm-muted)]">
              <span>Wi-Fi network name (SSID)</span>
              <input
                v-model="qrPrint.wifiSsid"
                type="text"
                maxlength="64"
                placeholder="Wedding-Guest-WiFi"
                class="min-h-10 rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-ink)]"
              />
            </label>
            <label class="flex flex-col gap-1 text-xs text-[var(--adm-muted)]">
              <span>Wi-Fi password</span>
              <input
                v-model="qrPrint.wifiPassword"
                type="text"
                maxlength="128"
                :disabled="qrPrint.wifiSecurity === 'nopass'"
                placeholder="Optional if open"
                class="min-h-10 rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-ink)] disabled:opacity-50"
              />
            </label>
            <label class="flex flex-col gap-1 text-xs text-[var(--adm-muted)]">
              <span>Security</span>
              <select
                v-model="qrPrint.wifiSecurity"
                class="min-h-10 rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-ink)]"
              >
                <option value="WPA">WPA / WPA2 / WPA3</option>
                <option value="WEP">WEP</option>
                <option value="nopass">Open (no password)</option>
              </select>
            </label>
          </div>
        </details>
      </section>
    </div>

    <section
      v-if="tables.length === 0 && !canCreate"
      class="rounded-2xl border border-dashed border-[var(--adm-border)] bg-[var(--adm-surface)] px-5 py-10 text-center text-sm text-[var(--adm-muted)]"
    >
      No tables have been created yet. Ask the couple to add tables first.
    </section>

    <section
      v-if="tables.length > 0"
      class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-5 shadow-xs"
    >
      <div class="mb-3 flex items-center justify-between gap-2">
        <h2 class="text-base font-semibold tracking-tight">Tables ({{ tables.length }})</h2>
        <span class="text-xs text-[var(--adm-muted)]">Rename anytime; QR links stay fixed.</span>
      </div>

      <div role="list" class="flex flex-col gap-2">
        <div
          v-for="t in tables"
          :key="t.id"
          role="listitem"
          class="flex flex-col gap-2 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/35 p-2.5 sm:flex-row sm:items-center"
        >
          <div class="min-w-0 sm:w-32">
            <code class="inline-block rounded-md bg-[var(--adm-surface)] px-2 py-1 text-xs font-semibold text-[var(--adm-muted)]">
              /t/{{ t.code }}
            </code>
          </div>

          <form
            class="flex flex-1 items-center gap-2"
            @submit.prevent="emit('rename', t, (drafts[t.id] ?? '').trim())"
          >
            <input
              v-model="drafts[t.id]"
              type="text"
              :maxlength="LIMITS.maxTableLabelLength"
              :aria-label="`Name for ${t.code}`"
              class="min-h-10 flex-1 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-ink)]"
            />
            <button
              type="submit"
              class="min-h-10 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-xs font-semibold text-[var(--adm-ink)] disabled:opacity-40"
              :disabled="
                tableBusy[t.id] ||
                !(drafts[t.id] ?? '').trim() ||
                (drafts[t.id] ?? '').trim() === t.label
              "
            >
              Save
            </button>
          </form>

          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              class="min-h-10 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-xs font-medium text-[var(--adm-ink)] hover:bg-[var(--adm-surface-alt)]"
              @click="copyTableUrl(t)"
            >
              {{ copiedId === t.id ? 'Copied' : 'Copy link' }}
            </button>
            <button
              type="button"
              class="min-h-10 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-xs font-medium text-[var(--adm-ink)] hover:bg-[var(--adm-surface-alt)]"
              @click="openQrModal(t)"
            >
              Show QR
            </button>
            <a
              :href="singleQrCardUrl(t.id)"
              target="_blank"
              rel="noopener"
              class="inline-flex min-h-10 items-center rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-xs font-medium text-[var(--adm-ink)] hover:bg-[var(--adm-surface-alt)]"
            >
              Print
            </a>
          </div>

          <span
            v-if="tableFeedback[t.id]?.text"
            class="text-xs font-medium"
            :class="tableFeedback[t.id]?.ok ? 'text-[var(--adm-approve)]' : 'text-red-600'"
          >
            {{ tableFeedback[t.id]?.text }}
          </span>
        </div>
      </div>
    </section>

    <dialog
      ref="qrModalDialog"
      v-bind="{ closedby: 'any' }"
      aria-labelledby="qr-modal-title"
      class="m-auto w-[min(92vw,25rem)] rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-6 text-[var(--adm-ink)] shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-xs"
      @close="onQrModalClose"
    >
      <div v-if="qrModalTable" class="flex flex-col items-center text-center">
        <h1 id="qr-modal-title" class="text-lg font-semibold">{{ qrModalTable.label }}</h1>
        <p class="mt-1 break-all text-xs text-[var(--adm-muted)]">{{ tableShareUrl(qrModalTable.code) }}</p>

        <div class="mt-4 rounded-2xl border border-[var(--adm-border)] bg-white p-3">
          <img
            :src="tableQrSvgUrl(qrModalTable.id)"
            :alt="`QR code for ${qrModalTable.label}`"
            class="h-60 w-60"
          />
        </div>

        <div class="mt-5 flex w-full flex-wrap justify-center gap-2">
          <a
            :href="singleQrCardUrl(qrModalTable.id)"
            target="_blank"
            rel="noopener"
            class="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--adm-accent)] px-4 text-sm font-semibold text-[var(--adm-accent-ink)]"
          >
            Print card
          </a>
          <a
            :href="tableQrSvgUrl(qrModalTable.id, true)"
            class="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-4 text-sm font-medium text-[var(--adm-ink)]"
          >
            Download SVG
          </a>
          <button
            type="button"
            class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-4 text-sm font-medium text-[var(--adm-ink)]"
            @click="copyTableUrl(qrModalTable)"
          >
            {{ copiedId === qrModalTable.id ? 'Copied' : 'Copy link' }}
          </button>
          <button
            type="button"
            autofocus
            class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-4 text-sm font-medium text-[var(--adm-ink)]"
            @click="closeQrModal"
          >
            Close
          </button>
        </div>
      </div>
    </dialog>
  </div>
</template>
