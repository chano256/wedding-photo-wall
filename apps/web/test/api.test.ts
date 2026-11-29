import { describe, expect, it } from 'vitest';
import { createApi } from '../src/lib/api';
import { ApiError } from '../src/lib/errors';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('api client', () => {
  it('returns parsed JSON on success', async () => {
    const api = createApi(async () => json(200, { label: 'Table 7', uploadsPaused: false }));
    expect(await api.tableInfo('abc12345')).toEqual({ label: 'Table 7', uploadsPaused: false });
  });

  it('posts JSON to the right paths', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const api = createApi(async (url, init) => {
      calls.push({ url: String(url), init });
      return json(201, { mediaId: 'M1', upload: { url: 'u', method: 'PUT', headers: {} } });
    });
    await api.initUpload({ tableCode: 'abc12345', kind: 'photo', contentType: 'image/jpeg', sizeBytes: 10 });
    await api.completeUpload('M1');
    expect(calls[0]?.url).toBe('/api/uploads/init');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({ tableCode: 'abc12345', kind: 'photo' });
    expect(calls[1]?.url).toBe('/api/uploads/M1/complete');
  });

  it('turns error bodies into ApiError with the server code and message', async () => {
    const api = createApi(async () =>
      json(429, { error: 'rate_limited', message: 'Slow down', retryAfterSeconds: 12 }),
    );
    const error = await api.completeUpload('M1').catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 429, code: 'rate_limited', message: 'Slow down', retryAfterSeconds: 12 });
  });

  it('reports a dropped connection as status 0', async () => {
    const api = createApi(async () => {
      throw new TypeError('Failed to fetch');
    });
    const error = await api.tableInfo('abc12345').catch((e) => e);
    expect(error).toMatchObject({ status: 0, code: 'network' });
  });

  it('copes with non-JSON error pages from a proxy', async () => {
    const api = createApi(async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    const error = await api.tableInfo('abc12345').catch((e) => e);
    expect(error).toMatchObject({ status: 502, code: 'http_502' });
    expect(error.message).toMatch(/try again/i);
  });

  it('escapes path segments', async () => {
    let seen = '';
    const api = createApi(async (url) => {
      seen = String(url);
      return json(404, { error: 'unknown_table', message: 'nope' });
    });
    await api.tableInfo('../x').catch(() => {});
    expect(seen).toBe('/api/tables/..%2Fx');
  });
});
