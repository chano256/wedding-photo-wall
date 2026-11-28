import { z } from 'zod';

const bool = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false', '1', '0'])
    .default(fallback)
    .transform((v) => v === 'true' || v === '1');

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
