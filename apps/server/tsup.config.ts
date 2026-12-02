import { defineConfig } from 'tsup';

export default defineConfig({
  // Ops scripts are bundled too so they can run in the production container:
  //   docker compose exec app node dist/export-media.js ...
  entry: {
    index: 'src/index.ts',
    'media-list': 'src/scripts/media-list.ts',
    'db-backup': 'src/scripts/db-backup.ts',
    'export-media': 'src/scripts/export-media.ts',
  },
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
