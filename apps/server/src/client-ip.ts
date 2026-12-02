import type { Context } from 'hono';

const VALID_IP_CHARS = /^[0-9a-fA-F:.]+$/;

function normalizeIp(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let value = raw.trim();
  if (!value) return undefined;

  if (value.startsWith('[')) {
    const close = value.indexOf(']');
    if (close <= 1) return undefined;
    value = value.slice(1, close);
  } else {
    const ipv4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(value);
    if (ipv4WithPort) value = ipv4WithPort[1]!;
  }

  if (value.length === 0 || value.length > 64 || !VALID_IP_CHARS.test(value)) return undefined;
  return value;
}

/**
 * Extract the client IP from proxy headers only when `trustProxy` is enabled.
 * Never trust spoofable forwarding headers on an untrusted local network.
 */
export function clientIpFromRequest(c: Context, trustProxy: boolean): string | undefined {
  if (!trustProxy) return undefined;

  const cf = normalizeIp(c.req.header('cf-connecting-ip'));
  if (cf) return cf;

  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) {
    const first = normalizeIp(forwarded.split(',')[0]);
    if (first) return first;
  }

  return normalizeIp(c.req.header('x-real-ip'));
}
