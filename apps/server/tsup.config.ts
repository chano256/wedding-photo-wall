import { defineConfig } from 'tsup';

export default defineConfig({
  // The CLI is bundled too so it can run in the production container:
  //   docker compose exec app node dist/seed-tables.js --count 25 --base-url https://...
  entry: {
    index: 'src/index.ts',
    'seed-tables': 'src/scripts/seed-tables.ts',
    'media-list': 'src/scripts/media-list.ts',
    'db-backup': 'src/scripts/db-backup.ts',
    'export-media': 'src/scripts/export-media.ts',
    'generate-qr-cards': 'src/scripts/generate-qr-cards.ts',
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
