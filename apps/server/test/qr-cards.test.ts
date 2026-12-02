import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildWifiQrPayload, exportQrSvgs, renderQrCardsHtml } from '../src/qr-cards';
import type { TableRow } from '../src/tables';

const TABLES: TableRow[] = [
  { id: 1, code: 'abcdefgh', label: 'Table 1' },
  { id: 2, code: 'jkmnpqrs', label: 'Table 2' },
  { id: 3, code: 'tuvwxyz2', label: 'Table 3' },
  { id: 4, code: '3456789a', label: 'Table 4' },
  { id: 5, code: 'bcdefghj', label: 'Head Table' },
];

describe('buildWifiQrPayload', () => {
  it('formats WPA, WEP, nopass, and hidden Wi-Fi QR strings', () => {
    expect(buildWifiQrPayload({ ssid: 'VenueWiFi', password: 'secret' })).toBe(
      'WIFI:T:WPA;S:VenueWiFi;P:secret;;',
    );
    expect(buildWifiQrPayload({ ssid: 'VenueWEP', password: 'abc', security: 'WEP' })).toBe(
      'WIFI:T:WEP;S:VenueWEP;P:abc;;',
    );
    expect(buildWifiQrPayload({ ssid: 'OpenGuests', security: 'nopass', password: 'ignored' })).toBe(
      'WIFI:T:nopass;S:OpenGuests;;',
    );
    expect(buildWifiQrPayload({ ssid: 'HiddenNet', password: 'pass', hidden: true })).toBe(
      'WIFI:T:WPA;S:HiddenNet;P:pass;H:true;;',
    );
  });

  it('escapes special delimiters and rejects blank SSIDs', () => {
    expect(
      buildWifiQrPayload({
        ssid: 'Allan;Valine\\VIP',
        password: 'a:b,c"d',
      }),
    ).toBe('WIFI:T:WPA;S:Allan\\;Valine\\\\VIP;P:a\\:b\\,c\\"d;;');

    expect(() => buildWifiQrPayload({ ssid: '   ', password: 'abc' })).toThrow(/SSID cannot be empty/i);
  });
});

describe('renderQrCardsHtml', () => {
  it('renders embedded SVG QR codes, fallback links, and paginates 4-up across sheets', async () => {
    const html = await renderQrCardsHtml({
      tables: TABLES,
      baseUrl: 'https://photos.example.com/',
    });

    expect(html).toContain('size: A4 portrait;');
    expect(html.match(/<section class="sheet /g)).toHaveLength(2);
    expect(html.match(/<article class="card /g)).toHaveLength(5);
    expect(html.match(/<svg /g)).toHaveLength(5);
    expect(html).toContain('Table 1');
    expect(html).toContain('Head Table');
    expect(html).toContain('photos.example.com/t/abcdefgh');
    expect(html).toContain('Code: <strong>abcdefgh</strong>');
    expect(html).not.toContain('<div class="wifi-strip">');
    expect(html).not.toContain('Venue Wi-Fi');
  });

  it('supports letter paper, 2up/1up layouts, and venue Wi-Fi QR strips', async () => {
    const html2up = await renderQrCardsHtml({
      tables: TABLES.slice(0, 3),
      baseUrl: 'https://photos.example.com',
      paper: 'letter',
      layout: '2up',
      wifi: { ssid: 'AllanValine', password: 'love' },
    });

    expect(html2up).toContain('size: letter portrait;');
    expect(html2up.match(/<section class="sheet sheet--2up"/g)).toHaveLength(2);
    // 1 shared Wi-Fi SVG header? No: each card gets its own table QR + Wi-Fi QR = 6 SVGs for 3 cards
    expect(html2up.match(/<svg /g)).toHaveLength(6);
    expect(html2up).toContain('Venue Wi-Fi');
    expect(html2up).toContain('AllanValine');
    expect(html2up).toContain('love');

    const html1up = await renderQrCardsHtml({
      tables: TABLES.slice(0, 2),
      baseUrl: 'https://photos.example.com',
      layout: '1up',
    });
    expect(html1up.match(/<section class="sheet sheet--1up"/g)).toHaveLength(2);
  });

  it('escapes HTML special characters and rejects empty table lists', async () => {
    const html = await renderQrCardsHtml({
      tables: [{ id: 1, code: 'abcdefgh', label: 'VIP <script>alert(1)</script>' }],
      baseUrl: 'https://photos.example.com',
      title: 'Allan & "Valine"',
      subtitle: '<b>Upload</b> here',
      wifi: { ssid: 'SSID<&>', password: 'P"W' },
    });

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Allan &amp; &quot;Valine&quot;');
    expect(html).toContain('&lt;b&gt;Upload&lt;/b&gt; here');
    expect(html).toContain('SSID&lt;&amp;&gt;');
    expect(html).toContain('P&quot;W');

    await expect(renderQrCardsHtml({ tables: [], baseUrl: 'https://photos.example.com' })).rejects.toThrow(
      /at least one seating table/i,
    );
  });
});

describe('exportQrSvgs', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('writes standalone .svg files for each table plus wifi.svg when provided', async () => {
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wedding-qr-svgs-'));
    tempDirs.push(outDir);

    const written = await exportQrSvgs({
      tables: TABLES.slice(0, 2),
      baseUrl: 'https://photos.example.com',
      outDir,
      wifi: { ssid: 'WeddingWiFi', password: 'celebrate' },
    });

    expect(written).toHaveLength(3);
    const names = written.map((file) => path.basename(file));
    expect(names).toEqual(['Table_1_abcdefgh.svg', 'Table_2_jkmnpqrs.svg', 'wifi.svg']);

    for (const file of written) {
      const content = await fs.readFile(file, 'utf8');
      expect(content.startsWith('<svg ')).toBe(true);
      expect(content.trimEnd().endsWith('</svg>')).toBe(true);
    }
  });
});
