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
  });

  it('parses booleans, numbers and lists', () => {
    const c = loadConfig({
      ...required,
      PORT: '8080',
      S3_AUTO_CREATE_BUCKET: 'true',
      S3_FORCE_PATH_STYLE: '0',
      S3_CORS_ORIGINS: 'https://a.example, https://b.example',
    });
    expect(c.PORT).toBe(8080);
    expect(c.S3_AUTO_CREATE_BUCKET).toBe(true);
    expect(c.S3_FORCE_PATH_STYLE).toBe(false);
    expect(c.S3_CORS_ORIGINS).toEqual(['https://a.example', 'https://b.example']);
  });

  it('fails with a readable message when required values are missing', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/S3_BUCKET/);
  });

  it('rejects malformed endpoints and ports', () => {
    expect(() => loadConfig({ ...required, S3_ENDPOINT: 'not-a-url' })).toThrow(/S3_ENDPOINT/);
    expect(() => loadConfig({ ...required, PORT: '70000' })).toThrow(/PORT/);
  });
});
