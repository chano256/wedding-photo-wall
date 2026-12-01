import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { DEVICE_ID_PATTERN, newDeviceId } from './ids';

export const DEVICE_COOKIE = 'wd';
const DEVICE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export interface Device {
  id: string;
  /** True when this request had no valid cookie, so one must be issued. */
  isNew: boolean;
}

/** The guest's anonymous device id, or undefined if there is no (valid) cookie. */
export function readDeviceId(c: Context): string | undefined {
  const value = getCookie(c, DEVICE_COOKIE);
  return value && DEVICE_ID_PATTERN.test(value) ? value : undefined;
}

export function resolveDevice(c: Context, makeId: () => string = newDeviceId): Device {
  const existing = readDeviceId(c);
  return existing ? { id: existing, isNew: false } : { id: makeId(), isNew: true };
}

export const isHttps = (c: Context) =>
  c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() === 'https' || new URL(c.req.url).protocol === 'https:';

export function commitDevice(c: Context, device: Device): void {
  if (!device.isNew) return;
  setCookie(c, DEVICE_COOKIE, device.id, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps(c),
    maxAge: DEVICE_COOKIE_MAX_AGE_SECONDS,
  });
}
