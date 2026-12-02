import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { openDatabase } from '../db';
import { runMigrations } from '../db/migrate';
import {
  exportQrSvgs,
  QR_CARD_LAYOUTS,
  QR_CARD_PAPERS,
  type QrCardLayout,
  type QrCardPaper,
  renderQrCardsHtml,
  WIFI_SECURITIES,
  type WifiConfig,
  type WifiSecurity,
  writeAtomicFile,
} from '../qr-cards';
import { listTables } from '../tables';

const USAGE = `Usage: pnpm qr:cards [options]

Render printable HTML table QR cards (and optional standalone SVG QR files)
from the seating tables already in SQLite.

Options:
  --base-url <url>         Public HTTPS origin guests scan (default: http://<lan-ip>:5173)
  --out <file>             Output HTML path (default: ./qr-cards.html)
  --svg-dir <dir>          Also export per-table .svg files (+ wifi.svg) into <dir>
  --paper <a4|letter>      Paper size (default: a4)
  --layout <4up|2up|1up>   Cards per sheet (default: 4up)
  --title <text>           Card heading (default: Share Your Moments)
  --subtitle <text>        Card helper text below heading
  --wifi-ssid <name>       Optional venue Wi-Fi SSID to include on every card
  --wifi-password <pass>   Venue Wi-Fi password
  --wifi-security <mode>   WPA | WEP | nopass (default: WPA)
  --only <label>           Render only the matching table label (case-insensitive)
  -h, --help               Show this help
`;

function fail(message: string): never {
  console.error(`Error: ${message}\n\n${USAGE}`);
  process.exit(2);
}

function lanAddress(): string | undefined {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return undefined;
}

function parseEnum<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  fallback: T,
  flag: string,
): T {
  const value = raw ?? fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  fail(`invalid ${flag} "${value}". Expected one of: ${allowed.join(', ')}`);
}

async function main() {
  let values;
  try {
    values = parseArgs({
      options: {
        'base-url': { type: 'string' },
        out: { type: 'string' },
        'svg-dir': { type: 'string' },
        paper: { type: 'string' },
        layout: { type: 'string' },
        title: { type: 'string' },
        subtitle: { type: 'string' },
        'wifi-ssid': { type: 'string' },
        'wifi-password': { type: 'string' },
        'wifi-security': { type: 'string' },
        only: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
      allowPositionals: false,
    }).values;
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }

  if (values.help) {
    console.log(USAGE);
    return;
  }

  const paper: QrCardPaper = parseEnum(values.paper, QR_CARD_PAPERS, 'a4', '--paper');
  const layout: QrCardLayout = parseEnum(values.layout, QR_CARD_LAYOUTS, '4up', '--layout');
  const wifiSecurity: WifiSecurity = parseEnum(
    values['wifi-security'],
    WIFI_SECURITIES,
    'WPA',
    '--wifi-security',
  );

  if (values['wifi-password'] !== undefined && !values['wifi-ssid']?.trim()) {
    fail('--wifi-password requires --wifi-ssid');
  }

  const wifi: WifiConfig | undefined = values['wifi-ssid']?.trim()
    ? {
        ssid: values['wifi-ssid'].trim(),
        password: values['wifi-password'],
        security: wifiSecurity,
      }
    : undefined;

  const dbPath = process.env.DATABASE_PATH ?? './data/wedding.db';
  const db = openDatabase(dbPath);
  runMigrations(db);

  let tables;
  try {
    tables = listTables(db);
  } finally {
    db.close();
  }

  if (tables.length === 0) {
    fail(`no seating tables found in ${path.resolve(dbPath)}. Run "pnpm seed:tables --count 25" first.`);
  }

  const only = values.only?.trim().toLowerCase();
  const selected = only ? tables.filter((t) => t.label.toLowerCase() === only) : tables;
  if (only && selected.length === 0) {
    fail(`no table is labelled "${values.only}". Run "pnpm seed:tables --list" to inspect labels.`);
  }

  const usedDefaultUrl = !values['base-url'];
  const baseUrl = values['base-url'] ?? `http://${lanAddress() ?? 'localhost'}:5173`;
  if (usedDefaultUrl) {
    console.warn(
      `WARNING: --base-url was omitted; using ${baseUrl}. Pass your final HTTPS domain before printing real cards!`,
    );
  }

  const outPath = path.resolve(values.out ?? './qr-cards.html');
  const html = await renderQrCardsHtml({
    tables: selected,
    baseUrl,
    title: values.title,
    subtitle: values.subtitle,
    paper,
    layout,
    wifi,
  });
  await writeAtomicFile(outPath, html);

  let svgFiles: string[] = [];
  if (values['svg-dir']) {
    const svgDir = path.resolve(values['svg-dir']);
    svgFiles = await exportQrSvgs({
      tables: selected,
      baseUrl,
      outDir: svgDir,
      wifi,
    });
  }

  console.log(`Generated ${selected.length} table QR card(s)`);
  console.log(`  paper    : ${paper.toUpperCase()}`);
  console.log(`  layout   : ${layout}`);
  console.log(`  base url : ${baseUrl}`);
  if (wifi) {
    console.log(`  wi-fi    : ${wifi.ssid} (${wifi.security ?? 'WPA'})`);
  }
  console.log(`  html     : ${outPath}`);
  if (svgFiles.length > 0) {
    console.log(`  svgs     : ${svgFiles.length} file(s) in ${path.resolve(values['svg-dir']!)}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
