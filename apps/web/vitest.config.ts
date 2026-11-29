import { defineConfig } from 'vitest/config';

// The unit-tested client logic (queue, API client, helpers) is deliberately free of DOM APIs,
// so it runs in plain Node. Browser-only code lives in src/lib/browser.ts.
export default defineConfig({
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
