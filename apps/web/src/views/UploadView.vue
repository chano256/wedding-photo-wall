<script setup lang="ts">
defineProps<{ code: string }>();
</script>

<template>
  <main class="mx-auto flex min-h-full max-w-md flex-col justify-center gap-6 px-6 py-12">
    <h1 class="text-3xl font-semibold">Share a moment</h1>
    <p class="text-muted">
      Photos and short clips you add here appear on the big screen after a quick check.
    </p>
    <p class="text-sm text-muted">Table code: {{ code }}</p>
    <!-- Phase 2: file picker, client-side resize, direct upload to storage, progress. -->
    <button
      type="button"
      disabled
      class="rounded-xl bg-accent px-6 py-4 text-lg font-medium text-white opacity-50"
    >
      Uploads open soon
    </button>
  </main>
</template>
