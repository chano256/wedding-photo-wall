<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { attachDialogLightDismiss } from '../../lib/dialog';

const props = defineProps<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
}>();

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();

const dialogEl = ref<HTMLDialogElement | null>(null);
let detachDismiss: (() => void) | undefined;

watch(
  () => props.open,
  (isOpen) => {
    const el = dialogEl.value;
    if (!el) return;
    if (isOpen && !el.open) {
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
  detachDismiss?.();
  detachDismiss = undefined;
  if (choice === 'confirm') emit('confirm');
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

    <form method="dialog" class="mt-6 flex flex-wrap justify-end gap-2">
      <button
        type="submit"
        value="cancel"
        autofocus
        class="min-h-11 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-alt)] px-4 text-sm font-medium text-[var(--adm-ink)] hover:opacity-90"
      >
        {{ cancelLabel ?? 'Cancel' }}
      </button>
      <button
        type="submit"
        value="confirm"
        class="min-h-11 rounded-xl bg-[var(--adm-approve)] px-4 text-sm font-semibold text-white hover:bg-[var(--adm-approve-hover)]"
      >
        {{ confirmLabel }}
      </button>
    </form>
  </dialog>
</template>
