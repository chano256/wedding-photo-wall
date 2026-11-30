import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import { QUIET_ZONE, renderTerminalQr } from '../src/qr-terminal';

const URL = 'http://192.168.3.35:5173/t/2zvzmrfc';

/** Read the text picture back into a grid of dark(1)/light(0) modules. */
function parse(rendered: string): number[][] {
  const lines = rendered.replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  const grid: number[][] = [];
  for (const line of lines) {
    grid.push([...line].map((ch) => (ch === '█' || ch === '▀' ? 1 : 0)));
    grid.push([...line].map((ch) => (ch === '█' || ch === '▄' ? 1 : 0)));
  }
  return grid;
}

describe('renderTerminalQr', () => {
  const qr = QRCode.create(URL, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const grid = parse(renderTerminalQr(URL));

  it('contains exactly the library QR code, module for module', () => {
    const inner = grid.slice(QUIET_ZONE, QUIET_ZONE + n).map((row) => row.slice(QUIET_ZONE, QUIET_ZONE + n));
    const expected = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => (qr.modules.data[r * n + c] ? 1 : 0)));
    expect(inner).toEqual(expected);
  });

  it('is surrounded by the full quiet zone of light modules', () => {
    const size = n + QUIET_ZONE * 2;
    for (let r = 0; r < grid.length; r++) {
      for (let c = 0; c < size; c++) {
        const insideCode = r >= QUIET_ZONE && r < QUIET_ZONE + n && c >= QUIET_ZONE && c < QUIET_ZONE + n;
        if (!insideCode) expect(grid[r]?.[c]).toBe(0);
      }
    }
  });

  it('sets explicit black on white colours so dark terminals show it correctly', () => {
    const out = renderTerminalQr(URL);
    expect(out).toContain('\x1b[48;2;255;255;255m');
    expect(out).toContain('\x1b[38;2;0;0;0m');
    expect(out.split('\n').every((line) => line.endsWith('\x1b[0m'))).toBe(true);
  });

  it('every line has the same width', () => {
    const widths = new Set(renderTerminalQr(URL).replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((l) => [...l].length));
    expect(widths.size).toBe(1);
  });
});
