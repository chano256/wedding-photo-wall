import { describe, expect, it } from 'vitest';
import { createStaleUploadCleanup } from '../src/cleanup';
import { newMediaId } from '../src/ids';
import { createLogger } from '../src/logger';
import { seedTables } from '../src/tables';
import { freshDb } from './helpers';
import { MemoryStorage, SAMPLE_BYTES } from './memory-storage';

const T0 = 1_800_000_000_000;
const logger = createLogger('silent');

describe('createStaleUploadCleanup', () => {
  function setup(staleAfterMs = 30 * 60_000) {
    const db = freshDb();
    const storage = new MemoryStorage();
    const clock = { now: T0 };
    const tableId = seedTables(db, { count: 1 }).created[0]!.id;

    let seq = 0;
    function addRow(opts: { status?: string; createdAt?: number; featured?: boolean; withObject?: boolean } = {}) {
      const createdAt = opts.createdAt ?? T0;
      const id = newMediaId(createdAt + ++seq);
      const rawKey = `raw/${id}.jpg`;
      db.prepare(
        `INSERT INTO media (id, seating_table_id, device_id, kind, status, is_featured, content_type, raw_key, size_bytes, created_at)
         VALUES (?, ?, ?, 'photo', ?, ?, 'image/jpeg', ?, 100, ?)`,
      ).run(
        id,
        opts.featured ? null : tableId,
        opts.featured ? null : 'dev-1',
        opts.status ?? 'uploading',
        opts.featured ? 1 : 0,
        rawKey,
        createdAt,
      );
      if (opts.withObject !== false) {
        storage.objects.set(rawKey, { body: SAMPLE_BYTES.jpeg, contentType: 'image/jpeg' });
      }
      return { id, rawKey };
    }

    const statusOf = (id: string) =>
      (db.prepare('SELECT status FROM media WHERE id = ?').get(id) as { status: string }).status;

    const cleanup = createStaleUploadCleanup({
      db,
      storage,
      logger,
      now: () => clock.now,
      staleAfterMs,
      intervalMs: 10,
    });

    return { db, storage, clock, addRow, statusOf, cleanup };
  }

  it('expires stale uploading rows, deletes orphaned objects, and leaves fresh or completed rows alone', async () => {
    const t = setup(30 * 60_000);
    const stale1 = t.addRow({ createdAt: T0 - 31 * 60_000 });
    const staleFeatured = t.addRow({ createdAt: T0 - 45 * 60_000, featured: true });
    const fresh = t.addRow({ createdAt: T0 - 10 * 60_000 });
    const pending = t.addRow({ status: 'pending', createdAt: T0 - 60 * 60_000 });
    const approved = t.addRow({ status: 'approved', createdAt: T0 - 60 * 60_000 });

    const res = await t.cleanup.runOnce();
    expect(res).toEqual({ expired: 2, failed: 0 });

    expect(t.statusOf(stale1.id)).toBe('rejected');
    expect(t.statusOf(staleFeatured.id)).toBe('rejected');
    expect(t.storage.objects.has(stale1.rawKey)).toBe(false);
    expect(t.storage.objects.has(staleFeatured.rawKey)).toBe(false);

    expect(t.statusOf(fresh.id)).toBe('uploading');
    expect(t.statusOf(pending.id)).toBe('pending');
    expect(t.statusOf(approved.id)).toBe('approved');
    expect(t.storage.objects.has(fresh.rawKey)).toBe(true);
    expect(t.storage.objects.has(pending.rawKey)).toBe(true);
    expect(t.storage.objects.has(approved.rawKey)).toBe(true);
  });

  it('rolls back status when storage removal fails and retries on the next pass', async () => {
    const t = setup(30 * 60_000);
    const stale = t.addRow({ createdAt: T0 - 40 * 60_000 });
    t.storage.failRemoveKeys.add(stale.rawKey);

    const first = await t.cleanup.runOnce();
    expect(first).toEqual({ expired: 0, failed: 1 });
    expect(t.statusOf(stale.id)).toBe('uploading');
    expect(t.storage.objects.has(stale.rawKey)).toBe(true);

    t.storage.failRemoveKeys.delete(stale.rawKey);
    const second = await t.cleanup.runOnce();
    expect(second).toEqual({ expired: 1, failed: 0 });
    expect(t.statusOf(stale.id)).toBe('rejected');
    expect(t.storage.objects.has(stale.rawKey)).toBe(false);
  });

  it('runs periodically when started and stops cleanly', async () => {
    const t = setup(1000);
    const stale = t.addRow({ createdAt: T0 - 2000 });

    t.cleanup.start();
    while (t.statusOf(stale.id) !== 'rejected') {
      await new Promise((r) => setTimeout(r, 10));
    }
    await t.cleanup.stop();
    expect(t.storage.objects.has(stale.rawKey)).toBe(false);
  });
});
