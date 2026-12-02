import type { FeaturedInit, UploadInit } from '@wedding/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, PutError, UploadError } from '../src/lib/errors';
import type { StoredUploadRecord, UploadQueueStore } from '../src/lib/upload-store';
import { Uploader, type PreparedFile, type UploaderDeps, type UploadItem } from '../src/lib/uploader';

const file = (name = 'a.jpg') => ({ name, type: 'image/jpeg', size: 1000 }) as File;
const blob = (size = 1234) => ({ size, type: 'image/jpeg' }) as Blob;
const prepared = (over: Partial<PreparedFile> = {}): PreparedFile => ({
  blob: blob(),
  kind: 'photo',
  contentType: 'image/jpeg',
  previewUrl: 'blob:preview',
  ...over,
});
const apiError = (status: number, code: string, message = code, extra: object = {}) =>
  new ApiError(status, code, message, { error: code, message, ...extra });

function setup(over: Partial<UploaderDeps> = {}) {
  const log: string[] = [];
  let counter = 0;
  const sleeps: number[] = [];
  const deps: UploaderDeps = {
    tableCode: 'abc12345',
    api: {
      initUpload: vi.fn(async (_body: UploadInit) => ({
        mediaId: `M${++counter}`,
        upload: { url: `https://storage/put/M${counter}`, method: 'PUT' as const, headers: { 'Content-Type': 'image/jpeg' } },
      })),
      completeUpload: vi.fn(async (mediaId: string) => ({ mediaId, status: 'pending' as const })),
    },
    prepare: vi.fn(async () => prepared()),
    put: vi.fn(async (_url, _headers, _blob, onProgress) => {
      onProgress(0.5);
      onProgress(1);
    }),
    sleep: vi.fn(async (ms: number) => {
      sleeps.push(ms);
    }),
    random: () => 0.5, // jitter factor 1.0
    ...over,
  };
  const uploader = new Uploader(deps);
  const history: UploadItem[][] = [];
  uploader.subscribe((items) => history.push(items));
  const settled = async () => {
    for (let i = 0; i < 200 && uploader.busy; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return { uploader, deps, sleeps, log, history, settled };
}

describe('happy path', () => {
  it('prepares, inits, uploads, completes, and reports each stage', async () => {
    const t = setup();
    t.uploader.add([file()]);
    await t.settled();

    expect(t.uploader.items).toEqual([
      expect.objectContaining({ status: 'done', kind: 'photo', resultStatus: 'pending', progress: 1, previewUrl: 'blob:preview' }),
    ]);
    expect(t.deps.api.initUpload).toHaveBeenCalledWith({
      tableCode: 'abc12345',
      kind: 'photo',
      contentType: 'image/jpeg',
      sizeBytes: 1234,
    });
    expect(t.deps.put).toHaveBeenCalledWith(
      'https://storage/put/M1',
      { 'Content-Type': 'image/jpeg' },
      expect.anything(),
      expect.any(Function),
    );
    expect(t.deps.api.completeUpload).toHaveBeenCalledWith('M1');

    const stages = [...new Set(t.history.flatMap((items) => items.map((i) => i.status)))];
    expect(stages).toEqual(['queued', 'preparing', 'uploading', 'finishing', 'done']);
    expect(Math.max(...t.history.flatMap((items) => items.map((i) => i.progress)))).toBe(1);
  });

  it('sends the size of the prepared blob, not the original file', async () => {
    const t = setup({ prepare: vi.fn(async () => prepared({ blob: blob(777) })) });
    t.uploader.add([file()]);
    await t.settled();
    expect(t.deps.api.initUpload).toHaveBeenCalledWith(expect.objectContaining({ sizeBytes: 777 }));
  });
});

describe('concurrency', () => {
  it('never runs more files at once than allowed, and finishes them all', async () => {
    let active = 0;
    let peak = 0;
    const t = setup({
      concurrency: 2,
      put: vi.fn(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
      }),
    });
    t.uploader.add(Array.from({ length: 7 }, (_, i) => file(`p${i}.jpg`)));
    await t.settled();
    expect(peak).toBe(2);
    expect(t.uploader.items.every((i) => i.status === 'done')).toBe(true);
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(7);
  });

  it('does not start the same file twice', async () => {
    const t = setup({ concurrency: 3 });
    t.uploader.add([file('a'), file('b'), file('c')]);
    await t.settled();
    expect(t.deps.prepare).toHaveBeenCalledTimes(3);
  });
});

describe('preparation failures', () => {
  it('fails with the explanation and touches no network', async () => {
    const t = setup({
      prepare: vi.fn(async () => {
        throw new UploadError('too_long', 'That video is 25 seconds long. Please choose a clip of 10 seconds or less.');
      }),
    });
    t.uploader.add([file('v.mp4')]);
    await t.settled();
    expect(t.uploader.items[0]).toMatchObject({
      status: 'failed',
      error: { code: 'too_long', retryable: false, message: expect.stringContaining('25 seconds') },
    });
    expect(t.deps.api.initUpload).not.toHaveBeenCalled();
  });

  it('keeps going with the other files', async () => {
    const prepare = vi.fn(async (f: File) => {
      if (f.name === 'bad.jpg') throw new UploadError('unreadable', 'Cannot read that photo.');
      return prepared();
    });
    const t = setup({ prepare });
    t.uploader.add([file('bad.jpg'), file('ok.jpg')]);
    await t.settled();
    expect(t.uploader.items.map((i) => i.status)).toEqual(['failed', 'done']);
  });
});

describe('init failures', () => {
  it('waits out a rate limit using Retry-After, then succeeds', async () => {
    const t = setup();
    vi.mocked(t.deps.api.initUpload).mockRejectedValueOnce(apiError(429, 'rate_limited', 'Slow down', { retryAfterSeconds: 3 }));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.sleeps).toEqual([3000]);
    expect(t.uploader.items[0]?.status).toBe('done');
  });

  it('caps absurd Retry-After values', async () => {
    const t = setup();
    vi.mocked(t.deps.api.initUpload).mockRejectedValueOnce(apiError(429, 'rate_limited', 'x', { retryAfterSeconds: 9999 }));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.sleeps).toEqual([60_000]);
  });

  it('gives up on endless rate limiting with a retryable failure', async () => {
    const t = setup();
    vi.mocked(t.deps.api.initUpload).mockRejectedValue(apiError(429, 'rate_limited', 'Slow down', { retryAfterSeconds: 1 }));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.uploader.items[0]).toMatchObject({ status: 'failed', error: { code: 'rate_limited', retryable: true } });
  });

  it('retries network failures with growing, jittered backoff, then succeeds', async () => {
    const t = setup();
    vi.mocked(t.deps.api.initUpload)
      .mockRejectedValueOnce(new ApiError(0, 'network', 'offline'))
      .mockRejectedValueOnce(apiError(503, 'storage_unavailable'));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.sleeps).toEqual([1000, 2000]);
    expect(t.uploader.items[0]?.status).toBe('done');
  });

  it('applies jitter to the backoff', async () => {
    const t = setup({ random: () => 0 });
    vi.mocked(t.deps.api.initUpload).mockRejectedValueOnce(new ApiError(0, 'network', 'offline'));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.sleeps).toEqual([750]);
  });

  it('fails as retryable after exhausting attempts', async () => {
    const t = setup({ maxAttempts: 3 });
    vi.mocked(t.deps.api.initUpload).mockRejectedValue(new ApiError(0, 'network', 'offline'));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.uploader.items[0]).toMatchObject({ status: 'failed', error: { code: 'network', retryable: true } });
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(3);
  });

  it('reports paused uploads as retryable and an unknown table as final', async () => {
    const t = setup();
    vi.mocked(t.deps.api.initUpload)
      .mockRejectedValueOnce(apiError(409, 'uploads_paused', 'Uploads are paused for a moment.'))
      .mockRejectedValueOnce(apiError(404, 'unknown_table', 'Scan the QR code again.'));
    t.uploader.add([file('a.jpg'), file('b.jpg')]);
    await t.settled();
    expect(t.uploader.items[0]?.error).toMatchObject({ code: 'uploads_paused', retryable: true });
    expect(t.uploader.items[1]?.error).toMatchObject({ code: 'unknown_table', retryable: false });
  });
});

describe('upload (PUT) failures', () => {
  it('retries the same URL on network errors without asking for a new one', async () => {
    const t = setup();
    vi.mocked(t.deps.put).mockRejectedValueOnce(new PutError(0)).mockRejectedValueOnce(new PutError(503));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.deps.put).toHaveBeenCalledTimes(3);
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(1);
    expect(t.uploader.items[0]?.status).toBe('done');
  });

  it('asks for a fresh URL when storage refuses the signed one', async () => {
    const t = setup();
    vi.mocked(t.deps.put).mockRejectedValueOnce(new PutError(403));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(2);
    expect(t.deps.api.completeUpload).toHaveBeenCalledWith('M2'); // the second upload, not the abandoned first
    expect(t.uploader.items[0]?.status).toBe('done');
  });

  it('stops asking for fresh URLs after a couple of refusals', async () => {
    const t = setup();
    vi.mocked(t.deps.put).mockRejectedValue(new PutError(403));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(3);
    expect(t.uploader.items[0]).toMatchObject({ status: 'failed', error: { retryable: true } });
  });

  it('resets progress when a retry starts over', async () => {
    const t = setup();
    vi.mocked(t.deps.put)
      .mockImplementationOnce(async (_u, _h, _b, onProgress) => {
        onProgress(0.8);
        throw new PutError(0);
      })
      .mockImplementationOnce(async (_u, _h, _b, onProgress) => onProgress(1));
    t.uploader.add([file()]);
    await t.settled();
    const progresses = t.history.flatMap((items) => items.map((i) => i.progress));
    const at = progresses.indexOf(0.8);
    expect(at).toBeGreaterThan(-1);
    expect(progresses[at + 1]).toBe(0); // the bar goes back to zero before the retry's progress
    expect(t.uploader.items[0]?.status).toBe('done');
  });
});

describe('completion', () => {
  it('waits for a file that has not landed yet', async () => {
    const t = setup();
    vi.mocked(t.deps.api.completeUpload)
      .mockRejectedValueOnce(apiError(409, 'upload_incomplete'))
      .mockRejectedValueOnce(apiError(409, 'upload_incomplete'));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.sleeps).toEqual([1000, 1000]);
    expect(t.uploader.items[0]?.status).toBe('done');
  });

  it('shows the server explanation when a file is rejected, and does not offer a retry', async () => {
    const t = setup();
    vi.mocked(t.deps.api.completeUpload).mockRejectedValue(
      apiError(422, 'upload_rejected', 'That file type is not supported.', { reason: 'wrong_type' }),
    );
    t.uploader.add([file()]);
    await t.settled();
    expect(t.uploader.items[0]).toMatchObject({
      status: 'failed',
      error: { code: 'rejected', message: 'That file type is not supported.', retryable: false },
    });
  });

  it('records what the server did with a video', async () => {
    const t = setup({ prepare: vi.fn(async () => prepared({ kind: 'video', contentType: 'video/mp4' })) });
    vi.mocked(t.deps.api.completeUpload).mockResolvedValue({ mediaId: 'M1', status: 'processing' });
    t.uploader.add([file('v.mp4')]);
    await t.settled();
    expect(t.uploader.items[0]).toMatchObject({ kind: 'video', resultStatus: 'processing' });
  });

  it('after a failure at the last step, retry only completes: no duplicate upload', async () => {
    const t = setup({ maxAttempts: 2 });
    vi.mocked(t.deps.api.completeUpload).mockRejectedValueOnce(new ApiError(0, 'network', 'offline')).mockRejectedValueOnce(new ApiError(0, 'network', 'offline'));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.uploader.items[0]).toMatchObject({ status: 'failed', error: { retryable: true } });

    t.uploader.retry(t.uploader.items[0]!.id);
    await t.settled();
    expect(t.uploader.items[0]?.status).toBe('done');
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(1);
    expect(t.deps.put).toHaveBeenCalledTimes(1);
    expect(t.deps.prepare).toHaveBeenCalledTimes(1);
  });

  it('starts over from the beginning if the server lost the upload (404)', async () => {
    const t = setup();
    vi.mocked(t.deps.api.completeUpload).mockRejectedValueOnce(apiError(404, 'not_found'));
    t.uploader.add([file()]);
    await t.settled();
    expect(t.uploader.items[0]?.status).toBe('failed');

    t.uploader.retry(t.uploader.items[0]!.id);
    await t.settled();
    expect(t.uploader.items[0]?.status).toBe('done');
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(2);
  });
});

describe('retry / remove / lifecycle', () => {
  it('retry re-runs a failed preparation', async () => {
    const prepare = vi.fn<UploaderDeps['prepare']>().mockRejectedValueOnce(new UploadError('unreadable', 'oops', true)).mockResolvedValue(prepared());
    const t = setup({ prepare });
    t.uploader.add([file()]);
    await t.settled();
    expect(t.uploader.items[0]?.status).toBe('failed');
    t.uploader.retry(t.uploader.items[0]!.id);
    await t.settled();
    expect(t.uploader.items[0]?.status).toBe('done');
  });

  it('retry ignores items that are not failed', async () => {
    const t = setup();
    t.uploader.add([file()]);
    await t.settled();
    t.uploader.retry(t.uploader.items[0]!.id);
    await t.settled();
    // Nothing re-runs: not the upload, and not even the (idempotent) completion call.
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(1);
    expect(t.deps.api.completeUpload).toHaveBeenCalledTimes(1);
    expect(t.uploader.items[0]?.status).toBe('done');
  });

  it('remove dismisses finished items and releases their preview', async () => {
    const releasePreview = vi.fn();
    const t = setup({ releasePreview });
    t.uploader.add([file('a.jpg'), file('b.jpg')]);
    await t.settled();
    t.uploader.remove(t.uploader.items[0]!.id);
    expect(t.uploader.items.map((i) => i.name)).toEqual(['b.jpg']);
    expect(releasePreview).toHaveBeenCalledWith('blob:preview');
  });

  it('remove does not touch an item that is mid-upload', async () => {
    let finish!: () => void;
    const t = setup({ put: vi.fn(() => new Promise<void>((r) => (finish = r))) });
    t.uploader.add([file()]);
    await new Promise((r) => setTimeout(r, 0));
    t.uploader.remove(t.uploader.items[0]!.id);
    expect(t.uploader.items).toHaveLength(1);
    finish();
    await t.settled();
    expect(t.uploader.items[0]?.status).toBe('done');
  });

  it('reports busy only while work is outstanding', async () => {
    const t = setup();
    expect(t.uploader.busy).toBe(false);
    t.uploader.add([file()]);
    expect(t.uploader.busy).toBe(true);
    await t.settled();
    expect(t.uploader.busy).toBe(false);
  });

  it('emits independent snapshots so UI state cannot be mutated by accident', async () => {
    const t = setup();
    t.uploader.add([file()]);
    await t.settled();
    const first = t.uploader.items;
    first[0]!.status = 'queued';
    expect(t.uploader.items[0]?.status).toBe('done');
  });

  it('supports custom buildInit with captions and onComplete callback (featured uploads)', async () => {
    const initUpload = vi.fn(async (_body: FeaturedInit) => ({
      mediaId: 'F1',
      upload: { url: 'https://storage/put/F1', method: 'PUT' as const, headers: { 'Content-Type': 'image/jpeg' } },
    }));
    const completeUpload = vi.fn(async (mediaId: string) => ({ mediaId, status: 'approved' as const }));
    const onComplete = vi.fn();
    const uploader = new Uploader<FeaturedInit>({
      buildInit: ({ kind, contentType, sizeBytes, caption }) => ({ kind, contentType, sizeBytes, caption: caption ?? null }),
      api: { initUpload, completeUpload },
      prepare: vi.fn(async () => prepared()),
      put: vi.fn(async () => undefined),
      sleep: vi.fn(async () => undefined),
      onComplete,
    });
    uploader.add([file('hero.jpg')], { caption: '  Cutting the cake  ' });
    for (let i = 0; i < 200 && uploader.busy; i++) await new Promise((r) => setTimeout(r, 0));

    expect(initUpload).toHaveBeenCalledWith({
      kind: 'photo',
      contentType: 'image/jpeg',
      sizeBytes: 1234,
      caption: 'Cutting the cake',
    });
    expect(onComplete).toHaveBeenCalledWith({ mediaId: 'F1', status: 'approved' });
    expect(uploader.items[0]?.resultStatus).toBe('approved');
  });
});

function createMemoryStore(): UploadQueueStore & { records: Map<string, StoredUploadRecord> } {
  const records = new Map<string, StoredUploadRecord>();
  return {
    records,
    async load(tableCode: string) {
      return [...records.values()]
        .filter((r) => r.tableCode === tableCode)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((r) => ({ ...r }));
    },
    async put(record: StoredUploadRecord) {
      records.set(record.key, { ...record });
      return true;
    },
    async remove(key: string) {
      records.delete(key);
    },
  };
}

describe('offline persistence and auto-resume', () => {
  it('saves prepared files while offline, pauses in waiting_online, and uploads on resumeWaiting', async () => {
    const store = createMemoryStore();
    let online = false;
    const t = setup({
      store,
      isOnline: () => online,
      concurrency: 1,
    });

    t.uploader.add([file('offline.jpg')]);
    await t.settled();

    expect(t.uploader.items[0]?.status).toBe('waiting_online');
    expect(t.uploader.busy).toBe(false);
    expect(t.uploader.waitingCount).toBe(1);
    expect(store.records.size).toBe(1);
    expect(t.deps.api.initUpload).not.toHaveBeenCalled();

    online = true;
    t.uploader.resumeWaiting();
    await t.settled();

    expect(t.uploader.items[0]?.status).toBe('done');
    expect(t.uploader.waitingCount).toBe(0);
    expect(store.records.size).toBe(0);
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(1);
    expect(t.deps.api.completeUpload).toHaveBeenCalledWith('M1');
  });

  it('persists mediaId after PUT so a restored session only calls completeUpload (no duplicate PUT)', async () => {
    const store = createMemoryStore();
    let online = true;
    const first = setup({
      store,
      isOnline: () => online,
      put: vi.fn(async () => {
        online = false; // signal drops right after PUT finishes
      }),
    });

    first.uploader.add([file('drop-after-put.jpg')]);
    await first.settled();

    expect(first.uploader.items[0]?.status).toBe('waiting_online');
    expect(store.records.size).toBe(1);
    expect([...store.records.values()][0]?.mediaId).toBe('M1');
    expect(first.deps.api.completeUpload).not.toHaveBeenCalled();

    // Simulate page reload in a fresh Uploader instance once signal returns.
    online = true;
    const second = setup({
      store,
      isOnline: () => online,
      createPreview: () => 'blob:restored',
    });
    await second.uploader.restore();
    await second.settled();

    expect(second.deps.api.initUpload).not.toHaveBeenCalled();
    expect(second.deps.put).not.toHaveBeenCalled();
    expect(second.deps.api.completeUpload).toHaveBeenCalledWith('M1');
    expect(second.uploader.items[0]?.status).toBe('done');
    expect(second.uploader.items[0]?.previewUrl).toBe('blob:restored');
    expect(store.records.size).toBe(0);
  });

  it('clears persisted mediaId when complete returns 404 (lost device cookie) so retry restarts cleanly', async () => {
    const store = createMemoryStore();
    let completeCalls = 0;
    const t = setup({
      store,
      isOnline: () => true,
      api: {
        initUpload: vi.fn(async () => ({
          mediaId: completeCalls === 0 ? 'M1' : 'M2',
          upload: { url: 'https://storage/put', method: 'PUT' as const, headers: { 'Content-Type': 'image/jpeg' } },
        })),
        completeUpload: vi.fn(async (mediaId: string) => {
          completeCalls++;
          if (completeCalls === 1) throw apiError(404, 'not_found', 'Not found');
          return { mediaId, status: 'pending' as const };
        }),
      },
    });

    t.uploader.add([file('lost-cookie.jpg')]);
    await t.settled();

    expect(t.uploader.items[0]?.status).toBe('failed');
    expect([...store.records.values()][0]?.mediaId).toBeUndefined();

    t.uploader.retry(t.uploader.items[0]!.id);
    await t.settled();

    expect(t.uploader.items[0]?.status).toBe('done');
    expect(t.deps.api.initUpload).toHaveBeenCalledTimes(2);
    expect(store.records.size).toBe(0);
  });

  it('removes persisted record when a waiting item is dismissed or permanently rejected', async () => {
    const store = createMemoryStore();
    const t = setup({
      store,
      isOnline: () => false,
    });
    t.uploader.add([file('dismiss-me.jpg')]);
    await t.settled();
    expect(store.records.size).toBe(1);

    t.uploader.remove(t.uploader.items[0]!.id);
    await new Promise((r) => setTimeout(r, 0));
    expect(store.records.size).toBe(0);

    // Permanent 422 rejection while online also cleans up the persisted record.
    const t2 = setup({
      store,
      isOnline: () => true,
      api: {
        initUpload: vi.fn(async () => ({
          mediaId: 'M9',
          upload: { url: 'https://storage/put/M9', method: 'PUT' as const, headers: { 'Content-Type': 'image/jpeg' } },
        })),
        completeUpload: vi.fn(async () => {
          throw apiError(422, 'upload_rejected', 'Unsupported image');
        }),
      },
    });
    t2.uploader.add([file('bad.jpg')]);
    await t2.settled();
    expect(t2.uploader.items[0]?.status).toBe('failed');
    expect(store.records.size).toBe(0);
  });

  it('still uploads in memory when the persistent store throws (e.g. Private Mode / quota full)', async () => {
    const brokenStore: UploadQueueStore = {
      load: vi.fn(async () => {
        throw new Error('SecurityError');
      }),
      put: vi.fn(async () => {
        throw new Error('QuotaExceededError');
      }),
      remove: vi.fn(async () => {
        throw new Error('SecurityError');
      }),
    };
    const t = setup({ store: brokenStore, isOnline: () => true });
    await t.uploader.restore();
    t.uploader.add([file('ok.jpg')]);
    await t.settled();

    expect(t.uploader.items[0]?.status).toBe('done');
  });
});
