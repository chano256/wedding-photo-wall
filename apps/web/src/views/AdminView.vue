<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  LIMITS,
  MEDIA_STATUSES,
  type AdminDisplayScreen,
  type AdminListStatus,
  type AdminMediaItem,
  type AdminTable,
  type AppSettings,
  type MediaStatus,
  type ModerationAction,
} from '@wedding/shared';
import MediaCard from '../components/MediaCard.vue';
import { useFeaturedUploader } from '../composables/useFeaturedUploader';
import { adminApi, buildQrCardsUrl, tableQrSvgUrl, type QrCardsPrintOptions } from '../lib/admin-api';
import { ApiError } from '../lib/errors';
import { validateLoopSettings, type LoopSettingsDraft } from '../lib/loop-settings';
import { mediaPreviewUrl } from '../lib/media';
import type { UploadItem } from '../lib/uploader';

type Phase = 'checking' | 'disabled' | 'login' | 'ready';
const phase = ref<Phase>('checking');
const featuredPasscodeRequired = ref(false);

/* ------------------------------- login ------------------------------- */
const passcode = ref('');
const loginError = ref('');
const loggingIn = ref(false);

async function login() {
  loginError.value = '';
  loggingIn.value = true;
  try {
    await adminApi.login(passcode.value);
    passcode.value = '';
    await enter();
  } catch (error) {
    loginError.value = error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
  } finally {
    loggingIn.value = false;
  }
}

async function logout() {
  stopPolling();
  try {
    await adminApi.logout();
  } finally {
    phase.value = 'login';
  }
}

/* ----------------------------- moderation ----------------------------- */
const zeroCounts = () => Object.fromEntries(MEDIA_STATUSES.map((s) => [s, 0])) as Record<MediaStatus, number>;
const tab = ref<AdminListStatus>('pending');
const items = ref<AdminMediaItem[]>([]);
const counts = ref(zeroCounts());
const settings = ref<AppSettings | null>(null);
const screens = ref<AdminDisplayScreen[]>([]);
const busy = ref(new Set<string>());
const error = ref('');
const now = ref(Date.now());
let inFlight = false;
let timer: ReturnType<typeof setInterval> | undefined;
let screensTimer: ReturnType<typeof setInterval> | undefined;

const tabs = computed(() => {
  const list: { key: AdminListStatus; label: string }[] = [
    { key: 'pending', label: 'Pending' },
    { key: 'approved', label: 'Approved' },
    { key: 'hidden', label: 'Hidden' },
  ];
  // Videos wait here until the worker finishes transcoding; only show the tab if there are any.
  if (counts.value.processing > 0 || tab.value === 'processing') list.push({ key: 'processing', label: 'Processing' });
  return list;
});

function handleFailure(e: unknown) {
  if (e instanceof ApiError && e.status === 401) {
    stopPolling();
    phase.value = 'login';
    return;
  }
  error.value = e instanceof ApiError ? e.message : 'Something went wrong. Please try again.';
}

/** The screens panel refreshes faster than the lists, so Hide acts on what is really on screen. */
async function refreshScreens() {
  try {
    screens.value = (await adminApi.displayScreens()).screens;
  } catch {
    /* the panel is a convenience; never let it break moderation */
  }
}

async function refresh() {
  if (inFlight) return;
  inFlight = true;
  const forTab = tab.value;
  try {
    const result = await adminApi.listMedia(forTab);
    if (forTab === tab.value) items.value = result.items; // ignore a response for a tab we have left
    counts.value = result.counts;
    now.value = Date.now();
    error.value = '';
    await refreshScreens();
  } catch (e) {
    handleFailure(e);
  } finally {
    inFlight = false;
  }
}

function startPolling() {
  stopPolling();
  timer = setInterval(() => {
    if (document.visibilityState === 'visible') void refresh();
  }, 5000);
  screensTimer = setInterval(() => {
    if (document.visibilityState === 'visible') void refreshScreens();
  }, 2000);
}
function stopPolling() {
  clearInterval(timer);
  timer = undefined;
  clearInterval(screensTimer);
  screensTimer = undefined;
}

async function enter() {
  phase.value = 'ready';
  try {
    const [loadedSettings, loadedTables] = await Promise.all([
      adminApi.getSettings(),
      adminApi.listTables(),
    ]);
    settings.value = loadedSettings;
    syncLoopDraft(loadedSettings);
    syncTables(loadedTables.tables);
  } catch (e) {
    handleFailure(e);
  }
  await refresh();
  startPolling();
}

function selectTab(next: AdminListStatus) {
  if (next === tab.value) return;
  tab.value = next;
  items.value = [];
  void refresh();
}

async function act(item: AdminMediaItem, action: ModerationAction) {
  busy.value = new Set(busy.value).add(item.id);
  try {
    await adminApi.moderate(item.id, action);
    items.value = items.value.filter((i) => i.id !== item.id); // it now belongs to another tab
    await refresh();
  } catch (e) {
    handleFailure(e);
    await refresh(); // the item may have changed elsewhere (another helper); show the truth
  } finally {
    const next = new Set(busy.value);
    next.delete(item.id);
    busy.value = next;
  }
}

async function pin(item: AdminMediaItem) {
  busy.value = new Set(busy.value).add(item.id);
  try {
    await adminApi.pinMedia(item.id);
    await refresh();
  } catch (e) {
    handleFailure(e);
    await refresh();
  } finally {
    const next = new Set(busy.value);
    next.delete(item.id);
    busy.value = next;
  }
}

/** Skip what a venue screen is showing. */
async function nextOnScreen(screen: string) {
  try {
    await adminApi.nextOnScreen(screen);
    await refresh();
  } catch (e) {
    handleFailure(e);
  }
}

/** Take the photo that is on a venue screen off the screen (the screen moves on by itself). */
async function hideOnScreen(screen: AdminDisplayScreen) {
  if (!screen.current) return;
  try {
    await adminApi.moderate(screen.current.id, 'hide');
  } catch (e) {
    handleFailure(e);
  }
  await refresh();
}

async function approveAll() {
  const ids = items.value.map((i) => i.id);
  if (ids.length === 0) return;
  if (!window.confirm(`Approve all ${ids.length} on this page? They will be shown on the big screen.`)) return;
  try {
    await adminApi.bulk(ids, 'approve');
    await refresh();
  } catch (e) {
    handleFailure(e);
  }
}

/* ------------------------------ settings ------------------------------ */
const settingsBusy = ref(false);
const loopDraft = ref<LoopSettingsDraft>({ photoSeconds: 8, featuredEveryN: 4 });
const loopError = ref('');
const loopErrorField = ref<keyof LoopSettingsDraft | null>(null);
const loopStatus = ref('');
const photoSecondsInput = ref<HTMLInputElement | null>(null);
const featuredEveryNInput = ref<HTMLInputElement | null>(null);

function syncLoopDraft(next: AppSettings) {
  loopDraft.value = { photoSeconds: next.photoSeconds, featuredEveryN: next.featuredEveryN };
}

function clearLoopFieldError(field: keyof LoopSettingsDraft) {
  if (loopErrorField.value === field) {
    loopErrorField.value = null;
    loopError.value = '';
  }
  loopStatus.value = '';
}

async function togglePause() {
  if (!settings.value || settingsBusy.value) return;
  settingsBusy.value = true;
  try {
    settings.value = await adminApi.patchSettings({ uploadsPaused: !settings.value.uploadsPaused });
  } catch (e) {
    handleFailure(e);
  } finally {
    settingsBusy.value = false;
  }
}

async function saveLoopSettings() {
  if (!settings.value || settingsBusy.value) return;
  loopError.value = '';
  loopErrorField.value = null;
  loopStatus.value = '';

  const check = validateLoopSettings(loopDraft.value, settings.value);
  if (!check.ok) {
    loopError.value = check.message;
    loopErrorField.value = check.field;
    await nextTick();
    (check.field === 'photoSeconds' ? photoSecondsInput.value : featuredEveryNInput.value)?.focus();
    return;
  }
  if (Object.keys(check.patch).length === 0) {
    loopStatus.value = 'No changes to save.';
    return;
  }

  settingsBusy.value = true;
  try {
    settings.value = await adminApi.patchSettings(check.patch);
    syncLoopDraft(settings.value);
    loopStatus.value = 'Loop settings saved.';
  } catch (e) {
    handleFailure(e);
  } finally {
    settingsBusy.value = false;
  }
}

/* ------------------------------- tables ------------------------------- */
const tables = ref<AdminTable[]>([]);
const tableDrafts = ref<Record<number, string>>({});
const tableBusy = ref<Record<number, boolean>>({});
const tableFeedback = ref<Record<number, { ok: boolean; text: string }>>({});
const newTableCount = ref<number>(10);
const creatingTables = ref(false);
const createTablesFeedback = ref<{ ok: boolean; text: string } | null>(null);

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

const qrModalDialog = ref<HTMLDialogElement | null>(null);
const qrModalTable = ref<AdminTable | null>(null);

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

async function openQrModal(table: AdminTable) {
  qrModalTable.value = table;
  await nextTick();
  qrModalDialog.value?.showModal();
}

function closeQrModal() {
  qrModalDialog.value?.close();
  qrModalTable.value = null;
}

function onQrDialogBackdropClick(event: MouseEvent) {
  if (event.target === qrModalDialog.value) {
    closeQrModal();
  }
}

function syncTables(next: AdminTable[]) {
  tables.value = next;
  tableDrafts.value = Object.fromEntries(next.map((t) => [t.id, t.label]));
  if (next.length > 0 && newTableCount.value === 10) {
    newTableCount.value = 1;
  }
}

async function createNewTables() {
  if (creatingTables.value) return;
  const count = Math.trunc(Number(newTableCount.value));
  if (!Number.isFinite(count) || count < 1 || count > LIMITS.maxTables) {
    createTablesFeedback.value = {
      ok: false,
      text: `Enter a whole number between 1 and ${LIMITS.maxTables}.`,
    };
    return;
  }
  creatingTables.value = true;
  createTablesFeedback.value = null;
  try {
    const result = await adminApi.createTables(count);
    syncTables(result.tables);
    createTablesFeedback.value = {
      ok: true,
      text: `Created ${result.created.length} ${result.created.length === 1 ? 'table' : 'tables'}.`,
    };
  } catch (e) {
    handleFailure(e);
    createTablesFeedback.value = {
      ok: false,
      text: e instanceof ApiError ? e.message : 'Could not create tables.',
    };
  } finally {
    creatingTables.value = false;
  }
}

async function saveTableLabel(table: AdminTable) {
  const nextLabel = (tableDrafts.value[table.id] ?? '').trim();
  if (!nextLabel || nextLabel === table.label || tableBusy.value[table.id]) return;
  tableBusy.value = { ...tableBusy.value, [table.id]: true };
  tableFeedback.value = { ...tableFeedback.value, [table.id]: { ok: true, text: '' } };
  try {
    const updated = await adminApi.renameTable(table.id, nextLabel);
    tables.value = tables.value.map((t) => (t.id === updated.id ? updated : t));
    tableDrafts.value = { ...tableDrafts.value, [updated.id]: updated.label };
    tableFeedback.value = { ...tableFeedback.value, [updated.id]: { ok: true, text: 'Saved' } };
    void refresh();
  } catch (e) {
    handleFailure(e);
    tableFeedback.value = {
      ...tableFeedback.value,
      [table.id]: {
        ok: false,
        text: e instanceof ApiError ? e.message : 'Could not rename table.',
      },
    };
  } finally {
    tableBusy.value = { ...tableBusy.value, [table.id]: false };
  }
}

/* --------------------------- featured media --------------------------- */
const featuredCaption = ref('');
const featuredPasscode = ref('');
const featuredPicker = ref<HTMLInputElement | null>(null);
const {
  items: featuredItems,
  add: addFeatured,
  retry: retryFeatured,
  remove: removeFeatured,
} = useFeaturedUploader(
  () => {
    void refresh();
  },
  () => featuredPasscode.value,
);

function openFeaturedPicker() {
  featuredPicker.value?.click();
}

function onFeaturedPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (files.length === 0) return;
  addFeatured(files, featuredCaption.value);
  featuredCaption.value = '';
}

const featuredPercent = (item: UploadItem) => Math.round(item.progress * 100);

function featuredStatusText(item: UploadItem): string {
  switch (item.status) {
    case 'queued':
      return 'Waiting…';
    case 'preparing':
      return 'Getting ready…';
    case 'uploading':
      return `Uploading… ${featuredPercent(item)}%`;
    case 'finishing':
      return 'Finishing…';
    case 'done':
      return item.resultStatus === 'processing' ? 'Uploaded — processing video' : 'Uploaded — live on screen';
    case 'failed':
      return 'Could not upload';
  }
}

/* ------------------------------- lifecycle ------------------------------ */
onMounted(async () => {
  try {
    const session = await adminApi.session();
    featuredPasscodeRequired.value = Boolean(session.featuredPasscodeRequired);
    if (!session.enabled) phase.value = 'disabled';
    else if (session.authenticated) await enter();
    else phase.value = 'login';
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : 'We could not reach the server.';
    phase.value = 'login';
  }
});
onBeforeUnmount(stopPolling);

const emptyText = computed(
  () =>
    ({
      pending: 'Nothing waiting. New uploads from guests will appear here.',
      approved: 'Nothing approved yet.',
      hidden: 'Nothing hidden.',
      processing: 'No videos are being processed.',
    })[tab.value],
);
</script>

<template>
  <main class="mx-auto min-h-full max-w-5xl px-4 pb-16 pt-6">
    <p v-if="phase === 'checking'" class="text-muted" role="status">Loading…</p>

    <section v-else-if="phase === 'disabled'" class="mx-auto max-w-md rounded-xl border border-line bg-white p-5" role="alert">
      <h1 class="text-xl font-semibold">Admin is not set up</h1>
      <p class="mt-2 text-muted">
        This server has no admin passcode. Set <code>ADMIN_PASSCODE</code> (at least 12 characters) in <code>.env</code>
        and restart it.
      </p>
    </section>

    <section v-else-if="phase === 'login'" class="mx-auto flex max-w-sm flex-col gap-4 pt-10">
      <h1 class="text-2xl font-semibold">Admin</h1>
      <form class="flex flex-col gap-3" @submit.prevent="login">
        <label class="flex flex-col gap-1">
          <span class="text-sm font-medium">Passcode</span>
          <input
            v-model="passcode"
            type="password"
            autocomplete="current-password"
            required
            class="min-h-12 rounded-lg border border-line bg-white px-3 text-lg"
          />
        </label>
        <p v-if="loginError" class="text-sm text-red-700" role="alert">{{ loginError }}</p>
        <p v-else-if="error" class="text-sm text-red-700" role="alert">{{ error }}</p>
        <button
          type="submit"
          class="min-h-12 rounded-lg bg-accent px-4 font-semibold text-white disabled:opacity-50"
          :disabled="loggingIn || passcode === ''"
        >
          Log in
        </button>
      </form>
    </section>

    <template v-else>
      <header class="flex items-center justify-between gap-3">
        <h1 class="text-2xl font-semibold">Moderation</h1>
        <button type="button" class="min-h-11 rounded-lg px-3 text-sm text-muted" @click="logout">Log out</button>
      </header>

      <div v-if="settings" class="mt-4 flex flex-col gap-4">
        <div>
          <button
            type="button"
            class="min-h-12 rounded-lg px-4 font-medium disabled:opacity-50"
            :class="settings.uploadsPaused ? 'bg-amber-500 text-white' : 'border border-line bg-white'"
            :disabled="settingsBusy"
            :aria-pressed="settings.uploadsPaused"
            @click="togglePause"
          >
            {{ settings.uploadsPaused ? 'Uploads paused: tap to resume' : 'Pause uploads' }}
          </button>
        </div>

        <form
          aria-labelledby="loop-settings-heading"
          novalidate
          class="rounded-xl border border-line bg-white p-4"
          @submit.prevent="saveLoopSettings"
        >
          <h2 id="loop-settings-heading" class="text-sm font-semibold text-muted">Display loop settings</h2>
          <div class="mt-3 flex flex-wrap items-end gap-4">
            <div class="flex flex-col gap-1">
              <label for="photo-seconds" class="text-sm font-medium">Photo seconds</label>
              <input
                id="photo-seconds"
                ref="photoSecondsInput"
                v-model.number="loopDraft.photoSeconds"
                name="photoSeconds"
                type="number"
                inputmode="numeric"
                :min="LIMITS.photoSecondsMin"
                :max="LIMITS.photoSecondsMax"
                step="1"
                :aria-invalid="loopErrorField === 'photoSeconds' ? 'true' : 'false'"
                :aria-describedby="loopErrorField === 'photoSeconds' ? 'photo-seconds-hint loop-error' : 'photo-seconds-hint'"
                class="min-h-11 w-28 rounded-lg border border-line bg-white px-3 text-base"
                @input="clearLoopFieldError('photoSeconds')"
              />
              <span id="photo-seconds-hint" class="text-xs text-muted">
                {{ LIMITS.photoSecondsMin }}–{{ LIMITS.photoSecondsMax }} s per photo
              </span>
            </div>

            <div class="flex flex-col gap-1">
              <label for="featured-every-n" class="text-sm font-medium">Featured every N</label>
              <input
                id="featured-every-n"
                ref="featuredEveryNInput"
                v-model.number="loopDraft.featuredEveryN"
                name="featuredEveryN"
                type="number"
                inputmode="numeric"
                :min="LIMITS.featuredEveryNMin"
                :max="LIMITS.featuredEveryNMax"
                step="1"
                :aria-invalid="loopErrorField === 'featuredEveryN' ? 'true' : 'false'"
                :aria-describedby="loopErrorField === 'featuredEveryN' ? 'featured-every-n-hint loop-error' : 'featured-every-n-hint'"
                class="min-h-11 w-28 rounded-lg border border-line bg-white px-3 text-base"
                @input="clearLoopFieldError('featuredEveryN')"
              />
              <span id="featured-every-n-hint" class="text-xs text-muted">
                1 featured per {{ LIMITS.featuredEveryNMin }}–{{ LIMITS.featuredEveryNMax }} guest items
              </span>
            </div>

            <button
              type="submit"
              class="min-h-11 rounded-lg bg-accent px-4 font-semibold text-white disabled:opacity-50"
              :disabled="settingsBusy"
            >
              Save loop
            </button>
          </div>
          <p v-if="loopError" id="loop-error" class="mt-2 text-sm text-red-700" role="alert">{{ loopError }}</p>
          <p v-else-if="loopStatus" class="mt-2 text-sm text-muted" role="status">{{ loopStatus }}</p>
        </form>
      </div>

      <section class="mt-4 rounded-xl border border-line bg-white p-4" aria-label="Featured media">
        <h2 class="text-sm font-semibold text-muted">Our photos &amp; videos (featured)</h2>
        <p class="mt-1 text-sm text-muted">
          Appears on the big screen right away, mixed in with guest uploads. You can select multiple files at once.
        </p>
        <div class="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
          <div v-if="featuredPasscodeRequired" class="flex flex-col gap-1 sm:w-56">
            <label for="featured-passcode" class="text-sm font-medium">Featured passcode</label>
            <input
              id="featured-passcode"
              v-model="featuredPasscode"
              type="password"
              autocomplete="off"
              placeholder="Passcode to upload"
              class="min-h-11 rounded-lg border border-line bg-white px-3 text-base"
            />
          </div>
          <div class="flex flex-1 flex-col gap-1">
            <label for="featured-caption" class="text-sm font-medium">Caption (optional)</label>
            <input
              id="featured-caption"
              v-model="featuredCaption"
              name="caption"
              type="text"
              :maxlength="LIMITS.maxCaptionLength"
              placeholder="Optional caption shown on the screen"
              class="min-h-11 rounded-lg border border-line bg-white px-3 text-base"
            />
          </div>
          <button
            type="button"
            class="min-h-11 shrink-0 rounded-lg bg-accent px-4 font-semibold text-white disabled:opacity-50"
            :disabled="featuredPasscodeRequired && !featuredPasscode.trim()"
            @click="openFeaturedPicker"
          >
            Add featured media
          </button>
          <input
            ref="featuredPicker"
            type="file"
            class="hidden"
            multiple
            accept="image/*,video/*"
            @change="onFeaturedPicked"
          />
        </div>

        <div v-if="featuredItems.length > 0" class="mt-3 flex flex-col gap-2" role="list">
          <div
            v-for="item in featuredItems"
            :key="item.id"
            role="listitem"
            class="flex items-center gap-3 rounded-lg border border-line p-2"
          >
            <div class="h-12 w-12 shrink-0 overflow-hidden rounded bg-paper">
              <img v-if="item.previewUrl" :src="item.previewUrl" alt="" class="h-full w-full object-cover" />
              <span v-else class="flex h-full w-full items-center justify-center text-xs text-muted">
                {{ item.kind === 'video' ? 'Video' : '' }}
              </span>
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium">{{ item.name }}</p>
              <p class="text-xs text-muted">{{ featuredStatusText(item) }}</p>
              <progress
                v-if="item.status === 'uploading'"
                :value="featuredPercent(item)"
                max="100"
                :aria-label="`Uploading ${item.name}`"
                class="mt-1 h-2 w-full accent-accent"
              />
              <p v-if="item.error" class="mt-1 text-xs text-red-700" role="alert">{{ item.error.message }}</p>
            </div>
            <div class="flex shrink-0 gap-1">
              <button
                v-if="item.status === 'failed' && item.error?.retryable"
                type="button"
                class="min-h-11 rounded-lg border border-line px-3 text-sm font-medium"
                @click="retryFeatured(item.id)"
              >
                Try again
              </button>
              <button
                v-if="item.status === 'failed' || item.status === 'done'"
                type="button"
                class="min-h-11 rounded-lg px-3 text-sm text-muted"
                @click="removeFeatured(item.id)"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      </section>

      <details :open="tables.length === 0" class="mt-4 rounded-xl border border-line bg-white p-4">
        <summary class="cursor-pointer text-sm font-semibold text-muted">
          Tables &amp; QR codes ({{ tables.length }}) — create tables, rename, and print cards
        </summary>
        <p class="mt-2 text-xs text-muted">
          Enter how many tables to add, rename them anytime (printed QR codes stay the same), and print sheets straight from this page.
        </p>

        <form class="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-line bg-paper/40 p-3" @submit.prevent="createNewTables">
          <label class="flex flex-col gap-1 text-xs text-muted">
            <span>Number of tables to add</span>
            <input
              v-model.number="newTableCount"
              type="number"
              min="1"
              :max="LIMITS.maxTables"
              required
              class="min-h-10 w-36 rounded-lg border border-line bg-white px-3 text-sm text-ink"
            />
          </label>
          <button
            type="submit"
            class="min-h-10 rounded-lg bg-accent px-4 text-sm font-semibold text-white disabled:opacity-50"
            :disabled="creatingTables"
          >
            {{ creatingTables ? 'Creating…' : 'Create tables' }}
          </button>
          <span
            v-if="createTablesFeedback?.text"
            class="text-xs font-medium"
            :class="createTablesFeedback.ok ? 'text-accent' : 'text-red-700'"
            role="status"
          >
            {{ createTablesFeedback.text }}
          </span>
        </form>

        <div v-if="tables.length > 0" class="mt-3 rounded-lg border border-line p-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold">Print QR cards</h3>
              <p class="text-xs text-muted">
                Opens a print-ready sheet for <code>{{ tableShareUrl('…') }}</code> (use your browser's Print or Save as PDF).
              </p>
            </div>
            <a
              :href="allQrCardsUrl"
              target="_blank"
              rel="noopener"
              class="inline-flex min-h-10 items-center justify-center rounded-lg bg-ink px-4 text-sm font-semibold text-white"
            >
              Print all QR cards ({{ tables.length }})
            </a>
          </div>

          <div class="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label class="flex flex-col gap-1 text-xs text-muted">
              <span>Paper</span>
              <select v-model="qrPrint.paper" class="min-h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink">
                <option value="a4">A4</option>
                <option value="letter">US Letter</option>
              </select>
            </label>
            <label class="flex flex-col gap-1 text-xs text-muted">
              <span>Cards per sheet</span>
              <select v-model="qrPrint.layout" class="min-h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink">
                <option value="4up">4 per sheet (2×2)</option>
                <option value="2up">2 per sheet</option>
                <option value="1up">1 per sheet (large)</option>
              </select>
            </label>
            <label class="flex flex-col gap-1 text-xs text-muted">
              <span>Card title (optional)</span>
              <input
                v-model="qrPrint.title"
                type="text"
                maxlength="80"
                placeholder="Share Your Moments"
                class="min-h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink"
              />
            </label>
            <label class="flex flex-col gap-1 text-xs text-muted">
              <span>Subtitle (optional)</span>
              <input
                v-model="qrPrint.subtitle"
                type="text"
                maxlength="140"
                placeholder="Scan to add photos & 10s videos"
                class="min-h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink"
              />
            </label>
          </div>

          <details class="mt-2">
            <summary class="cursor-pointer text-xs font-medium text-muted">
              Optional: include Venue Wi-Fi QR on cards
            </summary>
            <div class="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label class="flex flex-col gap-1 text-xs text-muted">
                <span>Wi-Fi network name (SSID)</span>
                <input
                  v-model="qrPrint.wifiSsid"
                  type="text"
                  maxlength="64"
                  placeholder="Wedding-Guest-WiFi"
                  class="min-h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink"
                />
              </label>
              <label class="flex flex-col gap-1 text-xs text-muted">
                <span>Wi-Fi password</span>
                <input
                  v-model="qrPrint.wifiPassword"
                  type="text"
                  maxlength="128"
                  :disabled="qrPrint.wifiSecurity === 'nopass'"
                  placeholder="Optional if open"
                  class="min-h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink disabled:opacity-50"
                />
              </label>
              <label class="flex flex-col gap-1 text-xs text-muted">
                <span>Security</span>
                <select v-model="qrPrint.wifiSecurity" class="min-h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink">
                  <option value="WPA">WPA / WPA2 / WPA3</option>
                  <option value="WEP">WEP</option>
                  <option value="nopass">Open (no password)</option>
                </select>
              </label>
            </div>
          </details>
        </div>

        <ul v-if="tables.length > 0" class="mt-3 flex flex-col gap-2">
          <li
            v-for="t in tables"
            :key="t.id"
            class="flex flex-col gap-2 rounded-lg border border-line p-2 sm:flex-row sm:items-center"
          >
            <div class="min-w-0 sm:w-36">
              <code class="text-xs font-semibold text-muted">/t/{{ t.code }}</code>
            </div>
            <form class="flex flex-1 items-center gap-2" @submit.prevent="saveTableLabel(t)">
              <input
                v-model="tableDrafts[t.id]"
                type="text"
                :maxlength="LIMITS.maxTableLabelLength"
                :aria-label="`Name for ${t.code}`"
                class="min-h-10 flex-1 rounded-lg border border-line bg-white px-3 text-sm"
              />
              <button
                type="submit"
                class="min-h-10 rounded-lg border border-line px-3 text-sm font-medium disabled:opacity-40"
                :disabled="tableBusy[t.id] || !(tableDrafts[t.id] ?? '').trim() || (tableDrafts[t.id] ?? '').trim() === t.label"
              >
                Save
              </button>
            </form>
            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                class="min-h-10 rounded-lg border border-line px-3 text-sm font-medium"
                @click="openQrModal(t)"
              >
                Show QR
              </button>
              <a
                :href="singleQrCardUrl(t.id)"
                target="_blank"
                rel="noopener"
                class="inline-flex min-h-10 items-center rounded-lg border border-line px-3 text-sm font-medium"
              >
                Print
              </a>
            </div>
            <span
              v-if="tableFeedback[t.id]?.text"
              class="text-xs"
              :class="tableFeedback[t.id]?.ok ? 'text-accent' : 'text-red-700'"
            >
              {{ tableFeedback[t.id]?.text }}
            </span>
          </li>
        </ul>
      </details>

      <dialog
        ref="qrModalDialog"
        class="m-auto w-[min(92vw,24rem)] rounded-2xl border border-line bg-white p-5 text-ink shadow-xl backdrop:bg-black/50"
        @click="onQrDialogBackdropClick"
        @close="qrModalTable = null"
      >
        <div v-if="qrModalTable" class="flex flex-col items-center text-center">
          <h2 class="text-lg font-semibold">{{ qrModalTable.label }}</h2>
          <p class="mt-1 break-all text-xs text-muted">{{ tableShareUrl(qrModalTable.code) }}</p>
          <img
            :src="tableQrSvgUrl(qrModalTable.id)"
            :alt="`QR code for ${qrModalTable.label}`"
            class="mt-4 h-64 w-64 rounded-lg border border-line bg-white p-2"
          />
          <div class="mt-4 flex w-full flex-wrap justify-center gap-2">
            <a
              :href="singleQrCardUrl(qrModalTable.id)"
              target="_blank"
              rel="noopener"
              class="inline-flex min-h-11 items-center justify-center rounded-lg bg-ink px-4 text-sm font-semibold text-white"
            >
              Print card
            </a>
            <a
              :href="tableQrSvgUrl(qrModalTable.id, true)"
              class="inline-flex min-h-11 items-center justify-center rounded-lg border border-line px-4 text-sm font-medium"
            >
              Download SVG
            </a>
            <button
              type="button"
              class="min-h-11 rounded-lg border border-line px-4 text-sm font-medium"
              @click="closeQrModal"
            >
              Close
            </button>
          </div>
        </div>
      </dialog>

      <section v-if="screens.length > 0" class="mt-4 rounded-xl border border-line bg-white p-3" aria-label="Venue screens">
        <h2 class="text-sm font-semibold text-muted">On the big screen now</h2>
        <ul class="mt-2 flex flex-col gap-3">
          <li v-for="s in screens" :key="s.screen" class="flex items-center gap-3" :data-screen="s.screen">
            <img
              v-if="s.current && mediaPreviewUrl(s.current)"
              :src="mediaPreviewUrl(s.current)!"
              alt=""
              class="h-16 w-16 shrink-0 rounded-lg object-cover"
            />
            <div v-else class="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-paper text-xs text-muted">
              {{ s.current ? 'Video' : 'Empty' }}
            </div>
            <div class="min-w-0 flex-1">
              <p class="font-medium">Screen {{ s.screen }}</p>
              <p class="truncate text-sm text-muted">{{ s.current?.tableLabel ?? (s.current ? 'Ours' : 'Nothing yet') }}</p>
            </div>
            <button
              type="button"
              class="min-h-12 rounded-lg border border-line px-3 font-medium"
              @click="nextOnScreen(s.screen)"
            >
              Next
            </button>
            <button
              v-if="s.current"
              type="button"
              class="min-h-12 rounded-lg border border-line px-3 font-medium"
              @click="hideOnScreen(s)"
            >
              Hide
            </button>
          </li>
        </ul>
      </section>

      <div class="mt-5 flex flex-wrap items-center gap-2" role="tablist">
        <button
          v-for="t in tabs"
          :key="t.key"
          type="button"
          role="tab"
          :aria-selected="tab === t.key"
          class="min-h-11 rounded-full px-4 font-medium"
          :class="tab === t.key ? 'bg-ink text-white' : 'border border-line bg-white'"
          @click="selectTab(t.key)"
        >
          {{ t.label }} ({{ counts[t.key] }})
        </button>
        <button
          v-if="tab === 'pending' && items.length > 0"
          type="button"
          class="ml-auto min-h-11 rounded-lg bg-accent px-4 font-semibold text-white"
          @click="approveAll"
        >
          Approve all ({{ items.length }})
        </button>
      </div>

      <p v-if="tab === 'pending'" class="mt-3 text-sm text-muted">
        Approve puts a photo on the big screen. Hide keeps it off the screen but saved.
      </p>
      <p v-else-if="tab === 'approved'" class="mt-3 text-sm text-muted">
        Hide takes a photo off the screen but keeps it, in case you change your mind.
      </p>
      <p v-else-if="tab === 'hidden'" class="mt-3 text-sm text-muted">
        Hidden photos stay saved (nothing is deleted). Approve brings one back.
      </p>

      <p v-if="error" class="mt-4 rounded-lg bg-white p-3 text-sm text-red-700" role="alert">{{ error }}</p>

      <p v-if="items.length === 0" class="mt-8 text-center text-muted">{{ emptyText }}</p>
      <ul v-else class="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        <MediaCard
          v-for="item in items"
          :key="item.id"
          :item="item"
          :busy="busy.has(item.id)"
          :now="now"
          @approve="act(item, 'approve')"
          @hide="act(item, 'hide')"
          @pin="pin(item)"
        />
      </ul>
    </template>
  </main>
</template>
