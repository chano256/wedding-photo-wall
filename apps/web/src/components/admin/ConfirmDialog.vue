<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { attachDialogLightDismiss } from '../../lib/dialog';

const props = defineProps<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  /** When set, the user must type this word (case-insensitive) before confirming. */
  confirmText?: string;
}>();

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();

const dialogEl = ref<HTMLDialogElement | null>(null);
const typed = ref('');
let detachDismiss: (() => void) | undefined;

const canConfirm = computed(() => {
  if (!props.confirmText) return true;
  return typed.value.trim().toLowerCase() === props.confirmText.toLowerCase();
});

watch(
  () => props.open,
  (isOpen) => {
    const el = dialogEl.value;
    if (!el) return;
    if (isOpen && !el.open) {
      typed.value = '';
      el.returnValue = '';
      el.showModal();
      detachDismiss?.();
      detachDismiss = attachDialogLightDismiss(el);
    } else if (!isOpen && el.open) {
      el.close();
    }
  },
);

function onClose() {
  const el = dialogEl.value;
  const choice = el?.returnValue ?? '';
  if (el) el.returnValue = '';
  const allowed = canConfirm.value;
  typed.value = '';
  detachDismiss?.();
  detachDismiss = undefined;
  if (choice === 'confirm' && allowed) emit('confirm');
  else emit('cancel');
}

onBeforeUnmount(() => {
  detachDismiss?.();
});
</script>

<template>
  <dialog
    ref="dialogEl"
    v-bind="{ closedby: 'any' }"
    aria-labelledby="confirm-dialog-title"
    class="m-auto w-[min(92vw,26rem)] rounded-2xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-6 text-[var(--adm-ink)] shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-xs"
    @close="onClose"
  >
    <h1 id="confirm-dialog-title" class="text-lg font-semibold tracking-tight">{{ title }}</h1>
    <p class="mt-2 text-sm leading-relaxed text-[var(--adm-muted)]">{{ description }}</p>

    <form method="dialog" class="mt-5 flex flex-col gap-4">
      <label v-if="confirmText" class="flex flex-col gap-1.5">
        <span class="text-xs font-medium text-[var(--adm-muted)]">
          Type
          <code class="rounded bg-[var(--adm-surface-alt)] px-1.5 py-0.5 font-semibold text-[var(--adm-ink)]">{{ confirmText }}</code>
          to confirm
        </span>
        <input
          v-model="typed"
          type="text"
          autocomplete="off"
          autocapitalize="none"
          spellcheck="false"
          :placeholder="confirmText"
          class="min-h-11 w-full rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3.5 text-sm text-[var(--adm-ink)] placeholder:text-[var(--adm-muted)]/60"
        />
      </label>

      <div class="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          :autofocus="!confirmText"
          class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-4 text-sm font-medium text-[var(--adm-ink)] hover:opacity-90"
          @click="dialogEl?.close('cancel')"
        >
          {{ cancelLabel ?? 'Cancel' }}
        </button>
        <button
          type="submit"
          value="confirm"
          :disabled="!canConfirm"
          class="min-h-11 rounded-xl px-4 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-45"
          :class="
            danger
              ? 'bg-red-600 hover:bg-red-700'
              : 'bg-[var(--adm-approve)] hover:bg-[var(--adm-approve-hover)]'
          "
        >
          {{ confirmLabel }}
        </button>
      </div>
    </form>
  </dialog>
</template>
