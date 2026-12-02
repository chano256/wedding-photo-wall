<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { LIMITS, type AppSettings, type SettingsPatch } from '@wedding/shared';
import { validateLoopSettings, type LoopSettingsDraft } from '../../lib/loop-settings';

const props = defineProps<{
  settings: AppSettings;
  busy: boolean;
  saveStatus?: string;
}>();

const emit = defineEmits<{
  togglePause: [];
  saveLoop: [patch: SettingsPatch];
  clearStatus: [];
}>();

const draft = ref<LoopSettingsDraft>({
  photoSeconds: props.settings.photoSeconds,
  featuredEveryN: props.settings.featuredEveryN,
});
const loopError = ref('');
const loopErrorField = ref<keyof LoopSettingsDraft | null>(null);
const localStatus = ref('');
const photoSecondsInput = ref<HTMLInputElement | null>(null);
const featuredEveryNInput = ref<HTMLInputElement | null>(null);

watch(
  () => props.settings,
  (next) => {
    draft.value = { photoSeconds: next.photoSeconds, featuredEveryN: next.featuredEveryN };
  },
);

function clearFieldError(field: keyof LoopSettingsDraft) {
  if (loopErrorField.value === field) {
    loopErrorField.value = null;
    loopError.value = '';
  }
  localStatus.value = '';
  emit('clearStatus');
}

async function onSubmit() {
  if (props.busy) return;
  loopError.value = '';
  loopErrorField.value = null;
  localStatus.value = '';
  emit('clearStatus');

  const check = validateLoopSettings(draft.value, props.settings);
  if (!check.ok) {
    loopError.value = check.message;
    loopErrorField.value = check.field;
    await nextTick();
    (check.field === 'photoSeconds' ? photoSecondsInput.value : featuredEveryNInput.value)?.focus();
    return;
  }

  if (Object.keys(check.patch).length === 0) {
    localStatus.value = 'No changes to save.';
    return;
  }

  emit('saveLoop', check.patch);
}
</script>

<template>
  <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
    <section class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-5 shadow-xs">
      <div class="flex items-start justify-between gap-3">
        <div>
          <h2 class="text-base font-semibold tracking-tight">Guest upload intake</h2>
          <p class="mt-1 text-sm text-[var(--adm-muted)]">
            Temporarily pause new guest uploads anytime without affecting the venue screen.
          </p>
        </div>
        <span
          class="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold"
          :class="
            settings.uploadsPaused
              ? 'bg-amber-500/15 text-amber-600'
              : 'bg-emerald-500/15 text-emerald-600'
          "
        >
          {{ settings.uploadsPaused ? 'Paused' : 'Open' }}
        </span>
      </div>

      <div class="mt-5">
        <button
          type="button"
          class="min-h-11 rounded-xl px-4 text-sm font-semibold transition disabled:opacity-50"
          :class="
            settings.uploadsPaused
              ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
              : 'border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] text-[var(--adm-ink)] hover:opacity-85'
          "
          :disabled="busy"
          :aria-pressed="settings.uploadsPaused"
          @click="$emit('togglePause')"
        >
          {{ settings.uploadsPaused ? 'Uploads paused: tap to resume' : 'Pause uploads' }}
        </button>
      </div>
    </section>

    <section class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-5 shadow-xs">
      <h2 class="text-base font-semibold tracking-tight">Venue display</h2>
      <p class="mt-1 text-sm text-[var(--adm-muted)]">
        Open the live screen view in a new tab or secondary monitor in full-screen kiosk mode.
      </p>
      <div class="mt-5 flex flex-wrap gap-2">
        <RouterLink
          to="/"
          target="_blank"
          rel="noopener"
          class="inline-flex min-h-11 items-center rounded-xl bg-[var(--adm-accent)] px-4 text-sm font-semibold text-[var(--adm-accent-ink)] transition hover:opacity-90"
        >
          Open live display
        </RouterLink>
        <RouterLink
          to="/health"
          target="_blank"
          rel="noopener"
          class="inline-flex min-h-11 items-center rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-4 text-sm font-medium text-[var(--adm-ink)] transition hover:bg-[var(--adm-surface-alt)]"
        >
          System health
        </RouterLink>
      </div>
    </section>

    <form
      aria-labelledby="loop-settings-heading"
      novalidate
      class="rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-5 shadow-xs lg:col-span-2"
      @submit.prevent="onSubmit"
    >
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 id="loop-settings-heading" class="text-base font-semibold tracking-tight">Display loop cadence</h2>
          <p class="mt-1 text-sm text-[var(--adm-muted)]">
            Showing each photo for
            <strong class="font-semibold text-[var(--adm-ink)] tabular-nums">{{ draft.photoSeconds }}s</strong>
            and mixing in 1 featured item every
            <strong class="font-semibold text-[var(--adm-ink)] tabular-nums">{{ draft.featuredEveryN }}</strong>
            guest uploads.
          </p>
        </div>
      </div>

      <div class="mt-5 flex flex-wrap items-end gap-4">
        <div class="flex flex-col gap-1.5">
          <label for="photo-seconds" class="text-sm font-medium">Photo seconds</label>
          <input
            id="photo-seconds"
            ref="photoSecondsInput"
            v-model.number="draft.photoSeconds"
            name="photoSeconds"
            type="number"
            inputmode="numeric"
            :min="LIMITS.photoSecondsMin"
            :max="LIMITS.photoSecondsMax"
            step="1"
            :aria-invalid="loopErrorField === 'photoSeconds' ? 'true' : 'false'"
            :aria-describedby="loopErrorField === 'photoSeconds' ? 'photo-seconds-hint loop-error' : 'photo-seconds-hint'"
            class="min-h-11 w-32 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-base text-[var(--adm-ink)] tabular-nums"
            @input="clearFieldError('photoSeconds')"
          />
          <span id="photo-seconds-hint" class="text-xs text-[var(--adm-muted)]">
            {{ LIMITS.photoSecondsMin }}–{{ LIMITS.photoSecondsMax }} s per photo
          </span>
        </div>

        <div class="flex flex-col gap-1.5">
          <label for="featured-every-n" class="text-sm font-medium">Featured every N</label>
          <input
            id="featured-every-n"
            ref="featuredEveryNInput"
            v-model.number="draft.featuredEveryN"
            name="featuredEveryN"
            type="number"
            inputmode="numeric"
            :min="LIMITS.featuredEveryNMin"
            :max="LIMITS.featuredEveryNMax"
            step="1"
            :aria-invalid="loopErrorField === 'featuredEveryN' ? 'true' : 'false'"
            :aria-describedby="loopErrorField === 'featuredEveryN' ? 'featured-every-n-hint loop-error' : 'featured-every-n-hint'"
            class="min-h-11 w-32 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-base text-[var(--adm-ink)] tabular-nums"
            @input="clearFieldError('featuredEveryN')"
          />
          <span id="featured-every-n-hint" class="text-xs text-[var(--adm-muted)]">
            1 featured per {{ LIMITS.featuredEveryNMin }}–{{ LIMITS.featuredEveryNMax }} guest items
          </span>
        </div>

        <button
          type="submit"
          class="min-h-11 rounded-xl bg-[var(--adm-approve)] px-5 text-sm font-semibold text-white transition hover:bg-[var(--adm-approve-hover)] disabled:opacity-50"
          :disabled="busy"
        >
          Save loop
        </button>
      </div>

      <p v-if="loopError" id="loop-error" class="mt-3 text-sm font-medium text-red-600" role="alert">{{ loopError }}</p>
      <p v-else-if="saveStatus || localStatus" class="mt-3 text-sm font-medium text-[var(--adm-approve)]" role="status">
        {{ saveStatus || localStatus }}
      </p>
    </form>
  </div>
</template>
