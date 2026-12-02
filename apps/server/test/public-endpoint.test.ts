import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../src/config';
import { originFromRequest, parsePublicPort, publicEndpointFromRequest } from '../src/public-endpoint';

/** Run the helper against a real request, as a route would. */
async function endpointFor(headers: Record<string, string>, url = 'http://localhost:3000/x', port = 9000) {
  let result: string | undefined;
  const app = new Hono();
  app.get('/x', (c) => {
    result = publicEndpointFromRequest(c, port);
    return c.text('ok');
  });
  await app.request(url, { headers });
  return result;
}

describe('publicEndpointFromRequest', () => {
  it('uses the forwarded host first, then the Host header, and swaps in the storage port', async () => {
    expect(await endpointFor({ 'x-forwarded-host': '192.168.101.104:5173', host: 'localhost:3000' })).toBe('http://192.168.101.104:9000');
    expect(await endpointFor({ host: '192.168.3.35:3000' })).toBe('http://192.168.3.35:9000');
    expect(await endpointFor({ host: 'wall.example.com' })).toBe('http://wall.example.com:9000');
  });

  it('keeps https when the browser used it', async () => {
    expect(await endpointFor({ host: 'wall.example.com', 'x-forwarded-proto': 'https' })).toBe('https://wall.example.com:9000');
  });

  it('handles IPv6 literals and takes the first of several forwarded hosts', async () => {
    expect(await endpointFor({ host: '[fe80::1]:3000' })).toBe('http://[fe80::1]:9000');
    expect(await endpointFor({ 'x-forwarded-host': '10.0.0.5:5173, proxy.internal' })).toBe('http://10.0.0.5:9000');
  });

  it('refuses anything that is not a plausible hostname (the value comes from a request header)', async () => {
    for (const host of ['evil.example/path', 'a b', 'x.example?q=1', 'user@host', '', 'host:9000/../x', 'java\\script']) {
      expect(await endpointFor({ 'x-forwarded-host': host })).toBeUndefined();
    }
  });
});

describe('parsePublicPort', () => {
  it('is off unless set', () => {
    expect(parsePublicPort({})).toBeUndefined();
    expect(parsePublicPort({ S3_PUBLIC_PORT: '  ' })).toBeUndefined();
  });
  it('reads a valid port and rejects nonsense or https production endpoints', () => {
    expect(parsePublicPort({ S3_PUBLIC_PORT: '9000' })).toBe(9000);
    expect(parsePublicPort({ S3_PUBLIC_PORT: '9000', S3_PUBLIC_ENDPOINT: 'http://localhost:9000' })).toBe(9000);
    expect(() =>
      parsePublicPort({ S3_PUBLIC_PORT: '9000', S3_PUBLIC_ENDPOINT: 'https://r2.example.com' }),
    ).toThrow(ConfigError);
    for (const bad of ['abc', '0', '70000', '90.5']) expect(() => parsePublicPort({ S3_PUBLIC_PORT: bad })).toThrow(ConfigError);
  });
});

describe('originFromRequest', () => {
  async function originFor(headers: Record<string, string>, url = 'http://localhost:3000/x') {
    let result = '';
    const app = new Hono();
    app.get('/x', (c) => {
      result = originFromRequest(c);
      return c.text('ok');
    });
    await app.request(url, { headers });
    return result;
  }

  it('preserves forwarded host and port for LAN dev and HTTPS production', async () => {
    expect(await originFor({ 'x-forwarded-host': '172.20.10.8:5173', host: 'localhost:3000' })).toBe(
      'http://172.20.10.8:5173',
    );
    expect(await originFor({ host: 'allanandvaline.com', 'x-forwarded-proto': 'https' })).toBe(
      'https://allanandvaline.com',
    );
  });

  it('falls back to the request URL origin when host headers are malformed', async () => {
    expect(await originFor({ 'x-forwarded-host': 'evil.example/path' }, 'http://localhost:3000/x')).toBe(
      'http://localhost:3000',
    );
  });
});
