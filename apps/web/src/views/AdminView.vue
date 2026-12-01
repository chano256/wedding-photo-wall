<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  MEDIA_STATUSES,
  type AdminDisplayScreen,
  type AdminListStatus,
  type AdminMediaItem,
  type AppSettings,
  type MediaStatus,
  type ModerationAction,
} from '@wedding/shared';
import MediaCard from '../components/MediaCard.vue';
import { adminApi } from '../lib/admin-api';
import { ApiError } from '../lib/errors';

type Phase = 'checking' | 'disabled' | 'login' | 'ready';
const phase = ref<Phase>('checking');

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
  // Videos wait here until they have been processed (a later phase); only show the tab if there are any.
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
    settings.value = await adminApi.getSettings();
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

/* ------------------------------- lifecycle ------------------------------ */
onMounted(async () => {
  try {
    const session = await adminApi.session();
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

      <div v-if="settings" class="mt-4">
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

      <section v-if="screens.length > 0" class="mt-4 rounded-xl border border-line bg-white p-3" aria-label="Venue screens">
        <h2 class="text-sm font-semibold text-muted">On the big screen now</h2>
        <ul class="mt-2 flex flex-col gap-3">
          <li v-for="s in screens" :key="s.screen" class="flex items-center gap-3" :data-screen="s.screen">
            <img
              v-if="s.current && s.current.kind === 'photo'"
              :src="s.current.url"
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
        />
      </ul>
    </template>
  </main>
</template>
