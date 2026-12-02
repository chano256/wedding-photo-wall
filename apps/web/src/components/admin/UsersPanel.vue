<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { LIMITS, type AdminUser, type UserCreate, type UserUpdate } from '@wedding/shared';

defineProps<{
  users: AdminUser[];
  busy: boolean;
  error: string;
}>();

const emit = defineEmits<{
  create: [body: UserCreate];
  update: [id: number, patch: UserUpdate];
}>();

const displayName = ref('');
const username = ref('');
const passcode = ref('');
const usernameEdited = ref(false);
const copied = ref(false);
const createdBanner = ref<{ displayName: string; username: string; passcode: string } | null>(null);

const editingId = ref<number | null>(null);
const resetPasscode = ref('');

let copyTimer: ReturnType<typeof setTimeout> | undefined;

function slugifyName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, LIMITS.maxUsernameLength);
}

function onDisplayNameInput() {
  if (!usernameEdited.value) {
    username.value = slugifyName(displayName.value);
  }
}

function generatePasscode() {
  const words = ['bride', 'groom', 'toast', 'dance', 'spark', 'rings', 'bloom', 'music'];
  const bytes = new Uint32Array(2);
  crypto.getRandomValues(bytes);
  const word = words[bytes[0]! % words.length]!;
  const num = String(1000 + (bytes[1]! % 9000));
  passcode.value = `${word}-${num}`;
}

function onCreate() {
  const trimmedName = displayName.value.trim();
  const trimmedUser = username.value.trim().toLowerCase();
  if (!trimmedName || !trimmedUser || passcode.value.length < LIMITS.minModeratorPasscodeLength) return;

  createdBanner.value = { displayName: trimmedName, username: trimmedUser, passcode: passcode.value };
  emit('create', { displayName: trimmedName, username: trimmedUser, passcode: passcode.value });
  displayName.value = '';
  username.value = '';
  passcode.value = '';
  usernameEdited.value = false;
}

async function copyCreatedCredentials() {
  if (!createdBanner.value) return;
  const text = `Wedding Photo Wall Moderator\nURL: ${window.location.origin}/admin\nUsername: ${createdBanner.value.username}\nPasscode: ${createdBanner.value.passcode}`;
  try {
    await navigator.clipboard?.writeText(text);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch {
    /* clipboard blocked */
  }
}

function startReset(user: AdminUser) {
  editingId.value = editingId.value === user.id ? null : user.id;
  resetPasscode.value = '';
}

function submitReset(user: AdminUser) {
  if (resetPasscode.value.length < LIMITS.minModeratorPasscodeLength) return;
  emit('update', user.id, { passcode: resetPasscode.value });
  editingId.value = null;
  resetPasscode.value = '';
}

onBeforeUnmount(() => {
  clearTimeout(copyTimer);
});
</script>

<template>
  <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
    <section class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-5 shadow-xs">
      <h2 class="text-base font-semibold tracking-tight">Add moderator</h2>
      <p class="mt-1 text-xs leading-relaxed text-[var(--adm-muted)]">
        Moderators can approve or hide uploads, skip venue screens, and manage table names &amp; QR codes. Only the
        Couple can create tables, upload featured media, pause uploads, or change settings.
      </p>

      <form class="mt-4 flex flex-col gap-3" @submit.prevent="onCreate">
        <label class="flex flex-col gap-1 text-xs font-medium text-[var(--adm-muted)]">
          <span>Name (shown on approvals)</span>
          <input
            v-model="displayName"
            type="text"
            required
            :maxlength="LIMITS.maxDisplayNameLength"
            placeholder="e.g. Sarah"
            class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-sm text-[var(--adm-ink)]"
            @input="onDisplayNameInput"
          />
        </label>

        <label class="flex flex-col gap-1 text-xs font-medium text-[var(--adm-muted)]">
          <span>Username</span>
          <input
            v-model="username"
            type="text"
            required
            :maxlength="LIMITS.maxUsernameLength"
            autocapitalize="none"
            spellcheck="false"
            placeholder="e.g. sarah"
            class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-sm text-[var(--adm-ink)]"
            @input="usernameEdited = true"
          />
        </label>

        <label class="flex flex-col gap-1 text-xs font-medium text-[var(--adm-muted)]">
          <span>Passcode (min {{ LIMITS.minModeratorPasscodeLength }} chars)</span>
          <div class="flex gap-2">
            <input
              v-model="passcode"
              type="text"
              required
              :minlength="LIMITS.minModeratorPasscodeLength"
              maxlength="100"
              autocomplete="off"
              placeholder="e.g. toast-4821"
              class="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-sm text-[var(--adm-ink)]"
            />
            <button
              type="button"
              class="min-h-11 shrink-0 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-3 text-xs font-semibold text-[var(--adm-ink)] hover:opacity-85"
              @click="generatePasscode"
            >
              Generate
            </button>
          </div>
        </label>

        <p v-if="error" class="text-xs font-medium text-red-600" role="alert">{{ error }}</p>

        <button
          type="submit"
          class="min-h-11 rounded-xl bg-[var(--adm-approve)] px-4 text-sm font-semibold text-white transition hover:bg-[var(--adm-approve-hover)] disabled:opacity-50"
          :disabled="busy || !displayName.trim() || !username.trim() || passcode.length < LIMITS.minModeratorPasscodeLength"
        >
          {{ busy ? 'Saving…' : 'Create moderator' }}
        </button>
      </form>

      <div
        v-if="createdBanner && !error"
        class="mt-4 rounded-xl border border-[var(--adm-approve)]/35 bg-[var(--adm-approve)]/10 p-3.5"
        role="status"
      >
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="text-xs font-semibold text-[var(--adm-approve)]">Credentials ready for {{ createdBanner.displayName }}</p>
            <p class="mt-1 text-xs text-[var(--adm-ink)]">
              Username: <code>{{ createdBanner.username }}</code> · Passcode: <code>{{ createdBanner.passcode }}</code>
            </p>
          </div>
          <button
            type="button"
            class="min-h-8 shrink-0 rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)] px-2.5 text-xs font-semibold text-[var(--adm-ink)]"
            @click="copyCreatedCredentials"
          >
            {{ copied ? 'Copied' : 'Copy' }}
          </button>
        </div>
      </div>
    </section>

    <section class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-5 shadow-xs lg:col-span-2">
      <div class="mb-4 flex items-center justify-between gap-2">
        <div>
          <h2 class="text-base font-semibold tracking-tight">Moderators ({{ users.length }})</h2>
          <p class="text-xs text-[var(--adm-muted)]">
            Shared Couple login stays active via your main admin passcode. Disabling a moderator signs them out immediately.
          </p>
        </div>
      </div>

      <div
        v-if="users.length === 0"
        class="rounded-xl border border-dashed border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/35 px-4 py-10 text-center text-sm text-[var(--adm-muted)]"
      >
        No moderators added yet. Create accounts on the left for friends helping moderate tonight.
      </div>

      <div v-else role="list" class="flex flex-col gap-2.5">
        <div
          v-for="u in users"
          :key="u.id"
          role="listitem"
          class="flex flex-col gap-2.5 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)]/35 p-3"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <p class="font-semibold text-[var(--adm-ink)]">{{ u.displayName }}</p>
                <span
                  class="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  :class="u.disabled ? 'bg-red-500/15 text-red-600' : 'bg-emerald-500/15 text-emerald-600'"
                >
                  {{ u.disabled ? 'Disabled' : 'Active' }}
                </span>
              </div>
              <p class="text-xs text-[var(--adm-muted)]">@{{ u.username }}</p>
            </div>

            <div class="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                class="min-h-10 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-xs font-medium text-[var(--adm-ink)] hover:bg-[var(--adm-surface-alt)]"
                :disabled="busy"
                @click="startReset(u)"
              >
                {{ editingId === u.id ? 'Cancel reset' : 'Reset passcode' }}
              </button>
              <button
                type="button"
                class="min-h-10 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-xs font-semibold transition"
                :class="
                  u.disabled
                    ? 'text-[var(--adm-approve)] hover:bg-[var(--adm-approve)]/10'
                    : 'text-red-600 hover:bg-red-500/10'
                "
                :disabled="busy"
                @click="emit('update', u.id, { disabled: !u.disabled })"
              >
                {{ u.disabled ? 'Re-enable' : 'Disable' }}
              </button>
            </div>
          </div>

          <form
            v-if="editingId === u.id"
            class="flex flex-wrap items-center gap-2 border-t border-[var(--adm-border)] pt-2.5"
            @submit.prevent="submitReset(u)"
          >
            <input
              v-model="resetPasscode"
              type="text"
              required
              :minlength="LIMITS.minModeratorPasscodeLength"
              maxlength="100"
              placeholder="New passcode (min 6 chars)"
              class="min-h-10 min-w-44 flex-1 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-ink)]"
            />
            <button
              type="submit"
              class="min-h-10 rounded-xl bg-[var(--adm-approve)] px-4 text-xs font-semibold text-white disabled:opacity-50"
              :disabled="busy || resetPasscode.length < LIMITS.minModeratorPasscodeLength"
            >
              Save passcode
            </button>
          </form>
        </div>
      </div>
    </section>
  </div>
</template>
