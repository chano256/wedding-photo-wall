import { LIMITS, type MediaKind, type UploadRejectionReason } from '@wedding/shared';
import type { Context } from 'hono';
import type { DB } from './db';
import { fail } from './http';
import type { Logger } from './logger';
import { SNIFF_BYTES, sniffMediaKind } from './sniff';
import type { Storage } from './storage';
import { errorMessage } from './util';

const REJECTION_MESSAGES: Record<UploadRejectionReason, string> = {
  empty: 'That file was empty. Please try another one.',
  too_large: 'That file is too large. Please try a smaller one.',
  wrong_type: 'That file type is not supported. Please choose a photo or a short video.',
};

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
};

export function rawObjectKey(id: string, contentType: string): string {
  return `raw/${id}.${EXTENSIONS[contentType]}`;
}

export interface CompletableMediaRow {
  id: string;
  kind: MediaKind;
  status: string;
  content_type: string;
  raw_key: string;
}

export interface CompleteUploadOptions {
  db: DB;
  storage: Storage;
  logger: Logger;
  row: CompletableMediaRow;
  /** True for admin-curated featured uploads (photos go straight to approved). */
  skipModeration: boolean;
  now: number;
}

/**
 * Shared post-PUT verification for both guest and featured uploads.
 * The client is never trusted: verifies object presence, actual size, stored Content-Type,
 * and magic bytes before advancing the media row (and queueing video processing).
 */
export async function completeUploadedMedia(
  c: Context,
  { db, storage, logger, row, skipModeration, now }: CompleteUploadOptions,
) {
  const { id } = row;

  if (row.status === 'rejected') {
    return fail(c, 422, 'upload_rejected', 'That file was not accepted.');
  }
  if (row.status !== 'uploading') {
    return c.json({ mediaId: row.id, status: row.status }); // already completed: idempotent
  }

  const unavailable = (error: unknown) => {
    logger.error({ mediaId: id, error: errorMessage(error) }, 'storage unavailable during upload completion');
    return fail(c, 503, 'storage_unavailable', 'We could not check your upload yet. Please try again.');
  };

  let info;
  try {
    info = await storage.head(row.raw_key);
  } catch (error) {
    return unavailable(error);
  }
  if (!info) {
    return fail(c, 409, 'upload_incomplete', 'The file has not finished uploading yet.');
  }

  const reject = async (reason: UploadRejectionReason) => {
    try {
      await storage.remove(row.raw_key);
    } catch (error) {
      logger.warn({ mediaId: id, error: errorMessage(error) }, 'could not delete rejected object');
    }
    db.prepare("UPDATE media SET status = 'rejected' WHERE id = ? AND status = 'uploading'").run(id);
    logger.warn({ mediaId: id, reason, sizeBytes: info.size }, 'upload rejected');
    return fail(c, 422, 'upload_rejected', REJECTION_MESSAGES[reason], { reason });
  };

  const maxBytes = row.kind === 'photo' ? LIMITS.maxPhotoBytes : LIMITS.maxVideoBytes;
  if (info.size === 0) return reject('empty');
  if (info.size > maxBytes) return reject('too_large'); // enforced on the ACTUAL size, not the declared one

  // Some S3 servers do not enforce the signed Content-Type, so check what was actually stored.
  const storedType = info.contentType?.split(';')[0]?.trim().toLowerCase();
  if (storedType && storedType !== row.content_type) return reject('wrong_type');

  let start: Uint8Array;
  try {
    start = await storage.readStart(row.raw_key, SNIFF_BYTES);
  } catch (error) {
    return unavailable(error);
  }
  if (sniffMediaKind(start) !== row.kind) return reject('wrong_type');

  // Guest photos wait for a person; featured photos skip moderation. Videos must be
  // processed first (Phase 5), so they always wait in "processing" with a queued job.
  const nextStatus = row.kind === 'video' ? 'processing' : skipModeration ? 'approved' : 'pending';
  const approvedAt = nextStatus === 'approved' ? now : null;

  const accepted = db.transaction(() => {
    const result = db
      .prepare(
        "UPDATE media SET status = ?, size_bytes = ?, approved_at = COALESCE(approved_at, ?) WHERE id = ? AND status = 'uploading'",
      )
      .run(nextStatus, info.size, approvedAt, id);
    if (result.changes !== 1) return false;
    if (row.kind === 'video') {
      db.prepare("INSERT INTO jobs (media_id, type, created_at, updated_at) VALUES (?, 'process_video', ?, ?)").run(
        id,
        now,
        now,
      );
    }
    return true;
  })();

  if (!accepted) {
    // A concurrent completion won the race; report the state it left behind.
    const current = db.prepare('SELECT status FROM media WHERE id = ?').get(id) as { status: string };
    return c.json({ mediaId: id, status: current.status });
  }

  logger.info({ mediaId: id, status: nextStatus, sizeBytes: info.size, featured: skipModeration }, 'upload completed');
  return c.json({ mediaId: id, status: nextStatus });
}
