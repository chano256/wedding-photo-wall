<script setup lang="ts">
import { onMounted, ref } from 'vue';

interface Check {
  ok: boolean;
  error?: string;
}
interface Health {
  status: string;
  version: string;
  checks: Record<string, Check>;
}

const health = ref<Health | null>(null);
const failure = ref<string | null>(null);

onMounted(async () => {
  try {
    const res = await fetch('/api/health');
    health.value = (await res.json()) as Health;
  } catch (error) {
    failure.value = error instanceof Error ? error.message : String(error);
  }
});
</script>

<template>
  <main class="mx-auto flex min-h-full max-w-2xl flex-col gap-6 px-6 py-12 text-ink">
    <header class="space-y-2">
      <p class="text-xs font-semibold uppercase tracking-widest text-accent">System health</p>
      <h1 class="font-serif text-3xl font-normal tracking-tight sm:text-4xl">Wedding Photo Wall</h1>
      <p class="text-sm text-muted">
        Live service diagnostics and quick links. Guests scan table QR codes to upload, and the main domain opens the
        live display.
      </p>
    </header>

    <section aria-labelledby="health-heading" class="rounded-2xl border border-line bg-surface p-5 shadow-xs">
      <div class="flex items-center justify-between gap-3">
        <h2 id="health-heading" class="text-base font-semibold">Backend health</h2>
        <span
          v-if="health"
          class="rounded-full px-2.5 py-0.5 text-xs font-semibold"
          :class="health.status === 'ok' ? 'bg-sage/15 text-sage' : 'bg-amber-500/15 text-amber-800'"
        >
          {{ health.status }} · v{{ health.version }}
        </span>
      </div>

      <p v-if="failure" class="mt-3 text-sm text-red-700" role="alert">Cannot reach the API: {{ failure }}</p>
      <p v-else-if="!health" class="mt-3 text-sm text-muted">Checking…</p>
      <ul v-else class="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <li
          v-for="(check, name) in health.checks"
          :key="name"
          class="flex items-center justify-between rounded-xl border border-line bg-surface-soft/45 px-3.5 py-2.5 text-sm"
        >
          <span class="font-medium capitalize">{{ name }}</span>
          <span :class="check.ok ? 'font-semibold text-sage' : 'font-medium text-red-700'">
            {{ check.ok ? 'ok' : check.error || 'failing' }}
          </span>
        </li>
      </ul>
    </section>

    <section aria-labelledby="guest-heading" class="rounded-2xl border border-line bg-surface p-5 shadow-xs">
      <h2 id="guest-heading" class="text-base font-semibold">Tables &amp; QR cards</h2>
      <p class="mt-1.5 text-sm leading-relaxed text-muted">
        Create seating tables, rename them anytime, preview QR codes, and print A4/Letter table card sheets directly from
        the Admin workspace.
      </p>
    </section>

    <nav aria-label="Pages" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <RouterLink
        to="/admin"
        class="flex flex-col gap-1 rounded-2xl border border-line bg-surface p-5 shadow-xs transition hover:border-accent"
      >
        <span class="text-base font-semibold text-ink">Admin workspace →</span>
        <span class="text-xs text-muted">Moderate uploads, manage tables &amp; QR cards, tune display settings</span>
      </RouterLink>
      <RouterLink
        to="/"
        class="flex flex-col gap-1 rounded-2xl border border-line bg-surface p-5 shadow-xs transition hover:border-accent"
      >
        <span class="text-base font-semibold text-ink">Venue display →</span>
        <span class="text-xs text-muted">Full-screen looping slideshow and Polaroid collage for projectors</span>
      </RouterLink>
    </nav>
  </main>
</template>
