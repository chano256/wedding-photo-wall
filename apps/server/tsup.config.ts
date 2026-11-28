import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // The shared workspace package ships TypeScript source, so bundle it in.
  // Real dependencies (hono, better-sqlite3, aws-sdk, ...) stay external.
  noExternal: ['@wedding/shared'],
  // SQL migrations are read from disk at runtime; ship them next to the bundle.
  onSuccess: 'rm -rf dist/migrations && cp -r src/db/migrations dist/migrations',
});
