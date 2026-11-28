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
  <main class="mx-auto flex min-h-full max-w-xl flex-col gap-8 px-6 py-12">
    <header>
      <h1 class="text-2xl font-semibold">Wedding photo wall</h1>
      <p class="mt-1 text-muted">Development status page. Guests never see this.</p>
    </header>

    <section aria-labelledby="health-heading" class="rounded-lg border border-line bg-white p-5">
      <h2 id="health-heading" class="text-lg font-medium">Backend</h2>
      <p v-if="failure" class="mt-3 text-red-700">Cannot reach the API: {{ failure }}</p>
      <p v-else-if="!health" class="mt-3 text-muted">Checking…</p>
      <template v-else>
        <p class="mt-3">
          Status: <strong>{{ health.status }}</strong>
          <span class="text-muted"> (version {{ health.version }})</span>
        </p>
        <ul class="mt-3 space-y-1">
          <li v-for="(check, name) in health.checks" :key="name">
            <span class="font-medium">{{ name }}</span
            >: {{ check.ok ? 'ok' : `failing: ${check.error}` }}
          </li>
        </ul>
      </template>
    </section>

    <nav aria-label="Pages" class="flex flex-col gap-2">
      <RouterLink class="text-accent underline" to="/t/demo-0001">Guest upload page (demo table)</RouterLink>
      <RouterLink class="text-accent underline" to="/display">Venue display</RouterLink>
      <RouterLink class="text-accent underline" to="/admin/dev">Admin</RouterLink>
    </nav>
  </main>
</template>
