import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { UserRole } from '@wedding/shared';

export const SESSION_COOKIE = 'wa';

export interface SessionPrincipal {
  userId: number;
  role: UserRole;
}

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

/** Role-aware signed token: "v2.<userId>.<role>.<expiresAtMs>.<signature>". */
export function createUserSessionToken(
  secret: Buffer,
  principal: SessionPrincipal,
  now: number,
  ttlMs: number,
): string {
  const expires = String(now + ttlMs);
  const payload = `v2.${principal.userId}.${principal.role}.${expires}`;
  return `${payload}.${sign(secret, payload)}`;
}

export function verifyUserSessionToken(
  token: string | undefined,
  secret: Buffer,
  now: number,
): SessionPrincipal | null {
  if (!token) return null;
  if (!token.startsWith('v2.')) {
    return verifySessionToken(token, secret, now) ? { userId: 1, role: 'super' } : null;
  }

  const parts = token.split('.');
  if (parts.length !== 5) return null;
  const [version, userIdRaw, roleRaw, expires, signature] = parts;
  if (
    version !== 'v2' ||
    !userIdRaw ||
    !/^\d{1,12}$/.test(userIdRaw) ||
    (roleRaw !== 'super' && roleRaw !== 'moderator') ||
    !expires ||
    !/^\d{1,16}$/.test(expires) ||
    !signature
  ) {
    return null;
  }

  const payload = `v2.${userIdRaw}.${roleRaw}.${expires}`;
  const expected = Buffer.from(sign(secret, payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  if (Number(expires) <= now) return null;

  const userId = Number(userIdRaw);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  return { userId, role: roleRaw };
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Constant-time string comparison (hashing first makes the lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}
