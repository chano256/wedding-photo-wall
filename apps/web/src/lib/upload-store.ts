import type { MediaKind } from '@wedding/shared';

export const MAX_QUEUED_ITEMS = 4;
export const MAX_QUEUED_VIDEOS = 1;
export const MAX_QUEUED_BYTES = 60 * 1024 * 1024;
export const STALE_RECORD_MS = 24 * 60 * 60 * 1000;

const DB_NAME = 'wedding-upload-queue';
const DB_VERSION = 1;
const STORE_NAME = 'items';
const TABLE_INDEX = 'by_table';
const TABLE_CACHE_PREFIX = 'wedding:table:';
const SENT_CACHE_PREFIX = 'wedding:sent:';

export interface StoredUploadRecord {
  key: string;
  tableCode: string;
  name: string;
  kind: MediaKind;
  contentType: string;
  blob: Blob;
  mediaId?: string;
  createdAt: number;
}

export interface UploadQueueStore {
  load(tableCode: string): Promise<StoredUploadRecord[]>;
  put(record: StoredUploadRecord): Promise<boolean>;
  remove(key: string): Promise<void>;
}

export interface CachedTableInfo {
  label: string;
  themeAccent: string;
}

export interface SentSummary {
  count: number;
  lastSentAt: number;
}

export function isRecordStale(createdAt: number, now = Date.now()): boolean {
  return !Number.isFinite(createdAt) || now - createdAt > STALE_RECORD_MS;
}

/**
 * Checks whether `incoming` fits inside the local offline queue caps for a table.
 * Updating an existing record with the same `key` (e.g. saving `mediaId`) is always allowed
 * as long as total size stays within bounds.
 */
export function canFitInQueue(
  existing: ReadonlyArray<Pick<StoredUploadRecord, 'key' | 'kind' | 'blob'>>,
  incoming: Pick<StoredUploadRecord, 'key' | 'kind' | 'blob'>,
): boolean {
  const others = existing.filter((r) => r.key !== incoming.key);
  if (others.length + 1 > MAX_QUEUED_ITEMS) return false;
  const videos = others.filter((r) => r.kind === 'video').length + (incoming.kind === 'video' ? 1 : 0);
  if (videos > MAX_QUEUED_VIDEOS) return false;
  const totalBytes = others.reduce((sum, r) => sum + (r.blob?.size ?? 0), 0) + (incoming.blob?.size ?? 0);
  return totalBytes <= MAX_QUEUED_BYTES;
}

const IN_APP_BROWSER_PATTERN = /\b(FBAN|FBAV|Instagram|WhatsApp|Line\/|Twitter|Snapchat|Musical_ly|BytedanceWebview)\b|; wv\)/i;

/** Detects common social / QR-scanner in-app WebViews that may clear IndexedDB when closed. */
export function isInAppBrowser(userAgent: string): boolean {
  return IN_APP_BROWSER_PATTERN.test(userAgent);
}

export function readCachedTableInfo(tableCode: string): CachedTableInfo | null {
  try {
    const raw = globalThis.localStorage?.getItem(`${TABLE_CACHE_PREFIX}${tableCode}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedTableInfo>;
    if (typeof parsed.label !== 'string' || typeof parsed.themeAccent !== 'string') return null;
    return { label: parsed.label, themeAccent: parsed.themeAccent };
  } catch {
    return null;
  }
}

export function writeCachedTableInfo(tableCode: string, info: CachedTableInfo): void {
  try {
    globalThis.localStorage?.setItem(`${TABLE_CACHE_PREFIX}${tableCode}`, JSON.stringify(info));
  } catch {
    // Private browsing / quota exceeded: ignore and continue without cache.
  }
}

export function readSentSummary(tableCode: string, now = Date.now()): SentSummary | null {
  try {
    const raw = globalThis.localStorage?.getItem(`${SENT_CACHE_PREFIX}${tableCode}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SentSummary>;
    if (
      typeof parsed.count !== 'number' ||
      !Number.isInteger(parsed.count) ||
      parsed.count <= 0 ||
      typeof parsed.lastSentAt !== 'number' ||
      isRecordStale(parsed.lastSentAt, now)
    ) {
      return null;
    }
    return { count: parsed.count, lastSentAt: parsed.lastSentAt };
  } catch {
    return null;
  }
}

export function recordSentUpload(tableCode: string, now = Date.now()): SentSummary {
  const prev = readSentSummary(tableCode, now);
  const next: SentSummary = { count: (prev?.count ?? 0) + 1, lastSentAt: now };
  try {
    globalThis.localStorage?.setItem(`${SENT_CACHE_PREFIX}${tableCode}`, JSON.stringify(next));
  } catch {
    // Ignore storage failures in Private Browsing.
  }
  return next;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Browser IndexedDB-backed upload queue. Degrades gracefully to a no-op if IndexedDB is
 * unavailable or blocked (e.g. Safari Private Browsing or full disk).
 */
export function createIndexedDbUploadStore(options?: { now?: () => number }): UploadQueueStore {
  const now = options?.now ?? Date.now;
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  const openDb = (): Promise<IDBDatabase | null> => {
    if (typeof globalThis.indexedDB === 'undefined') return Promise.resolve(null);
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase | null>((resolve) => {
        try {
          const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
              const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
              store.createIndex(TABLE_INDEX, 'tableCode', { unique: false });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return dbPromise;
  };

  return {
    async load(tableCode: string): Promise<StoredUploadRecord[]> {
      try {
        const db = await openDb();
        if (!db) return [];
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const records = (await requestToPromise(store.index(TABLE_INDEX).getAll(tableCode))) as StoredUploadRecord[];
        const current = now();
        const fresh: StoredUploadRecord[] = [];
        for (const rec of records) {
          if (isRecordStale(rec.createdAt, current) || !rec.blob) {
            store.delete(rec.key);
          } else {
            fresh.push(rec);
          }
        }
        await transactionDone(tx);
        return fresh.sort((a, b) => a.createdAt - b.createdAt);
      } catch {
        return [];
      }
    },

    async put(record: StoredUploadRecord): Promise<boolean> {
      try {
        const db = await openDb();
        if (!db) return false;
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const existing = (await requestToPromise(
          store.index(TABLE_INDEX).getAll(record.tableCode),
        )) as StoredUploadRecord[];
        if (!canFitInQueue(existing, record)) {
          tx.abort();
          return false;
        }
        store.put(record);
        await transactionDone(tx);
        return true;
      } catch {
        return false;
      }
    },

    async remove(key: string): Promise<void> {
      try {
        const db = await openDb();
        if (!db) return;
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        await transactionDone(tx);
      } catch {
        // Ignore cleanup failures.
      }
    },
  };
}
