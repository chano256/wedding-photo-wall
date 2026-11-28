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
