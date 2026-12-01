import { describe, expect, it } from 'vitest';
import { loadAdminConfig } from '../src/admin/config';
import { moderate } from '../src/admin/moderation';
import { createSessionToken, safeEqual, verifySessionToken } from '../src/admin/session';
import { FailureLimiter } from '../src/rate-limit';
import { freshDb } from './helpers';

describe('loadAdminConfig', () => {
  const good = { ADMIN_PASSCODE: 'correct-horse-battery' };

  it('is disabled unless a passcode is set, and a blank value counts as unset', () => {
    expect(loadAdminConfig({})).toEqual({ enabled: false });
    expect(loadAdminConfig({ ADMIN_PASSCODE: '' })).toEqual({ enabled: false });
  });

  it('is enabled with sensible defaults', () => {
    const config = loadAdminConfig(good);
    expect(config).toMatchObject({ enabled: true, passcode: 'correct-horse-battery', sessionTtlMs: 12 * 3_600_000 });
    if (config.enabled) expect(config.sessionSecret.length).toBe(32);
  });

  it('uses an explicit session secret and lifetime when given', () => {
    const config = loadAdminConfig({ ...good, ADMIN_SESSION_SECRET: 'x'.repeat(20), ADMIN_SESSION_HOURS: '2' });
    if (!config.enabled) throw new Error('expected enabled');
    expect(config.sessionSecret.toString()).toBe('x'.repeat(20));
    expect(config.sessionTtlMs).toBe(2 * 3_600_000);
  });

  it('ignores the old ADMIN_SECRET_PATH setting instead of failing', () => {
    expect(loadAdminConfig({ ...good, ADMIN_SECRET_PATH: 'abcdefghijkl' })).toMatchObject({ enabled: true });
    expect(loadAdminConfig({ ADMIN_SECRET_PATH: 'abcdefghijkl' })).toEqual({ enabled: false });
  });

  it('requires a long passcode, because anyone who can reach the page may try to guess it', () => {
    expect(() => loadAdminConfig({ ADMIN_PASSCODE: 'only-11-chrs' })).not.toThrow();
    expect(() => loadAdminConfig({ ADMIN_PASSCODE: 'too-short-1' })).toThrow(/ADMIN_PASSCODE.*12 characters/);
    expect(() => loadAdminConfig({ ...good, ADMIN_SESSION_SECRET: 'tiny' })).toThrow(/ADMIN_SESSION_SECRET/);
  });
});

describe('session tokens', () => {
  const secret = Buffer.from('s'.repeat(32));
  const hour = 3_600_000;

  it('verify until they expire', () => {
    const token = createSessionToken(secret, 1000, hour);
    expect(verifySessionToken(token, secret, 1000)).toBe(true);
    expect(verifySessionToken(token, secret, 1000 + hour - 1)).toBe(true);
    expect(verifySessionToken(token, secret, 1000 + hour)).toBe(false);
  });

  it('cannot be forged, extended or reused with another key', () => {
    const token = createSessionToken(secret, 1000, hour);
    const [expires, signature] = token.split('.');
    expect(verifySessionToken(`${Number(expires) + 999_999}.${signature}`, secret, 1000)).toBe(false); // extended
    expect(verifySessionToken(`${expires}.${signature!.slice(0, -2)}xx`, secret, 1000)).toBe(false); // bad signature
    expect(verifySessionToken(token, Buffer.from('t'.repeat(32)), 1000)).toBe(false); // other key
  });

  it('reject garbage', () => {
    for (const bad of [undefined, '', 'abc', 'a.b.c', '123.', '.sig', 'NaN.sig', '1e9.sig']) {
      expect(verifySessionToken(bad, secret, 1000)).toBe(false);
    }
  });
});

describe('safeEqual', () => {
  it('compares strings of any length', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });
});

describe('FailureLimiter', () => {
  it('locks for a fixed time after too many failures, then starts counting again from zero', () => {
    const limiter = new FailureLimiter(3, 10_000, 1000);
    expect(limiter.lockedForMs(0)).toBe(0);
    limiter.recordFailure(0);
    limiter.recordFailure(100);
    expect(limiter.lockedForMs(150)).toBe(0);
    limiter.recordFailure(200);
    expect(limiter.lockedForMs(300)).toBe(900);
    expect(limiter.lockedForMs(1200)).toBe(0); // the lock ends on its own
    limiter.recordFailure(1300);
    limiter.recordFailure(1400);
    expect(limiter.lockedForMs(1500)).toBe(0); // a fresh count: two failures are not enough
  });

  it('only counts failures that are close together', () => {
    const limiter = new FailureLimiter(3, 1000, 5000);
    limiter.recordFailure(0);
    limiter.recordFailure(600);
    limiter.recordFailure(1700); // the first two have aged out
    expect(limiter.lockedForMs(1800)).toBe(0);
  });

  it('forgets everything on reset', () => {
    const limiter = new FailureLimiter(2, 1000, 1000);
    limiter.recordFailure(0);
    limiter.recordFailure(1);
    expect(limiter.lockedForMs(2)).toBeGreaterThan(0);
    limiter.reset();
    expect(limiter.lockedForMs(2)).toBe(0);
  });
});

describe('moderate (database level)', () => {
  const insert = (db: ReturnType<typeof freshDb>, id: string, status: string, pinned: number | null = null) =>
    db
      .prepare(
        "INSERT INTO media (id, kind, status, is_featured, content_type, raw_key, pinned_at) VALUES (?, 'photo', ?, 1, 'image/jpeg', ?, ?)",
      )
      .run(id, status, `raw/${id}`, pinned);
  const statusOf = (db: ReturnType<typeof freshDb>, id: string) =>
    db.prepare('SELECT status, approved_at, pinned_at FROM media WHERE id = ?').get(id) as {
      status: string;
      approved_at: number | null;
      pinned_at: number | null;
    };

  it('only moves items from allowed states and reports what it skipped', () => {
    const db = freshDb();
    for (const [id, status] of [['a', 'pending'], ['b', 'hidden'], ['c', 'approved'], ['d', 'processing'], ['e', 'uploading'], ['f', 'rejected']]) insert(db, id!, status!);
    expect(moderate(db, ['a', 'b', 'c', 'd', 'e', 'f', 'missing'], 'approve', 500)).toEqual({ changed: 2, skipped: 5 });
    expect(statusOf(db, 'a')).toMatchObject({ status: 'approved', approved_at: 500 });
    expect(statusOf(db, 'b')).toMatchObject({ status: 'approved', approved_at: 500 });
    expect(['c', 'd', 'e', 'f'].map((id) => statusOf(db, id).status)).toEqual(['approved', 'processing', 'uploading', 'rejected']);
  });

  it('hiding clears a pin so a hidden item is never shown next', () => {
    const db = freshDb();
    insert(db, 'a', 'approved', 123);
    insert(db, 'b', 'hidden');
    expect(moderate(db, ['a', 'b'], 'hide', 1)).toEqual({ changed: 1, skipped: 1 });
    expect(statusOf(db, 'a')).toMatchObject({ status: 'hidden', pinned_at: null });
  });

  it('counts duplicate ids once', () => {
    const db = freshDb();
    insert(db, 'a', 'pending');
    expect(moderate(db, ['a', 'a', 'a'], 'approve', 1)).toEqual({ changed: 1, skipped: 0 });
  });
});
