import { z } from 'zod';
import { isValidSentryDsn } from './sentry';

const bool = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false', '1', '0'])
    .default(fallback)
    .transform((v) => v === 'true' || v === '1');

const optionalString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().min(1).optional(),
);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_PATH: z.string().min(1).default('./data/wedding.db'),
  /** Directory with the built web app; when set and present, the server serves it. */
  WEB_DIST_DIR: z.string().min(1).optional(),

  /** How the SERVER reaches object storage (may be a Docker-internal hostname). */
  S3_ENDPOINT: z.string().url().optional(),
  /**
   * What PHONES use to reach object storage. It is baked into presigned URLs, so it must be
   * reachable from guests' devices (LAN IP locally, public hostname in production).
   * Defaults to S3_ENDPOINT.
   */
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  /** R2 uses "auto"; most local S3 servers expect "us-east-1". */
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().min(3),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: bool('true'),
  /** Create the bucket and apply CORS at startup. Intended for local development. */
  S3_AUTO_CREATE_BUCKET: bool('false'),
  /** Comma-separated origins for bucket CORS; "*" allows any. */
  S3_CORS_ORIGINS: z
    .string()
    .default('*')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  PRESIGN_PUT_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  PRESIGN_GET_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(21600),
  /** Per-device guest upload cap and rolling window. */
  UPLOAD_MAX_PER_DEVICE: z.coerce.number().int().min(1).max(100).default(4),
  UPLOAD_WINDOW_MINUTES: z.coerce.number().int().min(1).max(60).default(10),

  /** Trust Cloudflare / reverse-proxy headers for per-IP rate limiting in production. */
  TRUST_PROXY: bool('false'),
  /** Expire abandoned `uploading` rows and delete orphaned objects after this many minutes. */
  STALE_UPLOAD_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  /** Directory for SQLite `.backup` snapshots; defaults to `<dirname(DATABASE_PATH)>/backups`. */
  BACKUP_DIR: optionalString,
  /** How often to back up SQLite (`0` disables scheduled backups). */
  BACKUP_INTERVAL_MINUTES: z.coerce.number().int().min(0).max(1440).default(5),
  BACKUP_RETENTION_COUNT: z.coerce.number().int().min(1).max(200).default(12),
  BACKUP_UPLOAD_TO_S3: bool('false'),

  SENTRY_DSN: optionalString.refine(
    (v) => !v || isValidSentryDsn(v),
    'must be a valid Sentry DSN (https://<key>@<host>/<projectId>)',
  ),
  SENTRY_ENVIRONMENT: optionalString,
  FEATURED_PASSCODE: optionalString,

  APP_VERSION: z.string().default('dev'),
});

export type Config = z.infer<typeof schema>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ConfigError(
      `Invalid configuration:\n${lines.join('\n')}\n\nHave you copied .env.example to .env?`,
    );
  }
  return result.data;
}
