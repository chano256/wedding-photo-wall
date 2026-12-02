<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  LIMITS,
  MEDIA_STATUSES,
  type AdminDisplayScreen,
  type AdminListStatus,
  type AdminMediaItem,
  type AdminSessionUser,
  type AdminTable,
  type AdminUser,
  type AppSettings,
  type MediaStatus,
  type ModerationAction,
  type SettingsPatch,
  type UserCreate,
  type UserUpdate,
} from '@wedding/shared';
import MediaCard from '../components/MediaCard.vue';
import AdminLiveScreens from '../components/admin/AdminLiveScreens.vue';
import AdminLogin from '../components/admin/AdminLogin.vue';
import ConfirmDialog from '../components/admin/ConfirmDialog.vue';
import FeaturedPanel from '../components/admin/FeaturedPanel.vue';
import LoopSettingsPanel from '../components/admin/LoopSettingsPanel.vue';
import MediaLightbox from '../components/admin/MediaLightbox.vue';
import TablesQrPanel from '../components/admin/TablesQrPanel.vue';
import UsersPanel from '../components/admin/UsersPanel.vue';
import { useFeaturedUploader } from '../composables/useFeaturedUploader';
import { adminApi } from '../lib/admin-api';
import { ApiError } from '../lib/errors';

type Phase = 'checking' | 'disabled' | 'login' | 'ready';
type WorkspaceSection = 'moderate' | 'featured' | 'tables' | 'users' | 'settings';
type StudioTheme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'wedding-admin-theme';

function loadStoredTheme(): StudioTheme {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

const theme = ref<StudioTheme>(loadStoredTheme());
function toggleTheme() {
  theme.value = theme.value === 'light' ? 'dark' : 'light';
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme.value);
  } catch {
    /* ignore storage errors in private mode */
  }
}

const phase = ref<Phase>('checking');
const currentUser = ref<AdminSessionUser | null>(null);
const isSuper = computed(() => currentUser.value?.role === 'super');
const section = ref<WorkspaceSection>('moderate');
const featuredPasscodeRequired = ref(false);

/* ------------------------------- login ------------------------------- */
const loginError = ref('');
const loggingIn = ref(false);

function resetSessionState() {
  stopPolling();
  inspectId.value = null;
  confirmApproveOpen.value = false;
  currentUser.value = null;
  section.value = 'moderate';
  tables.value = [];
  users.value = [];
}

async function login(payload: { username: string; passcode: string }) {
  loginError.value = '';
  loggingIn.value = true;
  try {
    const res = await adminApi.login(payload.passcode, payload.username);
    currentUser.value = res.user ?? (await adminApi.session()).user ?? null;
    await enter();
  } catch (e) {
    loginError.value = e instanceof ApiError ? e.message : 'Something went wrong. Please try again.';
  } finally {
    loggingIn.value = false;
  }
}

async function logout() {
  resetSessionState();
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
  if (counts.value.processing > 0 || tab.value === 'processing') {
    list.push({ key: 'processing', label: 'Processing' });
  }
  return list;
});

function handleFailure(e: unknown) {
  if (e instanceof ApiError && e.status === 401) {
    resetSessionState();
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
    if (forTab === tab.value) items.value = result.items;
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
  section.value = 'moderate';
  try {
    if (isSuper.value) {
      const [loadedSettings, loadedTables, loadedUsers] = await Promise.all([
        adminApi.getSettings(),
        adminApi.listTables(),
        adminApi.listUsers(),
      ]);
      settings.value = loadedSettings;
      tables.value = loadedTables.tables;
      users.value = loadedUsers.users;
    } else {
      settings.value = await adminApi.getSettings();
    }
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
  inspectId.value = null;
  void refresh();
}

/* ------------------------------ lightbox ------------------------------ */
const inspectId = ref<string | null>(null);
const inspectedIndex = computed(() =>
  inspectId.value ? items.value.findIndex((i) => i.id === inspectId.value) : -1,
);
const inspectedItem = computed(() =>
  inspectedIndex.value >= 0 ? items.value[inspectedIndex.value]! : null,
);

function stepLightbox(delta: -1 | 1) {
  const nextIdx = inspectedIndex.value + delta;
  const target = items.value[nextIdx];
  if (target) inspectId.value = target.id;
}

function advanceInspectAfterRemoval(removedId: string) {
  if (inspectId.value !== removedId) return;
  const idx = items.value.findIndex((i) => i.id === removedId);
  const next = items.value[idx + 1] ?? items.value[idx - 1] ?? null;
  inspectId.value = next?.id ?? null;
}

async function act(item: AdminMediaItem, action: ModerationAction) {
  busy.value = new Set(busy.value).add(item.id);
  try {
    await adminApi.moderate(item.id, action);
    advanceInspectAfterRemoval(item.id);
    items.value = items.value.filter((i) => i.id !== item.id);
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

async function nextOnScreen(screen: string) {
  try {
    await adminApi.nextOnScreen(screen);
    await refresh();
  } catch (e) {
    handleFailure(e);
  }
}

async function hideOnScreen(screen: AdminDisplayScreen) {
  if (!screen.current) return;
  try {
    await adminApi.moderate(screen.current.id, 'hide');
  } catch (e) {
    handleFailure(e);
  }
  await refresh();
}

const confirmApproveOpen = ref(false);
function requestApproveAll() {
  if (items.value.length === 0) return;
  confirmApproveOpen.value = true;
}

async function confirmApproveAll() {
  confirmApproveOpen.value = false;
  const ids = items.value.map((i) => i.id);
  if (ids.length === 0) return;
  try {
    await adminApi.bulk(ids, 'approve');
    inspectId.value = null;
    await refresh();
  } catch (e) {
    handleFailure(e);
  }
}

/* ------------------------------ settings ------------------------------ */
const settingsBusy = ref(false);
const loopSaveStatus = ref('');

async function togglePause() {
  if (!settings.value || settingsBusy.value || !isSuper.value) return;
  settingsBusy.value = true;
  try {
    settings.value = await adminApi.patchSettings({ uploadsPaused: !settings.value.uploadsPaused });
  } catch (e) {
    handleFailure(e);
  } finally {
    settingsBusy.value = false;
  }
}

async function saveLoopSettings(patch: SettingsPatch) {
  if (!settings.value || settingsBusy.value || !isSuper.value) return;
  settingsBusy.value = true;
  loopSaveStatus.value = '';
  try {
    settings.value = await adminApi.patchSettings(patch);
    loopSaveStatus.value = 'Loop settings saved.';
  } catch (e) {
    handleFailure(e);
  } finally {
    settingsBusy.value = false;
  }
}

/* ------------------------------- tables ------------------------------- */
const tables = ref<AdminTable[]>([]);
const tableBusy = ref<Record<number, boolean>>({});
const tableFeedback = ref<Record<number, { ok: boolean; text: string }>>({});
const creatingTables = ref(false);
const createTablesFeedback = ref<{ ok: boolean; text: string } | null>(null);

async function createNewTables(rawCount: number) {
  if (creatingTables.value || !isSuper.value) return;
  const count = Math.trunc(Number(rawCount));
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
    tables.value = result.tables;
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

async function renameTable(table: AdminTable, nextLabel: string) {
  if (!nextLabel || nextLabel === table.label || tableBusy.value[table.id] || !isSuper.value) return;
  tableBusy.value = { ...tableBusy.value, [table.id]: true };
  tableFeedback.value = { ...tableFeedback.value, [table.id]: { ok: true, text: '' } };
  try {
    const updated = await adminApi.renameTable(table.id, nextLabel);
    tables.value = tables.value.map((t) => (t.id === updated.id ? updated : t));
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

/* -------------------------------- users -------------------------------- */
const users = ref<AdminUser[]>([]);
const usersBusy = ref(false);
const usersError = ref('');

async function createModerator(body: UserCreate) {
  if (usersBusy.value || !isSuper.value) return;
  usersBusy.value = true;
  usersError.value = '';
  try {
    const created = await adminApi.createUser(body);
    users.value = [created, ...users.value];
  } catch (e) {
    handleFailure(e);
    usersError.value = e instanceof ApiError ? e.message : 'Could not create moderator.';
  } finally {
    usersBusy.value = false;
  }
}

async function updateModerator(id: number, patch: UserUpdate) {
  if (usersBusy.value || !isSuper.value) return;
  usersBusy.value = true;
  usersError.value = '';
  try {
    const updated = await adminApi.updateUser(id, patch);
    users.value = users.value.map((u) => (u.id === updated.id ? updated : u));
  } catch (e) {
    handleFailure(e);
    usersError.value = e instanceof ApiError ? e.message : 'Could not update moderator.';
  } finally {
    usersBusy.value = false;
  }
}

/* --------------------------- featured media --------------------------- */
const activeFeaturedPasscode = ref('');
const {
  items: featuredItems,
  add: addFeatured,
  retry: retryFeatured,
  remove: removeFeatured,
} = useFeaturedUploader(
  () => {
    void refresh();
  },
  () => activeFeaturedPasscode.value,
);

function onAddFeatured(files: File[], caption: string, passcode: string) {
  activeFeaturedPasscode.value = passcode;
  addFeatured(files, caption);
}

/* ------------------------------- lifecycle ------------------------------ */
onMounted(async () => {
  try {
    const session = await adminApi.session();
    featuredPasscodeRequired.value = Boolean(session.featuredPasscodeRequired);
    if (!session.enabled) phase.value = 'disabled';
    else if (session.authenticated) {
      currentUser.value = session.user ?? null;
      await enter();
    } else phase.value = 'login';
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

const workspaceTabs: { key: WorkspaceSection; label: string }[] = [
  { key: 'moderate', label: 'Moderate' },
  { key: 'featured', label: 'Featured' },
  { key: 'tables', label: 'Tables & QR' },
  { key: 'users', label: 'Users' },
  { key: 'settings', label: 'Settings' },
];
</script>

<template>
  <div class="admin-studio min-h-full" :data-theme="theme">
    <div v-if="phase === 'checking'" class="flex min-h-full items-center justify-center p-6">
      <p class="text-sm font-medium text-[var(--adm-muted)]" role="status">Loading…</p>
    </div>

    <AdminLogin
      v-else-if="phase === 'disabled' || phase === 'login'"
      :phase="phase"
      :logging-in="loggingIn"
      :error="loginError || error"
      @submit="login"
    />

    <template v-else>
      <header class="sticky top-0 z-30 border-b border-[var(--adm-border)] bg-[var(--adm-surface)]/92 backdrop-blur-md">
        <div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div class="flex items-center gap-2.5">
            <h1 class="text-lg font-semibold tracking-tight sm:text-xl">Moderation</h1>
            <span
              v-if="counts.pending > 0"
              class="rounded-full bg-[var(--adm-approve)]/15 px-2.5 py-0.5 text-xs font-semibold text-[var(--adm-approve)] tabular-nums"
            >
              {{ counts.pending }} waiting
            </span>
            <span
              v-if="currentUser"
              class="rounded-full border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-2.5 py-0.5 text-xs font-medium text-[var(--adm-muted)]"
            >
              {{ currentUser.displayName }}
            </span>
          </div>

          <div class="flex items-center gap-2">
            <button
              v-if="isSuper && settings"
              type="button"
              class="min-h-10 rounded-xl px-3 text-xs font-semibold transition disabled:opacity-50 sm:text-sm"
              :class="
                settings.uploadsPaused
                  ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                  : 'border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] text-[var(--adm-ink)] hover:opacity-85'
              "
              :disabled="settingsBusy"
              :aria-pressed="settings.uploadsPaused"
              @click="togglePause"
            >
              {{ settings.uploadsPaused ? 'Uploads paused · Resume' : 'Pause uploads' }}
            </button>
            <span
              v-else-if="settings?.uploadsPaused"
              class="rounded-xl bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-600"
            >
              Uploads paused
            </span>

            <button
              type="button"
              class="flex min-h-10 min-w-10 items-center justify-center rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-2.5 text-xs font-medium text-[var(--adm-muted)] transition hover:bg-[var(--adm-surface-alt)] hover:text-[var(--adm-ink)]"
              :aria-label="theme === 'dark' ? 'Switch to light mode' : 'Switch to venue dark mode'"
              :title="theme === 'dark' ? 'Light studio mode' : 'Venue dark mode'"
              @click="toggleTheme"
            >
              <svg
                v-if="theme === 'dark'"
                viewBox="0 0 24 24"
                class="h-4 w-4"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="4" />
                <path stroke-linecap="round" d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41" />
              </svg>
              <svg
                v-else
                viewBox="0 0 24 24"
                class="h-4 w-4"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
              </svg>
            </button>

            <button
              type="button"
              class="min-h-10 rounded-xl px-3 text-xs font-medium text-[var(--adm-muted)] transition hover:bg-[var(--adm-surface-alt)] hover:text-[var(--adm-ink)] sm:text-sm"
              @click="logout"
            >
              Log out
            </button>
          </div>
        </div>

        <nav v-if="isSuper" aria-label="Admin sections" class="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 pb-2.5">
          <button
            v-for="w in workspaceTabs"
            :key="w.key"
            type="button"
            class="min-h-9 shrink-0 rounded-lg px-3.5 text-sm font-medium transition"
            :class="
              section === w.key
                ? 'bg-[var(--adm-accent)] text-[var(--adm-accent-ink)]'
                : 'text-[var(--adm-muted)] hover:bg-[var(--adm-surface-alt)] hover:text-[var(--adm-ink)]'
            "
            :aria-current="section === w.key ? 'page' : undefined"
            @click="section = w.key"
          >
            {{ w.label }}
            <span v-if="w.key === 'tables' && tables.length > 0" class="ml-1 opacity-70 tabular-nums">
              ({{ tables.length }})
            </span>
            <span v-else-if="w.key === 'users' && users.length > 0" class="ml-1 opacity-70 tabular-nums">
              ({{ users.length }})
            </span>
          </button>
        </nav>
      </header>

      <main class="mx-auto flex max-w-6xl flex-col gap-5 px-4 pb-16 pt-5">
        <p
          v-if="error"
          class="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm font-medium text-red-600"
          role="alert"
        >
          {{ error }}
        </p>

        <template v-if="section === 'moderate'">
          <AdminLiveScreens :screens="screens" @next="nextOnScreen" @hide="hideOnScreen" />

          <div class="flex flex-wrap items-center gap-2" role="tablist" aria-label="Moderation queues">
            <button
              v-for="t in tabs"
              :key="t.key"
              type="button"
              role="tab"
              :aria-selected="tab === t.key"
              class="min-h-11 rounded-full px-4 text-sm font-semibold transition tabular-nums"
              :class="
                tab === t.key
                  ? 'bg-[var(--adm-accent)] text-[var(--adm-accent-ink)] shadow-xs'
                  : 'border border-[var(--adm-border)] bg-[var(--adm-surface)] text-[var(--adm-ink)] hover:bg-[var(--adm-surface-alt)]'
              "
              @click="selectTab(t.key)"
            >
              {{ t.label }} ({{ counts[t.key] }})
            </button>

            <button
              v-if="tab === 'pending' && items.length > 0"
              type="button"
              class="ml-auto min-h-11 rounded-xl bg-[var(--adm-approve)] px-4 text-sm font-semibold text-white transition hover:bg-[var(--adm-approve-hover)]"
              @click="requestApproveAll"
            >
              Approve all ({{ items.length }})
            </button>
          </div>

          <p v-if="tab === 'pending'" class="text-xs text-[var(--adm-muted)] sm:text-sm">
            Approve puts a photo on the big screen. Hide keeps it off the screen but saved. Tap any card to preview full size.
          </p>
          <p v-else-if="tab === 'approved'" class="text-xs text-[var(--adm-muted)] sm:text-sm">
            Hide takes a photo off the screen but keeps it, in case you change your mind.
          </p>
          <p v-else-if="tab === 'hidden'" class="text-xs text-[var(--adm-muted)] sm:text-sm">
            Hidden photos stay saved (nothing is ever removed). Approve brings one back.
          </p>

          <div
            v-if="items.length === 0"
            class="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--adm-border)] bg-[var(--adm-surface)] px-6 py-14 text-center"
          >
            <p class="text-sm font-medium text-[var(--adm-muted)]">{{ emptyText }}</p>
          </div>

          <ul v-else class="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4">
            <MediaCard
              v-for="item in items"
              :key="item.id"
              :item="item"
              :busy="busy.has(item.id)"
              :now="now"
              @approve="act(item, 'approve')"
              @hide="act(item, 'hide')"
              @pin="pin(item)"
              @inspect="inspectId = item.id"
            />
          </ul>

          <MediaLightbox
            :item="inspectedItem"
            :busy="inspectedItem ? busy.has(inspectedItem.id) : false"
            :now="now"
            :has-prev="inspectedIndex > 0"
            :has-next="inspectedIndex >= 0 && inspectedIndex < items.length - 1"
            @close="inspectId = null"
            @prev="stepLightbox(-1)"
            @next="stepLightbox(1)"
            @approve="(item) => act(item, 'approve')"
            @hide="(item) => act(item, 'hide')"
            @pin="pin"
          />

          <ConfirmDialog
            :open="confirmApproveOpen"
            :title="`Approve all ${items.length} pending items?`"
            description="Every item on this page will enter the live display loop right away."
            confirm-label="Yes, approve all"
            @confirm="confirmApproveAll"
            @cancel="confirmApproveOpen = false"
          />
        </template>

        <FeaturedPanel
          v-else-if="section === 'featured' && isSuper"
          :passcode-required="featuredPasscodeRequired"
          :items="featuredItems"
          @add="onAddFeatured"
          @retry="retryFeatured"
          @remove="removeFeatured"
        />

        <TablesQrPanel
          v-else-if="section === 'tables' && isSuper"
          :tables="tables"
          :creating-tables="creatingTables"
          :create-feedback="createTablesFeedback"
          :table-busy="tableBusy"
          :table-feedback="tableFeedback"
          @create="createNewTables"
          @rename="renameTable"
        />

        <UsersPanel
          v-else-if="section === 'users' && isSuper"
          :users="users"
          :busy="usersBusy"
          :error="usersError"
          @create="createModerator"
          @update="updateModerator"
        />

        <LoopSettingsPanel
          v-else-if="section === 'settings' && isSuper && settings"
          :settings="settings"
          :busy="settingsBusy"
          :save-status="loopSaveStatus"
          @toggle-pause="togglePause"
          @save-loop="saveLoopSettings"
          @clear-status="loopSaveStatus = ''"
        />
      </main>
    </template>
  </div>
</template>
