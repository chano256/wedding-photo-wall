import type {
  MediaKind,
  MediaStatus,
  UploadCompleteResponse,
  UploadInit,
  UploadInitResponse,
} from '@wedding/shared';
import { ApiError, PutError, UploadError } from './errors';

export type ItemStatus = 'queued' | 'preparing' | 'uploading' | 'finishing' | 'done' | 'failed';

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
  onComplete?: (result: UploadCompleteResponse) => void;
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
  file: File;
  caption?: string;
  prepared?: PreparedFile;
  /** Set once the file is safely in storage; a retry then only needs to call "complete". */
  mediaId?: string;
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

  constructor(private readonly deps: UploaderDeps<TInit>) {
    this.concurrency = deps.concurrency ?? 2;
    this.maxAttempts = deps.maxAttempts ?? 5;
    this.random = deps.random ?? Math.random;
  }

  get items(): UploadItem[] {
    return this.entries.map((e) => ({ ...e.item }));
  }

  /** True while anything is still queued or in flight. */
  get busy(): boolean {
    return this.entries.some((e) => e.item.status !== 'done' && e.item.status !== 'failed');
  }

  subscribe(listener: (items: UploadItem[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.items);
    return () => this.listeners.delete(listener);
  }

  add(files: File[], options?: { caption?: string }): void {
    const caption = options?.caption?.trim() || undefined;
    for (const file of files) {
      this.entries.push({
        file,
        caption,
        item: { id: this.nextId++, name: file.name, kind: null, status: 'queued', progress: 0 },
      });
    }
    this.emit();
    this.pump();
  }

  retry(id: number): void {
    const entry = this.entries.find((e) => e.item.id === id);
    if (!entry || entry.item.status !== 'failed') return;
    this.patch(entry.item, { status: 'queued', progress: 0, error: undefined });
    this.pump();
  }

  /** Dismiss a finished or failed item from the list. */
  remove(id: number): void {
    const index = this.entries.findIndex((e) => e.item.id === id);
    const entry = this.entries[index];
    if (!entry || !['done', 'failed', 'queued'].includes(entry.item.status)) return;
    this.release(entry.item);
    this.entries.splice(index, 1);
    this.emit();
  }

  dispose(): void {
    for (const entry of this.entries) this.release(entry.item);
    this.listeners.clear();
  }

  /* ------------------------------------------------------------------ */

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
    this.patch(item, { status: entry.mediaId ? 'finishing' : 'preparing', progress: 0, error: undefined });
    try {
      if (!entry.mediaId) {
        entry.prepared ??= await this.deps.prepare(file);
        this.patch(item, { kind: entry.prepared.kind, previewUrl: entry.prepared.previewUrl });
        entry.mediaId = await this.send(item, entry.prepared, entry.caption);
      }
      this.patch(item, { status: 'finishing', progress: 1 });
      const result = await this.complete(entry.mediaId);
      entry.prepared = undefined; // free the resized photo
      this.patch(item, { status: 'done', resultStatus: result.status });
      this.deps.onComplete?.(result);
    } catch (error) {
      // The server forgot this upload (e.g. the device cookie was cleared): start over on retry.
      if (error instanceof UploadError && error.code === 'lost') entry.mediaId = undefined;
      this.patch(item, { status: 'failed', error: toFailure(error) });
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
          if (++attempt >= this.maxAttempts) throw new UploadError('network', NETWORK_MESSAGE, true);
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
          if (++attempt >= this.maxAttempts) throw new UploadError('network', NETWORK_MESSAGE, true);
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
          if (++attempt >= this.maxAttempts) throw new UploadError('network', NETWORK_MESSAGE, true);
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
