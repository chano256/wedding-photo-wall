import type { MediaKind } from '@wedding/shared';

/** How many leading bytes sniffMediaKind needs. */
export const SNIFF_BYTES = 16;

const startsWith = (b: Uint8Array, signature: number[]) => signature.every((v, i) => b[i] === v);
const ascii = (b: Uint8Array, start: number, end: number) => String.fromCharCode(...b.subarray(start, end));

// ISO-BMFF brands that identify still images (HEIC/AVIF), which share the "ftyp" box with video.
const IMAGE_BRANDS = /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1|avif|avis)$/;

/**
 * Decide from the first bytes whether a file really is a photo or a video we accept.
 * Browsers and storage servers report whatever Content-Type the uploader claimed, so the
 * server checks the actual bytes. Returns null for anything unrecognised.
 */
export function sniffMediaKind(bytes: Uint8Array): MediaKind | null {
  if (bytes.length < 12) return null;

  // Photos: JPEG, PNG, WebP
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'photo';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'photo';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'photo';

  // Videos: MP4 / QuickTime (ISO base media, "ftyp" box), WebM (EBML header)
  if (ascii(bytes, 4, 8) === 'ftyp') return IMAGE_BRANDS.test(ascii(bytes, 8, 12)) ? null : 'video';
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return 'video';

  return null;
}
