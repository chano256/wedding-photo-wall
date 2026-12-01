import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'wa';

const sign = (secret: Buffer, payload: string) => createHmac('sha256', secret).update(payload).digest('base64url');

/** A stateless, signed, expiring session token: "<expiresAtMs>.<signature>". */
export function createSessionToken(secret: Buffer, now: number, ttlMs: number): string {
  const expires = String(now + ttlMs);
  return `${expires}.${sign(secret, `v1.${expires}`)}`;
}

export function verifySessionToken(token: string | undefined, secret: Buffer, now: number): boolean {
  if (!token) return false;
  const [expires, signature, extra] = token.split('.');
  if (!expires || !signature || extra !== undefined || !/^\d{1,16}$/.test(expires)) return false;
  const expected = Buffer.from(sign(secret, `v1.${expires}`));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
  return Number(expires) > now;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Constant-time string comparison (hashing first makes the lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}
