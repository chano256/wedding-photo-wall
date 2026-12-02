import { randomUUID } from 'node:crypto';
import type { Logger } from './logger';
import { errorMessage } from './util';

const DEFAULT_TIMEOUT_MS = 5000;
const SENSITIVE_KEY = /passcode|secret|cookie|authorization|token/i;

export interface ParsedSentryDsn {
  endpoint: string;
  publicKey: string;
  projectId: string;
}

export interface ErrorReporter {
  readonly enabled: boolean;
  captureException(error: unknown, context?: Record<string, unknown>): Promise<void>;
}

export interface ErrorReporterOptions {
  dsn?: string;
  environment: string;
  release: string;
  logger: Logger;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Parse a Sentry DSN into its envelope ingestion endpoint, public key, and project id. */
export function parseSentryDsn(dsn: string): ParsedSentryDsn {
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    throw new Error('Invalid Sentry DSN URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Sentry DSN must use http or https');
  }
  const publicKey = decodeURIComponent(url.username);
  if (!publicKey) {
    throw new Error('Sentry DSN is missing public key');
  }
  const segments = url.pathname.split('/').filter(Boolean);
  const projectId = segments.at(-1) ?? '';
  if (!/^\d+$/.test(projectId)) {
    throw new Error('Sentry DSN must end with a numeric project id');
  }
  const prefix = segments.length > 1 ? `/${segments.slice(0, -1).join('/')}` : '';
  return {
    endpoint: `${url.origin}${prefix}/api/${projectId}/envelope/`,
    publicKey,
    projectId,
  };
}

export function isValidSentryDsn(dsn: string): boolean {
  try {
    parseSentryDsn(dsn);
    return true;
  } catch {
    return false;
  }
}

function scrubUrls(text: string): string {
  return text.replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, '$1');
}

function sanitizeValue(value: unknown): unknown {
  if (typeof value === 'string') return scrubUrls(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item));
  if (typeof value === 'object') return sanitizeContext(value as Record<string, unknown>);
  return String(value);
}

function sanitizeContext(context?: Record<string, unknown>): Record<string, unknown> {
  if (!context) return {};
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    if (SENSITIVE_KEY.test(key)) continue;
    cleaned[key] = sanitizeValue(value);
  }
  return cleaned;
}

/** Lightweight dependency-free Sentry envelope reporter. Never throws or blocks callers. */
export function createErrorReporter(options: ErrorReporterOptions): ErrorReporter {
  const { dsn, environment, release, logger, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  if (!dsn) {
    return {
      enabled: false,
      async captureException() {},
    };
  }

  const parsed = parseSentryDsn(dsn);
  const authHeader = `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=wedding-photo-wall/${release}`;

  return {
    enabled: true,

    async captureException(error: unknown, context?: Record<string, unknown>) {
      try {
        const eventId = randomUUID().replaceAll('-', '');
        const sentAt = new Date().toISOString();
        const type = error instanceof Error ? error.name || 'Error' : 'Error';
        const rawMessage = error instanceof Error ? error.message || error.name : String(error);
        const value = scrubUrls(rawMessage);
        const extra = sanitizeContext(context);

        const envelope = [
          JSON.stringify({ event_id: eventId, dsn, sent_at: sentAt }),
          JSON.stringify({ type: 'event', content_type: 'application/json' }),
          JSON.stringify({
            event_id: eventId,
            timestamp: sentAt,
            platform: 'node',
            level: 'error',
            environment,
            release,
            exception: { values: [{ type, value }] },
            extra,
          }),
        ].join('\n');

        const res = await fetchImpl(parsed.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-sentry-envelope',
            'X-Sentry-Auth': authHeader,
          },
          body: envelope,
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!res.ok) {
          logger.warn({ status: res.status }, 'sentry rejected error report');
        }
      } catch (sendError) {
        logger.warn({ error: errorMessage(sendError) }, 'failed to send error report to sentry');
      }
    },
  };
}
