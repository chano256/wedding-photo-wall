import type {
  MediaKind,
  MediaStatus,
  UploadCompleteResponse,
  UploadInit,
  UploadInitResponse,
} from '@wedding/shared';
import { ApiError, PutError, UploadError } from './errors';
import type { UploadQueueStore } from './upload-store';

export type ItemStatus = 'queued' | 'preparing' | 'waiting_online' | 'uploading' | 'finishing' | 'done' | 'failed';

export interface ItemFailure {
  code: string;
  message: string;
  /** Whether "Try again" can help. */
  retryable: boolean;
}

export interface UploadItem {
  id: number;
  name: string;
  kind: MediaKind | null;
  status: ItemStatus;
  /** Upload progress, 0..1. */
  progress: number;
  previewUrl?: string;
  /** Server-side status once done (pending, approved, processing). */
  resultStatus?: MediaStatus;
  error?: ItemFailure;
}

/** A file made ready for upload: photos resized to JPEG, videos checked. */
export interface PreparedFile {
  blob: Blob;
  kind: MediaKind;
  contentType: string;
  previewUrl?: string;
}

export interface UploadInitInput {
  kind: MediaKind;
  contentType: string;
  sizeBytes: number;
  caption?: string;
}

export interface UploaderDeps<TInit = UploadInit> {
  tableCode?: string;
  buildInit?: (input: UploadInitInput) => TInit;
  api: {
    initUpload(body: TInit): Promise<UploadInitResponse>;
    completeUpload(mediaId: string): Promise<UploadCompleteResponse>;
  };
  /** Resize / validate a file. Throws UploadError with a guest-friendly message. */
  prepare(file: File): Promise<PreparedFile>;
  /** PUT the blob straight to storage. Throws PutError. */
  put(url: string, headers: Record<string, string>, blob: Blob, onProgress: (fraction: number) => void): Promise<void>;
  sleep(ms: number): Promise<void>;
  random?: () => number;
  /** Files processed at once. Default 2. */
  concurrency?: number;
  /** Attempts for transient failures (network, 5xx). Default 5. */
  maxAttempts?: number;
  releasePreview?: (url: string) => void;
  createPreview?: (blob: Blob) => string;
  onComplete?: (result: UploadCompleteResponse) => void;
  /** Optional persistent offline queue (e.g. IndexedDB). */
  store?: UploadQueueStore;
  /** Returns false when the browser is known to be offline. */
  isOnline?: () => boolean;
  now?: () => number;
}

const NETWORK_MESSAGE = 'The upload did not go through. Please check your connection and try again.';
const GENERIC_MESSAGE = 'Something went wrong with that upload. Please try again.';
/** A rejected signed URL (expired, refused) is replaced with a fresh one this many times. */
const MAX_URL_RESTARTS = 2;
const MAX_RATE_LIMIT_WAITS = 5;
const MAX_RATE_LIMIT_WAIT_SECONDS = 60;
const INCOMPLETE_RETRY_DELAY_MS = 1000;

const isTransient = (error: ApiError) => error.status === 0 || error.status >= 500;

interface Entry {
  item: UploadItem;
  file?: File;
  caption?: string;
  prepared?: PreparedFile;
  /** Set once the file is safely in storage; a retry then only needs to call "complete". */
  mediaId?: string;
  /** Key in `UploadQueueStore` when persisted for offline recovery. */
  storageKey?: string;
  createdAt: number;
}

/**
 * Upload queue: prepares files, uploads them straight to storage and tells the server when each
 * is done. Pure logic with injected dependencies (no DOM), so every retry path is unit-tested.
 */
export class Uploader<TInit = UploadInit> {
  private entries: Entry[] = [];
  private listeners = new Set<(items: UploadItem[]) => void>();
  private nextId = 1;
  private running = 0;
  private readonly concurrency: number;
  private readonly maxAttempts: number;
  private readonly random: () => number;
  private readonly now: () => number;

  constructor(private readonly deps: UploaderDeps<TInit>) {
    this.concurrency = deps.concurrency ?? 2;
    this.maxAttempts = deps.maxAttempts ?? 5;
    this.random = deps.random ?? Math.random;
    this.now = deps.now ?? Date.now;
  }

  get items(): UploadItem[] {
    return this.entries.map((e) => ({ ...e.item }));
  }

  /** True while anything is actively queued or in flight (excludes items paused waiting for signal). */
  get busy(): boolean {
    return this.entries.some(
      (e) => e.item.status !== 'done' && e.item.status !== 'failed' && e.item.status !== 'waiting_online',
    );
  }

  /** Number of items currently paused waiting for network signal. */
  get waitingCount(): number {
    return this.entries.filter((e) => e.item.status === 'waiting_online').length;
  }

  subscribe(listener: (items: UploadItem[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.items);
    return () => this.listeners.delete(listener);
  }

  /** Load any previously saved items from the persistent store and resume if online. */
  async restore(): Promise<void> {
    if (!this.deps.store || !this.deps.tableCode) return;
    let records;
    try {
      records = await this.deps.store.load(this.deps.tableCode);
    } catch {
      return;
    }
    if (records.length === 0) return;

    const offline = this.isOffline();
    let added = false;
    for (const rec of records) {
      if (this.entries.some((e) => e.storageKey === rec.key)) continue;
      const previewUrl = rec.kind === 'photo' ? this.deps.createPreview?.(rec.blob) : undefined;
      const prepared: PreparedFile = {
        blob: rec.blob,
        kind: rec.kind,
        contentType: rec.contentType,
        previewUrl,
      };
      this.entries.push({
        prepared,
        mediaId: rec.mediaId,
        storageKey: rec.key,
        createdAt: rec.createdAt,
        item: {
          id: this.nextId++,
          name: rec.name,
          kind: rec.kind,
          status: offline ? 'waiting_online' : 'queued',
          progress: rec.mediaId ? 1 : 0,
          previewUrl,
        },
      });
      added = true;
    }

    if (added) {
      this.emit();
      if (!offline) this.pump();
    }
  }

  add(files: File[], options?: { caption?: string }): void {
    const caption = options?.caption?.trim() || undefined;
    const createdAt = this.now();
    for (const file of files) {
      this.entries.push({
        file,
        caption,
        createdAt,
        item: { id: this.nextId++, name: file.name, kind: null, status: 'queued', progress: 0 },
      });
    }
    this.emit();
    this.pump();
  }

  retry(id: number): void {
    const entry = this.entries.find((e) => e.item.id === id);
    if (!entry || (entry.item.status !== 'failed' && entry.item.status !== 'waiting_online')) return;
    this.patch(entry.item, { status: 'queued', progress: entry.mediaId ? 1 : 0, error: undefined });
    this.pump();
  }

  /** Resume all items paused waiting for signal (e.g. on browser `online` or tab visibility). */
  resumeWaiting(): void {
    if (this.isOffline()) return;
    let changed = false;
    for (const entry of this.entries) {
      if (entry.item.status === 'waiting_online') {
        entry.item.status = 'queued';
        entry.item.error = undefined;
        changed = true;
      }
    }
    if (changed) {
      this.emit();
      this.pump();
    }
  }

  /** Dismiss a finished, failed, queued, or waiting item from the list. */
  remove(id: number): void {
    const index = this.entries.findIndex((e) => e.item.id === id);
    const entry = this.entries[index];
    if (!entry || !['done', 'failed', 'queued', 'waiting_online'].includes(entry.item.status)) return;
    this.release(entry.item);
    void this.unpersist(entry);
    this.entries.splice(index, 1);
    this.emit();
  }

  dispose(): void {
    for (const entry of this.entries) this.release(entry.item);
    this.listeners.clear();
  }

  /* ------------------------------------------------------------------ */

  private isOffline(): boolean {
    return this.deps.isOnline ? !this.deps.isOnline() : false;
  }

  private get offlineAware(): boolean {
    return Boolean(this.deps.store || this.deps.isOnline);
  }

  private async persist(entry: Entry): Promise<boolean> {
    if (!this.deps.store || !this.deps.tableCode || !entry.prepared) return false;
    entry.storageKey ??= `${entry.createdAt}-${Math.floor(this.random() * 1e9).toString(36)}-${entry.item.id}`;
    try {
      return await this.deps.store.put({
        key: entry.storageKey,
        tableCode: this.deps.tableCode,
        name: entry.item.name,
        kind: entry.prepared.kind,
        contentType: entry.prepared.contentType,
        blob: entry.prepared.blob,
        mediaId: entry.mediaId,
        createdAt: entry.createdAt,
      });
    } catch {
      return false;
    }
  }

  private async unpersist(entry: Entry): Promise<void> {
    if (!this.deps.store || !entry.storageKey) return;
    const key = entry.storageKey;
    entry.storageKey = undefined;
    try {
      await this.deps.store.remove(key);
    } catch {
      // Ignore cleanup errors.
    }
  }

  private pump(): void {
    while (this.running < this.concurrency) {
      const next = this.entries.find((e) => e.item.status === 'queued');
      if (!next) return;
      this.running++;
      void this.run(next).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private async run(entry: Entry): Promise<void> {
    const { item, file } = entry;
    // Leave "queued" synchronously so pump() never starts the same file twice.
    this.patch(item, { status: entry.mediaId ? 'finishing' : 'preparing', progress: entry.mediaId ? 1 : 0, error: undefined });
    try {
      if (!entry.prepared) {
        if (!file) throw new UploadError('lost', GENERIC_MESSAGE, false);
        entry.prepared = await this.deps.prepare(file);
        this.patch(item, { kind: entry.prepared.kind, previewUrl: entry.prepared.previewUrl });
        await this.persist(entry);
      }
      if (this.isOffline()) {
        this.patch(item, { status: 'waiting_online', progress: entry.mediaId ? 1 : 0, error: undefined });
        return;
      }
      if (!entry.mediaId) {
        entry.mediaId = await this.send(item, entry.prepared, entry.caption);
        await this.persist(entry);
      }
      if (this.isOffline()) {
        this.patch(item, { status: 'waiting_online', progress: 1, error: undefined });
        return;
      }
      this.patch(item, { status: 'finishing', progress: 1 });
      const result = await this.complete(entry.mediaId);
      entry.prepared = undefined; // free the resized photo
      await this.unpersist(entry);
      this.patch(item, { status: 'done', resultStatus: result.status });
      this.deps.onComplete?.(result);
    } catch (error) {
      // The server forgot this upload (e.g. the device cookie was cleared): start over on retry.
      if (error instanceof UploadError && error.code === 'lost') {
        entry.mediaId = undefined;
        await this.persist(entry);
      }
      if (this.offlineAware && ((error instanceof UploadError && error.code === 'network') || this.isOffline())) {
        this.patch(item, { status: 'waiting_online', progress: entry.mediaId ? 1 : 0, error: undefined });
        return;
      }
      const failure = toFailure(error);
      if (!failure.retryable) await this.unpersist(entry);
      this.patch(item, { status: 'failed', error: failure });
    }
  }

  /** init + PUT. Returns the media id once the file is in storage. */
  private async send(item: UploadItem, prepared: PreparedFile, caption?: string): Promise<string> {
    let restarts = 0;
    for (;;) {
      this.patch(item, { status: 'uploading', progress: 0 });
      const init = await this.init(prepared, caption);
      try {
        await this.putFile(item, init, prepared.blob);
        return init.mediaId;
      } catch (error) {
        // Storage refused the signed URL (expired or invalid): ask for a fresh one.
        if (error instanceof PutError && error.status >= 400 && error.status < 500 && restarts < MAX_URL_RESTARTS) {
          restarts++;
          continue;
        }
        throw error;
      }
    }
  }

  private async init(prepared: PreparedFile, caption?: string): Promise<UploadInitResponse> {
    let attempt = 0;
    let rateLimited = 0;
    const body = this.deps.buildInit
      ? this.deps.buildInit({
          kind: prepared.kind,
          contentType: prepared.contentType,
          sizeBytes: prepared.blob.size,
          caption,
        })
      : ({
          tableCode: this.deps.tableCode!,
          kind: prepared.kind,
          contentType: prepared.contentType,
          sizeBytes: prepared.blob.size,
        } as unknown as TInit);
    for (;;) {
      try {
        return await this.deps.api.initUpload(body);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.status === 429) {
          if (++rateLimited > MAX_RATE_LIMIT_WAITS) throw new UploadError('rate_limited', error.message, true);
          await this.deps.sleep(Math.min(error.retryAfterSeconds ?? 5, MAX_RATE_LIMIT_WAIT_SECONDS) * 1000);
          continue;
        }
        if (isTransient(error)) {
          if (this.isOffline() || ++attempt >= this.maxAttempts) throw new UploadError('network', NETWORK_MESSAGE, true);
          await this.deps.sleep(this.backoff(attempt));
          continue;
        }
        if (error.code === 'uploads_paused') throw new UploadError('uploads_paused', error.message, true);
        throw new UploadError(error.code, error.message, false);
      }
    }
  }

  private async putFile(item: UploadItem, init: UploadInitResponse, blob: Blob): Promise<void> {
    let attempt = 0;
    for (;;) {
      try {
        await this.deps.put(init.upload.url, init.upload.headers, blob, (fraction) =>
          this.patch(item, { progress: fraction }),
        );
        return;
      } catch (error) {
        if (error instanceof PutError && (error.status === 0 || error.status >= 500)) {
          if (this.isOffline() || ++attempt >= this.maxAttempts) throw new UploadError('network', NETWORK_MESSAGE, true);
          this.patch(item, { progress: 0 });
          await this.deps.sleep(this.backoff(attempt));
          continue;
        }
        throw error;
      }
    }
  }

  private async complete(mediaId: string): Promise<UploadCompleteResponse> {
    let attempt = 0;
    for (;;) {
      try {
        return await this.deps.api.completeUpload(mediaId);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        const notThereYet = error.status === 409 && error.code === 'upload_incomplete';
        if (notThereYet || isTransient(error)) {
          if ((!notThereYet && this.isOffline()) || ++attempt >= this.maxAttempts) {
            throw new UploadError('network', NETWORK_MESSAGE, true);
          }
          await this.deps.sleep(notThereYet ? INCOMPLETE_RETRY_DELAY_MS : this.backoff(attempt));
          continue;
        }
        if (error.status === 422) throw new UploadError('rejected', error.message, false);
        if (error.status === 404) throw new UploadError('lost', GENERIC_MESSAGE, true);
        throw new UploadError(error.code, error.message, false);
      }
    }
  }

  /** Exponential backoff (1s, 2s, 4s, 8s) with jitter so 200 phones do not retry in lockstep. */
  private backoff(attempt: number): number {
    return Math.min(1000 * 2 ** (attempt - 1), 8000) * (0.75 + this.random() * 0.5);
  }

  private patch(item: UploadItem, changes: Partial<UploadItem>): void {
    Object.assign(item, changes);
    this.emit();
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.items;
    for (const listener of this.listeners) listener(snapshot);
  }

  private release(item: UploadItem): void {
    if (item.previewUrl) this.deps.releasePreview?.(item.previewUrl);
    item.previewUrl = undefined;
  }
}

function toFailure(error: unknown): ItemFailure {
  if (error instanceof UploadError) return { code: error.code, message: error.message, retryable: error.retryable };
  if (error instanceof ApiError) return { code: error.code, message: error.message, retryable: isTransient(error) };
  if (error instanceof PutError) return { code: 'upload_failed', message: GENERIC_MESSAGE, retryable: true };
  return { code: 'unknown', message: GENERIC_MESSAGE, retryable: true };
}
