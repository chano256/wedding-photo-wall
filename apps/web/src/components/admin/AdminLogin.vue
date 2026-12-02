<script setup lang="ts">
import { ref } from 'vue';

defineProps<{
  phase: 'disabled' | 'login';
  loggingIn: boolean;
  error: string;
}>();

const emit = defineEmits<{
  submit: [payload: { username: string; passcode: string }];
}>();

const username = ref('');
const passcode = ref('');
const reveal = ref(false);

function onSubmit() {
  if (!passcode.value) return;
  emit('submit', { username: username.value, passcode: passcode.value });
}
</script>

<template>
  <div class="mx-auto flex min-h-full max-w-md flex-col justify-center px-4 py-12">
    <section
      v-if="phase === 'disabled'"
      class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-6 shadow-sm"
      role="alert"
    >
      <div class="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600">
        <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
        </svg>
      </div>
      <h1 class="text-xl font-semibold tracking-tight">Admin is not set up</h1>
      <p class="mt-2 text-sm leading-relaxed text-[var(--adm-muted)]">
        This server has no admin passcode. Set
        <code class="rounded bg-[var(--adm-surface-alt)] px-1.5 py-0.5 text-xs font-medium text-[var(--adm-ink)]">ADMIN_PASSCODE</code>
        (at least 12 characters) in
        <code class="rounded bg-[var(--adm-surface-alt)] px-1.5 py-0.5 text-xs font-medium text-[var(--adm-ink)]">.env</code>
        and restart it.
      </p>
    </section>

    <section
      v-else
      class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-6 shadow-sm sm:p-8"
    >
      <div class="mb-6 flex items-center gap-3">
        <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--adm-surface-alt)] text-[var(--adm-ink)]">
          <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <rect x="4" y="11" width="16" height="10" rx="2" />
            <path stroke-linecap="round" d="M8 11V7a4 4 0 1 1 8 0v4" />
          </svg>
        </div>
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">Admin</h1>
          <p class="text-sm text-[var(--adm-muted)]">Wedding Photo Wall · Studio</p>
        </div>
      </div>

      <form class="flex flex-col gap-4" @submit.prevent="onSubmit">
        <label class="flex flex-col gap-1.5">
          <span class="text-sm font-medium">
            Username <span class="font-normal text-[var(--adm-muted)]">(optional for Couple)</span>
          </span>
          <input
            v-model="username"
            type="text"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            placeholder="Leave blank for Couple, or enter yours"
            class="min-h-12 w-full rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-base text-[var(--adm-ink)] placeholder:text-[var(--adm-muted)]/70"
          />
        </label>

        <label class="flex flex-col gap-1.5">
          <span class="text-sm font-medium">Passcode</span>
          <div class="relative flex items-center">
            <input
              v-model="passcode"
              :type="reveal ? 'text' : 'password'"
              autocomplete="current-password"
              required
              placeholder="Enter passcode"
              class="min-h-12 w-full rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] py-2.5 pl-3.5 pr-16 text-base text-[var(--adm-ink)] placeholder:text-[var(--adm-muted)]/70"
            />
            <button
              type="button"
              class="absolute right-1.5 min-h-9 rounded-lg px-2.5 text-xs font-medium text-[var(--adm-muted)] hover:bg-[var(--adm-surface-alt)] hover:text-[var(--adm-ink)]"
              :aria-label="reveal ? 'Hide passcode' : 'Show passcode'"
              @click="reveal = !reveal"
            >
              {{ reveal ? 'Hide' : 'Show' }}
            </button>
          </div>
        </label>

        <p
          v-if="error"
          class="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300"
          role="alert"
        >
          {{ error }}
        </p>

        <button
          type="submit"
          class="min-h-12 w-full rounded-xl bg-[var(--adm-approve)] px-4 text-sm font-semibold text-white transition hover:bg-[var(--adm-approve-hover)] disabled:opacity-50"
          :disabled="loggingIn || passcode === ''"
        >
          {{ loggingIn ? 'Signing in…' : 'Log in' }}
        </button>
      </form>
    </section>
  </div>
</template>
