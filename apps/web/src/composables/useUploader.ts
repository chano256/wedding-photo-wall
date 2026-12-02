import { onBeforeUnmount, ref } from 'vue';
import { api } from '../lib/api';
import { prepareFile, putWithProgress } from '../lib/browser';
import { Uploader, type UploadItem } from '../lib/uploader';

/** Wires the pure Uploader queue to the real browser and exposes it as reactive state. */
export function useUploader(tableCode: string) {
  const items = ref<UploadItem[]>([]);
  const busy = ref(false);

  const uploader = new Uploader({
    tableCode,
    api,
    prepare: prepareFile,
    put: putWithProgress,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    releasePreview: (url) => URL.revokeObjectURL(url),
    concurrency: 1,
  });
  uploader.subscribe((list) => {
    items.value = list;
    busy.value = uploader.busy;
  });

  // Closing the tab mid-upload would lose the file, so ask first.
  const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
    if (!uploader.busy) return;
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', warnBeforeLeaving);
  onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', warnBeforeLeaving);
    uploader.dispose();
  });

  return {
    items,
    busy,
    add: (files: File[]) => uploader.add(files),
    retry: (id: number) => uploader.retry(id),
    remove: (id: number) => uploader.remove(id),
  };
}
