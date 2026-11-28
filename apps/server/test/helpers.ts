import { openDatabase, type DB } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import type { StorageConfig } from '../src/storage';

export function freshDb(): DB {
  const db = openDatabase(':memory:');
  runMigrations(db);
  return db;
}

export const storageConfig: StorageConfig = {
  S3_ENDPOINT: 'http://storage:9000',
  S3_PUBLIC_ENDPOINT: 'http://192.168.1.23:9000',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'wedding-media',
  S3_ACCESS_KEY: 'test-access',
  S3_SECRET_KEY: 'test-secret',
  S3_FORCE_PATH_STYLE: true,
  S3_CORS_ORIGINS: ['*'],
  PRESIGN_PUT_TTL_SECONDS: 900,
  PRESIGN_GET_TTL_SECONDS: 21600,
};
