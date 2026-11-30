import QRCode from 'qrcode';

/** The QR spec requires 4 light modules around the code; scanners struggle with less. */
export const QUIET_ZONE = 4;

/**
 * A QR code as text for a terminal, two modules per line using half-block characters.
 *
 * The library's own terminal renderer only leaves a 1-module border and cannot be configured,
 * which often fails to scan on dark terminals (the dark background is read as part of the code).
 * This draws the full 4-module quiet zone and sets exact black-on-white colours explicitly, so it
 * looks the same in dark and light terminals.
 */
export function renderTerminalQr(text: string): string {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const data = qr.modules.data;
  const size = n + QUIET_ZONE * 2;

  const dark = (row: number, col: number) => {
    const r = row - QUIET_ZONE;
    const c = col - QUIET_ZONE;
    return r >= 0 && c >= 0 && r < n && c < n && Boolean(data[r * n + c]);
  };

  const WHITE_BG_BLACK_FG = '\x1b[48;2;255;255;255m\x1b[38;2;0;0;0m';
  const RESET = '\x1b[0m';
  const lines: string[] = [];
  for (let row = 0; row < size; row += 2) {
    let line = '';
    for (let col = 0; col < size; col++) {
      const top = dark(row, col);
      const bottom = dark(row + 1, col);
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(`${WHITE_BG_BLACK_FG}${line}${RESET}`);
  }
  return lines.join('\n');
}
