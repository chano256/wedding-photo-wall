import { randomBytes, randomInt } from 'node:crypto';

// Crockford base32: no I, L, O or U, so ids are safe to read aloud and to put in object keys.
const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * ULID-style media id: 26 characters, 10 for the millisecond timestamp (so ids sort by creation
 * time) and 16 random. Implemented here to avoid a dependency for ~15 lines.
 */
export function newMediaId(now: number = Date.now()): string {
  let time = '';
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = ENCODING[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let random = '';
  for (let i = 0; i < 16; i++) random += ENCODING[randomInt(32)];
  return time + random;
}

export const MEDIA_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Anonymous per-device id stored in a cookie. 128 bits of randomness, URL safe. */
export function newDeviceId(): string {
  return randomBytes(16).toString('base64url');
}

export const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
