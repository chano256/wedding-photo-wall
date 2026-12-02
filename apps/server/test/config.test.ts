import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config';

const required = { S3_BUCKET: 'wedding-media', S3_ACCESS_KEY: 'a', S3_SECRET_KEY: 'b' };

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig(required);
    expect(c.PORT).toBe(3000);
    expect(c.S3_FORCE_PATH_STYLE).toBe(true);
    expect(c.S3_AUTO_CREATE_BUCKET).toBe(false);
    expect(c.S3_CORS_ORIGINS).toEqual(['*']);
    expect(c.PRESIGN_PUT_TTL_SECONDS).toBe(900);
    expect(c.TRUST_PROXY).toBe(false);
    expect(c.STALE_UPLOAD_MINUTES).toBe(30);
    expect(c.BACKUP_DIR).toBeUndefined();
    expect(c.BACKUP_INTERVAL_MINUTES).toBe(5);
    expect(c.BACKUP_RETENTION_COUNT).toBe(12);
    expect(c.BACKUP_UPLOAD_TO_S3).toBe(false);
    expect(c.SENTRY_DSN).toBeUndefined();
    expect(c.SENTRY_ENVIRONMENT).toBeUndefined();
  });

  it('parses booleans, numbers and lists', () => {
    const c = loadConfig({
      ...required,
      PORT: '8080',
      S3_AUTO_CREATE_BUCKET: 'true',
      S3_FORCE_PATH_STYLE: '0',
      S3_CORS_ORIGINS: 'https://a.example, https://b.example',
      TRUST_PROXY: '1',
      STALE_UPLOAD_MINUTES: '45',
      BACKUP_DIR: '/var/backups',
      BACKUP_INTERVAL_MINUTES: '0',
      BACKUP_RETENTION_COUNT: '24',
      BACKUP_UPLOAD_TO_S3: 'true',
      SENTRY_DSN: 'https://abc@o1.ingest.sentry.io/42',
      SENTRY_ENVIRONMENT: 'production',
    });
    expect(c.PORT).toBe(8080);
    expect(c.S3_AUTO_CREATE_BUCKET).toBe(true);
    expect(c.S3_FORCE_PATH_STYLE).toBe(false);
    expect(c.S3_CORS_ORIGINS).toEqual(['https://a.example', 'https://b.example']);
    expect(c.TRUST_PROXY).toBe(true);
    expect(c.STALE_UPLOAD_MINUTES).toBe(45);
    expect(c.BACKUP_DIR).toBe('/var/backups');
    expect(c.BACKUP_INTERVAL_MINUTES).toBe(0);
    expect(c.BACKUP_RETENTION_COUNT).toBe(24);
    expect(c.BACKUP_UPLOAD_TO_S3).toBe(true);
    expect(c.SENTRY_DSN).toBe('https://abc@o1.ingest.sentry.io/42');
    expect(c.SENTRY_ENVIRONMENT).toBe('production');
  });

  it('treats empty optional Phase 6 env vars as unset', () => {
    const c = loadConfig({ ...required, BACKUP_DIR: '   ', SENTRY_DSN: '', SENTRY_ENVIRONMENT: '' });
    expect(c.BACKUP_DIR).toBeUndefined();
    expect(c.SENTRY_DSN).toBeUndefined();
    expect(c.SENTRY_ENVIRONMENT).toBeUndefined();
  });

  it('fails with a readable message when required values are missing', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/S3_BUCKET/);
  });

  it('rejects malformed endpoints, ports, and Sentry DSNs', () => {
    expect(() => loadConfig({ ...required, S3_ENDPOINT: 'not-a-url' })).toThrow(/S3_ENDPOINT/);
    expect(() => loadConfig({ ...required, PORT: '70000' })).toThrow(/PORT/);
    expect(() => loadConfig({ ...required, SENTRY_DSN: 'not-a-dsn' })).toThrow(/SENTRY_DSN/);
  });

  it('parses .env.example cleanly with expected local defaults', () => {
    const templatePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../.env.example',
    );
    const raw = fs.readFileSync(templatePath, 'utf8');
    const parsed: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      parsed[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
    }

    const c = loadConfig(parsed);
    expect(c.NODE_ENV).toBe('development');
    expect(c.S3_BUCKET).toBe('wedding-media');
    expect(c.S3_ACCESS_KEY).toBe('rustfsadmin');
    expect(c.S3_SECRET_KEY).toBe('rustfsadmin');
    expect(c.S3_AUTO_CREATE_BUCKET).toBe(true);
    expect(c.UPLOAD_MAX_PER_DEVICE).toBe(4);
    expect(c.UPLOAD_WINDOW_MINUTES).toBe(10);
    expect(c.FEATURED_PASSCODE).toBe('allanandvaline-vip');
    expect(c.BACKUP_INTERVAL_MINUTES).toBe(5);
    expect(parsed.ADMIN_PASSCODE?.length ?? 0).toBeGreaterThanOrEqual(12);
  });

  it('validates UPLOAD_MAX_PER_DEVICE and UPLOAD_WINDOW_MINUTES bounds', () => {
    const custom = loadConfig({ ...required, UPLOAD_MAX_PER_DEVICE: '6', UPLOAD_WINDOW_MINUTES: '15' });
    expect(custom.UPLOAD_MAX_PER_DEVICE).toBe(6);
    expect(custom.UPLOAD_WINDOW_MINUTES).toBe(15);
    expect(() => loadConfig({ ...required, UPLOAD_MAX_PER_DEVICE: '0' })).toThrow(/UPLOAD_MAX_PER_DEVICE/);
    expect(() => loadConfig({ ...required, UPLOAD_WINDOW_MINUTES: '90' })).toThrow(/UPLOAD_WINDOW_MINUTES/);
  });
});
