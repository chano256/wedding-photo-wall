import { describe, expect, it } from 'vitest';
import { createStorage } from '../src/storage';
import { storageConfig } from './helpers';

describe('presigned URLs', () => {
  const storage = createStorage(storageConfig);

  it('are signed against the PUBLIC endpoint, not the internal one', async () => {
    const url = new URL(await storage.presignPut('raw/abc.jpg', 'image/jpeg'));
    expect(url.host).toBe('192.168.1.23:9000'); // reachable from a phone
    expect(url.host).not.toContain('storage'); // docker-internal hostname
    expect(url.pathname).toBe('/wedding-media/raw/abc.jpg'); // path-style addressing
    expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
  });

  it('do not carry SDK checksum parameters (breaks browser uploads on R2)', async () => {
    const put = await storage.presignPut('raw/abc.jpg', 'image/jpeg');
    const get = await storage.presignGet('web/abc.jpg');
    expect(put).not.toMatch(/checksum/i);
    expect(get).not.toMatch(/checksum/i);
  });

  it('honour custom expiry', async () => {
    const url = new URL(await storage.presignGet('web/abc.jpg', 120));
    expect(url.searchParams.get('X-Amz-Expires')).toBe('120');
  });

  it('fall back to the server endpoint when no public endpoint is set', async () => {
    const s = createStorage({ ...storageConfig, S3_PUBLIC_ENDPOINT: undefined });
    expect(new URL(await s.presignGet('x')).host).toBe('storage:9000');
  });
});

describe('stable download links', () => {
  const at = (iso: string) => createStorage(storageConfig, { now: () => Date.parse(iso) });

  it('are identical within the same hour, so browsers keep cached images', async () => {
    const a = await at('2026-11-30T20:00:05Z').presignGet('web/a.jpg');
    const b = await at('2026-11-30T20:59:50Z').presignGet('web/a.jpg');
    expect(a).toBe(b);
  });

  it('change in the next hour and stay valid for hours', async () => {
    const a = await at('2026-11-30T20:30:00Z').presignGet('web/a.jpg');
    const next = await at('2026-11-30T21:00:01Z').presignGet('web/a.jpg');
    expect(next).not.toBe(a);
    const url = new URL(a);
    expect(url.searchParams.get('X-Amz-Date')).toBe('20261130T200000Z'); // start of the hour
    expect(url.searchParams.get('X-Amz-Expires')).toBe('21600');
  });

  it('an explicit expiry is signed exactly, never rounded back into the past', async () => {
    const url = new URL(await at('2026-11-30T20:30:45Z').presignGet('web/a.jpg', 120));
    expect(url.searchParams.get('X-Amz-Date')).toBe('20261130T203045Z');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('120');
  });

  it('caches rounded-hour URLs per endpoint, rotates on the next hour, and never caches explicit expiries', async () => {
    let t = Date.parse('2026-11-30T20:10:00Z');
    const s = createStorage(storageConfig, { now: () => t });

    const a1 = await s.presignGet('web/a.jpg');
    const a2 = await s.presignGet('web/a.jpg');
    expect(a2).toBe(a1);

    const otherEndpoint = await s.presignGet('web/a.jpg', undefined, 'http://10.0.0.5:9000');
    expect(new URL(otherEndpoint).host).toBe('10.0.0.5:9000');
    expect(otherEndpoint).not.toBe(a1);

    // Explicit expiry is never served from the hour cache and advances with clock.
    const exp1 = await s.presignGet('web/a.jpg', 120);
    t += 5000;
    const exp2 = await s.presignGet('web/a.jpg', 120);
    expect(exp2).not.toBe(exp1);

    // Next hour rotates the cached URL.
    t = Date.parse('2026-11-30T21:00:01Z');
    const nextHour = await s.presignGet('web/a.jpg');
    expect(nextHour).not.toBe(a1);
  });
});

describe('per-link public address', () => {
  const storage = createStorage(storageConfig);

  it('signs a link for the address it is given, instead of the configured one', async () => {
    const put = new URL(await storage.presignPut('raw/a.jpg', 'image/jpeg', undefined, 'http://192.168.101.104:9000'));
    const get = new URL(await storage.presignGet('raw/a.jpg', undefined, 'http://192.168.101.104:9000'));
    expect(put.host).toBe('192.168.101.104:9000');
    expect(get.host).toBe('192.168.101.104:9000');
  });

  it('still uses the configured address when none is given', async () => {
    expect(new URL(await storage.presignGet('raw/a.jpg')).host).toBe('192.168.1.23:9000');
  });

  it('copes with many different hosts without growing without limit', async () => {
    for (let i = 0; i < 40; i++) await storage.presignGet('x', undefined, `http://10.0.0.${i}:9000`);
    expect(new URL(await storage.presignGet('x', undefined, 'http://10.0.0.3:9000')).host).toBe('10.0.0.3:9000');
  });
});
