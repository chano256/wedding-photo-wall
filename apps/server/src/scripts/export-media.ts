import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config';
import { openDatabase } from '../db';
import { EXPORT_STATUS_FILTERS, type ExportStatusFilter, exportMedia } from '../export';
import { createStorage } from '../storage';

const HELP = `Usage: media:export [options]

Export uploaded wedding photos/videos, JSON/CSV metadata manifests, and a
consistent SQLite snapshot from configured S3/R2 storage to a local folder.

Options:
  --out <dir>              Destination directory (default: ./wedding-export)
  --status <filter>        kept | approved | all (default: kept)
  --include-derivatives    Also download transcoded web/ and thumb/ files
  --overwrite              Re-download files and overwrite wedding.db if present
  --no-db                  Skip writing wedding.db snapshot
  -h, --help               Show this help message
`;

function parseStatus(raw: string | undefined): ExportStatusFilter {
  const value = raw ?? 'kept';
  if ((EXPORT_STATUS_FILTERS as readonly string[]).includes(value)) {
    return value as ExportStatusFilter;
  }
  throw new Error(
    `Invalid --status "${value}". Expected one of: ${EXPORT_STATUS_FILTERS.join(', ')}`,
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      status: { type: 'string' },
      'include-derivatives': { type: 'boolean', default: false },
      overwrite: { type: 'boolean', default: false },
      'no-db': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.log(HELP.trimEnd());
    return;
  }

  const status = parseStatus(values.status);
  const outDir = resolve(values.out ?? './wedding-export');
  const config = loadConfig();
  const db = openDatabase(config.DATABASE_PATH);
  const storage = createStorage(config);

  try {
    const result = await exportMedia({
      db,
      storage,
      outDir,
      status,
      includeDerivatives: values['include-derivatives'],
      overwrite: values.overwrite,
      includeDb: !values['no-db'],
    });

    console.log(`Exported ${result.totalRows} media item(s) to ${result.outDir}`);
    console.log(`  status filter : ${result.statusFilter}`);
    console.log(`  downloaded    : ${result.downloadedFiles} file(s)`);
    console.log(`  skipped       : ${result.skippedFiles} existing file(s)`);
    console.log(`  manifest json : ${result.manifestJsonPath}`);
    console.log(`  manifest csv  : ${result.manifestCsvPath}`);
    console.log(`  gallery html  : ${result.galleryHtmlPath}`);
    if (result.dbPath) {
      console.log(`  database copy : ${result.dbPath}`);
    }

    if (result.failures.length > 0) {
      console.error(`  failures      : ${result.failures.length} (${result.missingKeys} missing)`);
      for (const failure of result.failures.slice(0, 20)) {
        console.error(`    - [${failure.role}] ${failure.mediaId} (${failure.key}): ${failure.error}`);
      }
      if (result.failures.length > 20) {
        console.error(`    ... and ${result.failures.length - 20} more failure(s)`);
      }
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
