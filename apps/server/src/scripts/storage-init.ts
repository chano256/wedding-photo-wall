// Creates the bucket (if missing) and applies CORS. Works for local S3 servers and R2.
//   pnpm storage:init
import { loadConfig } from '../config';
import { createStorage } from '../storage';

const config = loadConfig();
const storage = createStorage(config);
const result = await storage.ensureBucket();
console.log(`bucket "${storage.bucket}":`, result.created ? 'created' : 'already exists');
console.log(
  'CORS:',
  result.corsApplied
    ? `applied (origins: ${config.S3_CORS_ORIGINS.join(', ')})`
    : `not applied via API (${result.corsError}). Configure CORS on the storage server itself.`,
);
