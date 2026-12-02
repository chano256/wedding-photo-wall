import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger';
import { createErrorReporter, isValidSentryDsn, parseSentryDsn } from '../src/sentry';

const logger = createLogger('silent');

describe('parseSentryDsn', () => {
  it('parses standard and subpath DSNs', () => {
    expect(parseSentryDsn('https://abc123@o100.ingest.sentry.io/42')).toEqual({
      endpoint: 'https://o100.ingest.sentry.io/api/42/envelope/',
      publicKey: 'abc123',
      projectId: '42',
    });
    expect(parseSentryDsn('https://pub@sentry.example.com/sub/path/999')).toEqual({
      endpoint: 'https://sentry.example.com/sub/path/api/999/envelope/',
      publicKey: 'pub',
      projectId: '999',
    });
  });

  it('rejects malformed DSNs', () => {
    for (const bad of [
      'not-a-url',
      'ftp://key@sentry.io/1',
      'https://sentry.io/1',
      'https://key@sentry.io/',
      'https://key@sentry.io/not-numeric',
    ]) {
      expect(() => parseSentryDsn(bad)).toThrow();
      expect(isValidSentryDsn(bad)).toBe(false);
    }
  });
});

describe('createErrorReporter', () => {
  it('is a disabled no-op when no DSN is configured', async () => {
    let called = false;
    const reporter = createErrorReporter({
      environment: 'test',
      release: '1.0.0',
      logger,
      fetchImpl: async () => {
        called = true;
        return new Response(null, { status: 200 });
      },
    });
    expect(reporter.enabled).toBe(false);
    await reporter.captureException(new Error('boom'));
    expect(called).toBe(false);
  });

  it('sends a Sentry envelope with auth header and strips secrets and query strings', async () => {
    const requests: { url: string; headers: Record<string, string>; body: string }[] = [];
    const reporter = createErrorReporter({
      dsn: 'https://pub123@o1.ingest.sentry.io/77',
      environment: 'production',
      release: 'abc1234',
      logger,
      fetchImpl: async (url, init) => {
        requests.push({
          url: String(url),
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          body: String(init?.body),
        });
        return new Response('{}', { status: 200 });
      },
    });

    expect(reporter.enabled).toBe(true);
    await reporter.captureException(
      new TypeError('upload failed for https://r2.example.com/raw/1.jpg?X-Amz-Signature=secret'),
      {
        method: 'POST',
        path: '/api/uploads/init',
        presignedUrl: 'https://r2.example.com/raw/1.jpg?X-Amz-Signature=topsecret',
        adminPasscode: 'should-be-dropped',
        sessionCookie: 'wa=secret',
        authToken: 'bearer',
      },
    );

    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.url).toBe('https://o1.ingest.sentry.io/api/77/envelope/');
    expect(req.headers['content-type']).toBe('application/x-sentry-envelope');
    expect(req.headers['x-sentry-auth']).toContain('sentry_key=pub123');
    expect(req.headers['x-sentry-auth']).toContain('sentry_client=wedding-photo-wall/abc1234');

    const [envHeader, itemHeader, payload] = req.body.split('\n').map((line) => JSON.parse(line));
    expect(envHeader.dsn).toBe('https://pub123@o1.ingest.sentry.io/77');
    expect(itemHeader).toEqual({ type: 'event', content_type: 'application/json' });
    expect(payload).toMatchObject({
      platform: 'node',
      level: 'error',
      environment: 'production',
      release: 'abc1234',
      exception: {
        values: [
          {
            type: 'TypeError',
            value: 'upload failed for https://r2.example.com/raw/1.jpg',
          },
        ],
      },
      extra: {
        method: 'POST',
        path: '/api/uploads/init',
        presignedUrl: 'https://r2.example.com/raw/1.jpg',
      },
    });
    expect(payload.extra.adminPasscode).toBeUndefined();
    expect(payload.extra.sessionCookie).toBeUndefined();
    expect(payload.extra.authToken).toBeUndefined();
  });

  it('never throws when Sentry returns an error or network fails', async () => {
    const failing500 = createErrorReporter({
      dsn: 'https://pub@o1.ingest.sentry.io/77',
      environment: 'test',
      release: '1.0',
      logger,
      fetchImpl: async () => new Response('rate limited', { status: 429 }),
    });
    await expect(failing500.captureException(new Error('first'))).resolves.toBeUndefined();

    const networkDown = createErrorReporter({
      dsn: 'https://pub@o1.ingest.sentry.io/77',
      environment: 'test',
      release: '1.0',
      logger,
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    await expect(networkDown.captureException('plain string error')).resolves.toBeUndefined();
  });
});
