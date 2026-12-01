import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ConfigError } from '../config';

export type AdminConfig =
  | { enabled: false }
  | {
      enabled: true;
      /** What the helper types to log in. */
      passcode: string;
      /** Key for signing session cookies. */
      sessionSecret: Buffer;
      sessionTtlMs: number;
    };

// Empty values (for example from docker compose's ${VAR:-}) count as "not set".
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const schema = z.object({
  // Long on purpose: anyone who can reach the page can try passcodes, so length is the real defence.
  ADMIN_PASSCODE: optional(z.string().min(12, 'must be at least 12 characters (three or four random words work well)')),
  ADMIN_SESSION_SECRET: optional(z.string().min(16, 'must be at least 16 characters')),
  ADMIN_SESSION_HOURS: z.coerce.number().min(1).max(72).default(12),
});

/**
 * The admin area is OFF unless ADMIN_PASSCODE is set. Secure by default: a deployment that
 * forgot to configure it simply has no admin, never a default password.
 */
export function loadAdminConfig(env: NodeJS.ProcessEnv = process.env): AdminConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(`Invalid admin configuration:\n${lines.join('\n')}`);
  }
  const { ADMIN_PASSCODE, ADMIN_SESSION_SECRET, ADMIN_SESSION_HOURS } = parsed.data;

  if (!ADMIN_PASSCODE) return { enabled: false };
  return {
    enabled: true,
    passcode: ADMIN_PASSCODE,
    // Without an explicit secret, sessions are signed with a per-process key: everyone simply logs in again after a restart.
    sessionSecret: ADMIN_SESSION_SECRET ? Buffer.from(ADMIN_SESSION_SECRET) : randomBytes(32),
    sessionTtlMs: ADMIN_SESSION_HOURS * 3_600_000,
  };
}
