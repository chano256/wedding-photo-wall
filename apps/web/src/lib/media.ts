import { ALLOWED_CONTENT_TYPES, LIMITS, type MediaKind } from '@wedding/shared';

interface FileInfo {
  name: string;
  type: string;
}

const KIND_BY_EXTENSION: Record<string, MediaKind> = {
  jpg: 'photo',
  jpeg: 'photo',
  png: 'photo',
  webp: 'photo',
  heic: 'photo',
  heif: 'photo',
  mp4: 'video',
  m4v: 'video',
  mov: 'video',
  webm: 'video',
};

const VIDEO_TYPE_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

const extensionOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');

/** Photo or video, from the MIME type, falling back to the extension (some phones leave type empty). */
export function classifyFile(file: FileInfo): MediaKind | null {
  const type = file.type.toLowerCase();
  if (type.startsWith('image/')) return 'photo';
  if (type.startsWith('video/')) return 'video';
  return KIND_BY_EXTENSION[extensionOf(file.name)] ?? null;
}

/** The Content-Type to upload a video with, or null if the server would refuse the format. */
export function videoContentType(file: FileInfo): string | null {
  const type = file.type.toLowerCase();
  if ((ALLOWED_CONTENT_TYPES.video as readonly string[]).includes(type)) return type;
  return VIDEO_TYPE_BY_EXTENSION[extensionOf(file.name)] ?? null;
}

/** Scale to fit within maxEdge on the longest side. Never upscales. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Phones report durations like 10.03s for a "10 second" clip, so allow a little slack. The server re-checks. */
export const VIDEO_DURATION_TOLERANCE_SECONDS = 0.5;
export const maxVideoSecondsClient = () => LIMITS.maxVideoSeconds + VIDEO_DURATION_TOLERANCE_SECONDS;

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** Preview image URL for moderation cards and screen status: prefers generated thumbnail, else photo URL. */
export function mediaPreviewUrl(item: { kind: MediaKind; url: string; thumbUrl: string | null }): string | null {
  return item.thumbUrl ?? (item.kind === 'photo' ? item.url : null);
}

export interface NetworkConnectionLike {
  effectiveType?: string;
  saveData?: boolean;
}

export interface PhotoEncodeOptions {
  maxEdge: number;
  quality: number;
}

export const DEFAULT_PHOTO_QUALITY = 0.8;
export const SLOW_NETWORK_PHOTO_MAX_EDGE = 1280;
export const SLOW_NETWORK_PHOTO_QUALITY = 0.72;

/**
 * Picks JPEG resize/quality targets for single-pass photo uploads.
 * Defaults to 1600px @ 0.80 (~180-280 KB) and steps down to 1280px @ 0.72 (~100-160 KB)
 * when the browser reports 2G / slow-2G or Data Saver.
 */
export function selectPhotoEncodeOptions(connection?: NetworkConnectionLike | null): PhotoEncodeOptions {
  const effectiveType = connection?.effectiveType?.toLowerCase();
  if (connection?.saveData === true || effectiveType === '2g' || effectiveType === 'slow-2g') {
    return { maxEdge: SLOW_NETWORK_PHOTO_MAX_EDGE, quality: SLOW_NETWORK_PHOTO_QUALITY };
  }
  return { maxEdge: LIMITS.photoMaxEdgePx, quality: DEFAULT_PHOTO_QUALITY };
}
