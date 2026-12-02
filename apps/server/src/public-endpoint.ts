import type { Context } from 'hono';
import { ConfigError } from './config';

/**
 * Phones and laptops fetch photos straight from object storage, using the address inside each
 * signed link. In development that address is this machine's LAN IP, which changes every time
 * you switch network (home, office, hotspot). Hard-coding it in .env breaks the thumbnails and
 * uploads whenever it changes.
 *
 * With S3_PUBLIC_PORT set, the link instead uses the hostname the browser itself used to reach
 * the app, so it is always an address that browser can already reach. Not for production: there
 * storage lives at a fixed public address (S3_PUBLIC_ENDPOINT).
 */
// A well-formed Host value: a hostname, IPv4 address or [IPv6], optionally followed by :port. Nothing else.
const HOST_HEADER = /^(?<host>[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

export function parsePublicPort(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = env.S3_PUBLIC_PORT?.trim();
  if (!raw) return undefined;
  const publicEndpoint = env.S3_PUBLIC_ENDPOINT?.trim();
  if (publicEndpoint && /^https:\/\//i.test(publicEndpoint)) {
    throw new ConfigError(
      `Invalid configuration:\n  - S3_PUBLIC_PORT cannot be set together with an https S3_PUBLIC_ENDPOINT ("${publicEndpoint}"). Unset S3_PUBLIC_PORT in production.`,
    );
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`Invalid configuration:\n  - S3_PUBLIC_PORT: "${raw}" is not a port number`);
  }
  return port;
}

/** "http://<the host the browser used>:<port>", or undefined if the request carries no usable host. */
export function publicEndpointFromRequest(c: Context, port: number): string | undefined {
  // Behind the Vite dev proxy or a reverse proxy the original host arrives in X-Forwarded-Host.
  const raw = (c.req.header('x-forwarded-host') ?? c.req.header('host'))?.split(',')[0]?.trim();
  if (!raw) return undefined;
  // The value comes from a request header, so accept only well-formed hosts.
  const hostname = HOST_HEADER.exec(raw)?.groups?.host;
  if (!hostname) return undefined;
  const https =
    c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() === 'https' || new URL(c.req.url).protocol === 'https:';
  return `${https ? 'https' : 'http'}://${hostname}:${port}`;
}

/**
 * Derive the public origin (scheme + host[:port]) the browser used to reach the app.
 * Used when generating QR links in `/admin` so cards automatically point at the live
 * domain (production HTTPS) or LAN address (local dev) without manual `--base-url` flags.
 */
export function originFromRequest(c: Context): string {
  const raw = (c.req.header('x-forwarded-host') ?? c.req.header('host'))?.split(',')[0]?.trim();
  const reqUrl = new URL(c.req.url);
  const https =
    c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() === 'https' || reqUrl.protocol === 'https:';
  if (raw && HOST_HEADER.test(raw)) {
    return `${https ? 'https' : 'http'}://${raw}`;
  }
  return reqUrl.origin;
}
