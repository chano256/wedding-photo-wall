import { describe, expect, it } from 'vitest';
import {
  canFitInQueue,
  createIndexedDbUploadStore,
  isInAppBrowser,
  isRecordStale,
  MAX_QUEUED_BYTES,
  MAX_QUEUED_ITEMS,
  readSentSummary,
  recordSentUpload,
  STALE_RECORD_MS,
} from '../src/lib/upload-store';

const rec = (key: string, kind: 'photo' | 'video', size: number) => ({
  key,
  kind,
  blob: { size } as Blob,
});

describe('canFitInQueue', () => {
  it('allows up to MAX_QUEUED_ITEMS photos within the byte budget', () => {
    const existing = [
      rec('1', 'photo', 300_000),
      rec('2', 'photo', 300_000),
      rec('3', 'photo', 300_000),
    ];
    expect(canFitInQueue(existing, rec('4', 'photo', 300_000))).toBe(true);
    expect(canFitInQueue([...existing, rec('4', 'photo', 300_000)], rec('5', 'photo', 300_000))).toBe(false);
    expect(MAX_QUEUED_ITEMS).toBe(4);
  });

  it('allows at most 1 video in the offline queue', () => {
    const existing = [rec('v1', 'video', 10 * 1024 * 1024)];
    expect(canFitInQueue(existing, rec('p1', 'photo', 300_000))).toBe(true);
    expect(canFitInQueue(existing, rec('v2', 'video', 5 * 1024 * 1024))).toBe(false);
  });

  it('enforces the total byte budget', () => {
    const existing = [rec('v1', 'video', MAX_QUEUED_BYTES - 1000)];
    expect(canFitInQueue(existing, rec('p1', 'photo', 1000))).toBe(true);
    expect(canFitInQueue(existing, rec('p2', 'photo', 1001))).toBe(false);
  });

  it('allows updating an existing key in place (e.g. persisting mediaId)', () => {
    const existing = [
      rec('1', 'photo', 300_000),
      rec('2', 'photo', 300_000),
      rec('3', 'photo', 300_000),
      rec('4', 'video', 20 * 1024 * 1024),
    ];
    expect(canFitInQueue(existing, rec('4', 'video', 20 * 1024 * 1024))).toBe(true);
  });
});

describe('isRecordStale', () => {
  it('flags records older than 24 hours or with invalid timestamps', () => {
    const now = 1_700_000_000_000;
    expect(isRecordStale(now - 1000, now)).toBe(false);
    expect(isRecordStale(now - STALE_RECORD_MS, now)).toBe(false);
    expect(isRecordStale(now - STALE_RECORD_MS - 1, now)).toBe(true);
    expect(isRecordStale(Number.NaN, now)).toBe(true);
  });
});

describe('isInAppBrowser', () => {
  it('detects common social and Android in-app WebViews', () => {
    expect(isInAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile/15E148 [FBAN/FBIOS;FBAV/430.0]')).toBe(true);
    expect(isInAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Instagram 301.0.0')).toBe(true);
    expect(isInAppBrowser('WhatsApp/2.23.18.78 i')).toBe(true);
    expect(
      isInAppBrowser('Mozilla/5.0 (Linux; Android 13; SM-A145F; wv) AppleWebKit/537.36 Chrome/116.0 Mobile Safari/537.36'),
    ).toBe(true);
  });

  it('returns false for standard Chrome and Safari browsers', () => {
    expect(
      isInAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'),
    ).toBe(false);
    expect(
      isInAppBrowser('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36'),
    ).toBe(false);
  });
});

describe('createIndexedDbUploadStore fallback', () => {
  it('degrades gracefully when indexedDB is unavailable', async () => {
    const store = createIndexedDbUploadStore();
    expect(await store.load('table1')).toEqual([]);
    expect(
      await store.put({
        key: 'k1',
        tableCode: 'table1',
        name: 'a.jpg',
        kind: 'photo',
        contentType: 'image/jpeg',
        blob: { size: 100 } as Blob,
        createdAt: Date.now(),
      }),
    ).toBe(false);
    await expect(store.remove('k1')).resolves.toBeUndefined();
  });
});

describe('sent upload summary cache', () => {
  it('counts sent uploads per table and resets after 24 hours', () => {
    const data = new Map<string, string>();
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => data.set(k, v),
      },
    });
    try {
      const t0 = 1_700_000_000_000;
      expect(readSentSummary('tbl1', t0)).toBeNull();
      expect(recordSentUpload('tbl1', t0)).toEqual({ count: 1, lastSentAt: t0 });
      expect(recordSentUpload('tbl1', t0 + 1000)).toEqual({ count: 2, lastSentAt: t0 + 1000 });
      expect(readSentSummary('tbl1', t0 + 5000)).toEqual({ count: 2, lastSentAt: t0 + 1000 });
      expect(readSentSummary('tbl1', t0 + STALE_RECORD_MS + 2000)).toBeNull();
      expect(recordSentUpload('tbl1', t0 + STALE_RECORD_MS + 2000)).toEqual({
        count: 1,
        lastSentAt: t0 + STALE_RECORD_MS + 2000,
      });
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prev });
    }
  });
});
