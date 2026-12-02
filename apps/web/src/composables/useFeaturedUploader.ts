import { onBeforeUnmount, ref } from 'vue';
import type { FeaturedInit } from '@wedding/shared';
import { adminApi } from '../lib/admin-api';
import { prepareFile, putWithProgress } from '../lib/browser';
import { Uploader, type UploadItem } from '../lib/uploader';

/** Wires the Uploader queue to the admin featured-media endpoints. */
export function useFeaturedUploader(onUploaded?: () => void, getPasscode?: () => string) {
  const items = ref<UploadItem[]>([]);
  const busy = ref(false);

  const uploader = new Uploader<FeaturedInit>({
    buildInit: ({ kind, contentType, sizeBytes, caption }) => ({
      kind,
      contentType,
      sizeBytes,
      caption: caption ?? null,
    }),
    api: {
      initUpload: (body) => adminApi.initFeatured(body, getPasscode?.()),
      completeUpload: (mediaId) => adminApi.completeFeatured(mediaId, getPasscode?.()),
    },
    prepare: prepareFile,
    put: putWithProgress,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    releasePreview: (url) => URL.revokeObjectURL(url),
    onComplete: () => onUploaded?.(),
  });

  uploader.subscribe((list) => {
    items.value = list;
    busy.value = uploader.busy;
  });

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
    add: (files: File[], caption?: string) => uploader.add(files, { caption }),
    retry: (id: number) => uploader.retry(id),
    remove: (id: number) => uploader.remove(id),
  };
}
