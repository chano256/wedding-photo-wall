import { describe, expect, it } from 'vitest';
import { errorMessage, retry, withTimeout } from '../src/util';

describe('errorMessage', () => {
  it('handles plain errors and non-errors', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('nope')).toBe('nope');
  });

  it('adds the HTTP status for AWS SDK style errors', () => {
    const err = Object.assign(new Error('UnknownError'), { $metadata: { httpStatusCode: 404 } });
    expect(errorMessage(err)).toBe('UnknownError (HTTP 404)');
  });
});

describe('retry', () => {
  it('retries until success', async () => {
    let calls = 0;
    const value = await retry(
      async () => {
        calls++;
        if (calls < 3) throw new Error('not yet');
        return 'ok';
      },
      { retries: 5, delayMs: 1 },
    );
    expect(value).toBe('ok');
    expect(calls).toBe(3);
  });

  it('throws the last error after exhausting attempts', async () => {
    await expect(retry(async () => Promise.reject(new Error('still down')), { retries: 2, delayMs: 1 })).rejects.toThrow(
      'still down',
    );
  });
});

describe('withTimeout', () => {
  it('rejects when the promise is too slow', async () => {
    await expect(withTimeout(new Promise(() => {}), 10, 'slow thing')).rejects.toThrow(/slow thing timed out/);
  });
  it('passes through fast results', async () => {
    await expect(withTimeout(Promise.resolve(7), 100, 'fast')).resolves.toBe(7);
  });
});
