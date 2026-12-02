import { computed, onBeforeUnmount, ref } from 'vue';
import { api } from '../lib/api';
import { prepareFile, putWithProgress } from '../lib/browser';
import {
  createIndexedDbUploadStore,
  MAX_QUEUED_ITEMS,
  readSentSummary,
  recordSentUpload,
} from '../lib/upload-store';
import { Uploader, type UploadItem } from '../lib/uploader';

const RETRY_POLL_INTERVAL_MS = 15_000;

/** Wires the pure Uploader queue to the real browser + IndexedDB offline store. */
export function useUploader(tableCode: string) {
  const items = ref<UploadItem[]>([]);
  const busy = ref(false);
  const waitingCount = ref(0);
  const online = ref(typeof navigator === 'undefined' ? true : navigator.onLine);
  const previouslySentCount = ref(readSentSummary(tableCode)?.count ?? 0);

  const uploader = new Uploader({
    tableCode,
    api,
    prepare: prepareFile,
    put: putWithProgress,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    createPreview: (blob) => URL.createObjectURL(blob),
    releasePreview: (url) => URL.revokeObjectURL(url),
    store: createIndexedDbUploadStore(),
    isOnline: () => online.value,
    onComplete: () => {
      recordSentUpload(tableCode);
    },
    concurrency: 1,
  });

  uploader.subscribe((list) => {
    items.value = list;
    busy.value = uploader.busy;
    waitingCount.value = uploader.waitingCount;
  });

  void uploader.restore();

  const canQueueMore = computed(() => !busy.value && waitingCount.value < MAX_QUEUED_ITEMS);

  const tryResume = () => {
    const isNowOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
    online.value = isNowOnline;
    if (isNowOnline) uploader.resumeWaiting();
  };

  const onOffline = () => {
    online.value = false;
  };

  const onVisible = () => {
    if (document.visibilityState === 'visible') tryResume();
  };

  const retryTimer = setInterval(() => {
    if (waitingCount.value > 0) tryResume();
  }, RETRY_POLL_INTERVAL_MS);

  // Closing the tab mid-upload would interrupt the active PUT, so warn while actively uploading.
  const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
    if (!uploader.busy) return;
    event.preventDefault();
    event.returnValue = '';
  };

  window.addEventListener('beforeunload', warnBeforeLeaving);
  window.addEventListener('online', tryResume);
  window.addEventListener('offline', onOffline);
  window.addEventListener('pageshow', tryResume);
  document.addEventListener('visibilitychange', onVisible);

  onBeforeUnmount(() => {
    clearInterval(retryTimer);
    window.removeEventListener('beforeunload', warnBeforeLeaving);
    window.removeEventListener('online', tryResume);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('pageshow', tryResume);
    document.removeEventListener('visibilitychange', onVisible);
    uploader.dispose();
  });

  return {
    items,
    busy,
    online,
    waitingCount,
    canQueueMore,
    previouslySentCount,
    add: (files: File[]) => uploader.add(files),
    retry: (id: number) => uploader.retry(id),
    remove: (id: number) => uploader.remove(id),
    resumeWaiting: () => tryResume(),
  };
}
