// Browser-only code: canvas, <video> and XMLHttpRequest. Everything here needs a real browser,
// so the decision logic lives in media.ts / uploader.ts where it is unit-tested.
import { LIMITS } from '@wedding/shared';
import { PutError, UploadError } from './errors';
import {
  classifyFile,
  fitWithin,
  formatBytes,
  maxVideoSecondsClient,
  selectPhotoEncodeOptions,
  videoContentType,
  type NetworkConnectionLike,
} from './media';
import type { PreparedFile } from './uploader';

const VIDEO_PROBE_TIMEOUT_MS = 8000;
const PUT_TIMEOUT_MS = 5 * 60_000;

function readNavigatorConnection(): NetworkConnectionLike | undefined {
  const nav = globalThis.navigator as (Navigator & { connection?: NetworkConnectionLike }) | undefined;
  return nav?.connection;
}

export async function prepareFile(file: File): Promise<PreparedFile> {
  const kind = classifyFile(file);
  if (!kind) {
    throw new UploadError('unsupported', 'That file type is not supported. Please choose a photo or a short video.');
  }
  return kind === 'photo' ? preparePhoto(file) : prepareVideo(file);
}

/* ---------------------------------- photos --------------------------------- */

async function preparePhoto(file: File): Promise<PreparedFile> {
  const { maxEdge, quality } = selectPhotoEncodeOptions(readNavigatorConnection());
  let blob: Blob;
  try {
    blob = await resizeToJpeg(file, maxEdge, quality);
  } catch {
    throw new UploadError('unreadable_photo', "We couldn't read that photo. Please try a different one.");
  }
  if (blob.size > LIMITS.maxPhotoBytes) {
    throw new UploadError('too_large', 'That photo is too large. Please try a different one.');
  }
  return { blob, kind: 'photo', contentType: 'image/jpeg', previewUrl: URL.createObjectURL(blob) };
}

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  dispose(): void;
}

async function decodeImage(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      // 'from-image' applies the EXIF rotation, so portrait photos are not sideways.
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, dispose: () => bitmap.close() };
    } catch {
      /* fall back to an <img> element below */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, dispose: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/**
 * Shrink to at most `maxEdge` pixels and re-encode as JPEG. This makes uploads fast on weak
 * networks, converts HEIC and PNG to something every display can show, and strips EXIF
 * metadata such as GPS location from guests' photos.
 */
async function resizeToJpeg(file: Blob, maxEdge: number, quality: number): Promise<Blob> {
  const decoded = await decodeImage(file);
  try {
    if (decoded.width < 1 || decoded.height < 1) throw new Error('empty image');
    const { width, height } = fitWithin(decoded.width, decoded.height, maxEdge);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas unavailable');
    context.fillStyle = '#ffffff'; // JPEG has no transparency
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(decoded.source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    canvas.width = canvas.height = 0; // release the pixel buffer (matters on iOS)
    if (!blob) throw new Error('could not encode image');
    return blob;
  } finally {
    decoded.dispose();
  }
}

/* ---------------------------------- videos --------------------------------- */

async function prepareVideo(file: File): Promise<PreparedFile> {
  const contentType = videoContentType(file);
  if (!contentType) {
    throw new UploadError('unsupported_video', "That video format isn't supported. Please use a video recorded on your phone (MP4 or MOV).");
  }
  if (file.size > LIMITS.maxVideoBytes) {
    throw new UploadError(
      'too_large',
      `That video is ${formatBytes(file.size)} and the limit is ${formatBytes(LIMITS.maxVideoBytes)}. Please choose a shorter clip.`,
    );
  }
  // If the browser cannot read the video's metadata we let it through; the server re-checks.
  const seconds = await probeVideoDuration(file);
  if (seconds !== null && seconds > maxVideoSecondsClient()) {
    throw new UploadError(
      'too_long',
      `That video is ${Math.round(seconds)} seconds long. Please choose a clip of ${LIMITS.maxVideoSeconds} seconds or less.`,
    );
  }
  return { blob: file, kind: 'video', contentType };
}

function probeVideoDuration(file: Blob): Promise<number | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;

    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(value);
    };

    timer = setTimeout(() => finish(null), VIDEO_PROBE_TIMEOUT_MS);
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () => finish(Number.isFinite(video.duration) ? video.duration : null);
    video.onerror = () => finish(null);
    video.src = url;
  });
}

/* --------------------------------- uploading -------------------------------- */

/** PUT straight to object storage with real progress (fetch cannot report upload progress). */
export function putWithProgress(
  url: string,
  headers: Record<string, string>,
  blob: Blob,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.timeout = PUT_TIMEOUT_MS;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new PutError(xhr.status)));
    xhr.onerror = () => reject(new PutError(0, 'Network error during upload'));
    xhr.ontimeout = () => reject(new PutError(0, 'Upload timed out'));
    xhr.onabort = () => reject(new PutError(0, 'Upload aborted'));
    xhr.send(blob);
  });
}
