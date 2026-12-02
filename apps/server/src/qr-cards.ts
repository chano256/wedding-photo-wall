import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import QRCode from 'qrcode';
import { sanitizeFolderName } from './export';
import { buildTableUrl, type TableRow } from './tables';

export const QR_CARD_PAPERS = ['a4', 'letter'] as const;
export type QrCardPaper = (typeof QR_CARD_PAPERS)[number];

export const QR_CARD_LAYOUTS = ['4up', '2up', '1up'] as const;
export type QrCardLayout = (typeof QR_CARD_LAYOUTS)[number];

export const WIFI_SECURITIES = ['WPA', 'WEP', 'nopass'] as const;
export type WifiSecurity = (typeof WIFI_SECURITIES)[number];

export interface WifiConfig {
  ssid: string;
  password?: string;
  security?: WifiSecurity;
  hidden?: boolean;
}

export interface QrCardOptions {
  tables: TableRow[];
  baseUrl: string;
  title?: string;
  subtitle?: string;
  paper?: QrCardPaper;
  layout?: QrCardLayout;
  wifi?: WifiConfig;
}

const CARDS_PER_SHEET: Record<QrCardLayout, number> = {
  '4up': 4,
  '2up': 2,
  '1up': 1,
};

const DEFAULT_TITLE = 'Share Your Moments';
const DEFAULT_SUBTITLE = 'Scan to add photos & 10-second videos to the live wall';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeWifiField(value: string): string {
  return value.replace(/([\\;,:"])/g, '\\$1');
}

/**
 * Format a venue Wi-Fi configuration into the standard QR payload understood by
 * iOS Camera and Android Wi-Fi scanners.
 */
export function buildWifiQrPayload(wifi: WifiConfig): string {
  const ssid = wifi.ssid.trim();
  if (!ssid) {
    throw new Error('Wi-Fi SSID cannot be empty');
  }
  const security: WifiSecurity = wifi.security ?? 'WPA';
  const passwordPart =
    security === 'nopass' ? '' : `P:${escapeWifiField(wifi.password ?? '')};`;
  const hiddenPart = wifi.hidden ? 'H:true;' : '';
  return `WIFI:T:${security};S:${escapeWifiField(ssid)};${passwordPart}${hiddenPart};`;
}

export async function renderQrSvg(text: string): Promise<string> {
  const svg = await QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 4,
  });
  return svg.trim();
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    pages.push(items.slice(i, i + size));
  }
  return pages;
}

function displayUrlText(fullUrl: string): string {
  return fullUrl.replace(/^https?:\/\//i, '');
}

function buildWifiStripHtml(wifi: WifiConfig, wifiSvg: string): string {
  const security: WifiSecurity = wifi.security ?? 'WPA';
  const passwordLine =
    security === 'nopass'
      ? '<span class="wifi-meta">Open Wi-Fi (no password)</span>'
      : wifi.password
        ? `<span class="wifi-meta">Password: <code>${escapeHtml(wifi.password)}</code></span>`
        : '';

  return `
    <div class="wifi-strip">
      <div class="wifi-qr" aria-label="Venue Wi-Fi QR code">${wifiSvg}</div>
      <div class="wifi-info">
        <span class="wifi-heading">Venue Wi-Fi</span>
        <span class="wifi-meta">Network: <code>${escapeHtml(wifi.ssid.trim())}</code></span>
        ${passwordLine}
      </div>
    </div>`;
}

/**
 * Render a self-contained, offline-printable HTML sheet of table QR cards formatted
 * for A4 or US Letter paper in 4-up, 2-up, or 1-up layouts.
 */
export async function renderQrCardsHtml(opts: QrCardOptions): Promise<string> {
  if (opts.tables.length === 0) {
    throw new Error('Cannot render QR cards without at least one seating table');
  }

  const paper: QrCardPaper = opts.paper ?? 'a4';
  const layout: QrCardLayout = opts.layout ?? '4up';
  const title = opts.title?.trim() || DEFAULT_TITLE;
  const subtitle = opts.subtitle?.trim() || DEFAULT_SUBTITLE;

  const wifiSvg = opts.wifi ? await renderQrSvg(buildWifiQrPayload(opts.wifi)) : null;
  const wifiHtml = opts.wifi && wifiSvg ? buildWifiStripHtml(opts.wifi, wifiSvg) : '';

  const cardFragments = await Promise.all(
    opts.tables.map(async (table) => {
      const url = buildTableUrl(opts.baseUrl, table.code);
      const qrSvg = await renderQrSvg(url);
      return `
        <article class="card card--${layout}">
          <header class="card-header">
            <span class="table-badge">${escapeHtml(table.label)}</span>
            <h2 class="card-title">${escapeHtml(title)}</h2>
            <p class="card-subtitle">${escapeHtml(subtitle)}</p>
          </header>
          <div class="qr-wrap" aria-label="QR code for ${escapeHtml(table.label)}">
            ${qrSvg}
          </div>
          <p class="fallback-url">
            <span>${escapeHtml(displayUrlText(url))}</span>
            <span class="code-pill">Code: <strong>${escapeHtml(table.code)}</strong></span>
          </p>${wifiHtml}
        </article>`;
    }),
  );

  const sheets = chunk(cardFragments, CARDS_PER_SHEET[layout])
    .map(
      (cards) => `
      <section class="sheet sheet--${layout}">
        ${cards.join('\n')}
      </section>`,
    )
    .join('\n');

  const pageSizeCss = paper === 'a4' ? 'A4 portrait' : 'letter portrait';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Wedding Table QR Cards (${opts.tables.length})</title>
  <style>
    @page {
      size: ${pageSizeCss};
      margin: 10mm;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      padding: 0;
      font-family: Georgia, "Times New Roman", serif;
      color: #1f1b18;
      background: #f3f0ea;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .toolbar {
      position: sticky;
      top: 0;
      z-index: 10;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 20px;
      background: #1f1b18;
      color: #faf7f2;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 14px;
    }

    .toolbar-actions {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .toolbar button {
      border: 0;
      border-radius: 6px;
      padding: 8px 14px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      background: #f5efe6;
      color: #1f1b18;
    }

    .sheet {
      width: ${paper === 'a4' ? '190mm' : '195.9mm'};
      min-height: ${paper === 'a4' ? '277mm' : '259.4mm'};
      margin: 16px auto;
      background: #ffffff;
      padding: 4mm;
      display: grid;
      gap: 6mm;
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.08);
    }

    .sheet--4up {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-template-rows: repeat(2, minmax(0, 1fr));
    }

    .sheet--2up {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: repeat(2, minmax(0, 1fr));
    }

    .sheet--1up {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
    }

    .sheet:not(:last-child) {
      page-break-after: always;
      break-after: page;
    }

    .card {
      border: 1px dashed #b9afa4;
      border-radius: 10px;
      padding: 5mm;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      text-align: center;
      break-inside: avoid;
      background: #fffdfb;
    }

    .card--1up {
      padding: 12mm;
    }

    .card-header {
      width: 100%;
    }

    .table-badge {
      display: inline-block;
      padding: 3px 12px;
      border: 1px solid #8a7866;
      border-radius: 999px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 11pt;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #524438;
      background: #f8f4ee;
    }

    .card--1up .table-badge {
      font-size: 15pt;
      padding: 5px 18px;
    }

    .card-title {
      margin: 6px 0 3px;
      font-size: 16pt;
      font-weight: 700;
      line-height: 1.2;
    }

    .card--1up .card-title {
      font-size: 24pt;
      margin: 12px 0 6px;
    }

    .card-subtitle {
      margin: 0 auto;
      max-width: 92%;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 9.5pt;
      line-height: 1.35;
      color: #4f4841;
    }

    .card--1up .card-subtitle {
      font-size: 13pt;
    }

    .qr-wrap {
      width: 100%;
      display: flex;
      justify-content: center;
      align-items: center;
      margin: 6px 0;
    }

    .qr-wrap svg {
      width: 44mm;
      height: 44mm;
      display: block;
    }

    .card--2up .qr-wrap svg {
      width: 50mm;
      height: 50mm;
    }

    .card--1up .qr-wrap svg {
      width: 82mm;
      height: 82mm;
    }

    .fallback-url {
      margin: 0;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 8.5pt;
      color: #4f4841;
      display: flex;
      flex-direction: column;
      gap: 2px;
      word-break: break-all;
    }

    .card--1up .fallback-url {
      font-size: 11pt;
    }

    .code-pill strong,
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: #1f1b18;
    }

    .wifi-strip {
      width: 100%;
      margin-top: 6px;
      padding-top: 6px;
      border-top: 1px solid #e4ddd3;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      text-align: left;
      font-family: system-ui, -apple-system, sans-serif;
    }

    .wifi-qr {
      flex: 0 0 auto;
    }

    .wifi-qr svg {
      width: 18mm;
      height: 18mm;
      display: block;
    }

    .card--1up .wifi-qr svg {
      width: 26mm;
      height: 26mm;
    }

    .wifi-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.5pt;
      line-height: 1.3;
      color: #3a332d;
    }

    .card--1up .wifi-info {
      font-size: 11pt;
    }

    .wifi-heading {
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      font-size: 7.5pt;
      color: #6b5b4b;
    }

    @media print {
      body {
        background: #ffffff;
      }

      .toolbar {
        display: none;
      }

      .sheet {
        margin: 0;
        padding: 0;
        width: auto;
        min-height: 0;
        box-shadow: none;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <span>${opts.tables.length} table card(s) &middot; ${layout} &middot; ${paper.toUpperCase()} &middot; Base URL: ${escapeHtml(opts.baseUrl)}</span>
    <div class="toolbar-actions">
      <span>Print at 100% scale ("Actual size")</span>
      <button type="button" onclick="window.print()">Print / Save as PDF</button>
    </div>
  </div>
  ${sheets}
</body>
</html>
`;
}

/** Atomically write a UTF-8 file via a `.tmp` sibling and rename. */
export async function writeAtomicFile(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  try {
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, filePath);
  } finally {
    await rm(tmpPath, { force: true });
  }
}

/**
 * Write standalone `.svg` QR files (one per table plus `wifi.svg` when provided) so they can
 * also be dropped directly into Canva, Figma, or InDesign table-card templates.
 */
export async function exportQrSvgs(opts: {
  tables: TableRow[];
  baseUrl: string;
  outDir: string;
  wifi?: WifiConfig;
}): Promise<string[]> {
  if (opts.tables.length === 0) {
    throw new Error('Cannot export SVGs without at least one seating table');
  }

  await mkdir(opts.outDir, { recursive: true });
  const written: string[] = [];

  for (const table of opts.tables) {
    const svg = await renderQrSvg(buildTableUrl(opts.baseUrl, table.code));
    const filePath = join(opts.outDir, `${sanitizeFolderName(table.label)}_${table.code}.svg`);
    await writeAtomicFile(filePath, `${svg}\n`);
    written.push(filePath);
  }

  if (opts.wifi) {
    const wifiSvg = await renderQrSvg(buildWifiQrPayload(opts.wifi));
    const wifiPath = join(opts.outDir, 'wifi.svg');
    await writeAtomicFile(wifiPath, `${wifiSvg}\n`);
    written.push(wifiPath);
  }

  return written;
}
