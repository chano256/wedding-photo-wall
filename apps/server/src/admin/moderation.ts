import type { ModerationAction } from '@wedding/shared';
import type { DB } from '../db';
import type { Storage } from '../storage';
import { errorMessage } from '../util';

/** Reversible actions, applied in the database only. */
type ReversibleAction = Exclude<ModerationAction, 'reject'>;

/** Which statuses each action may be applied to. Anything else is left alone. */
const ALLOWED_FROM: Record<ReversibleAction, readonly string[]> = {
  approve: ['pending', 'hidden'],
  hide: ['pending', 'approved'],
};
const RESULT: Record<ModerationAction, string> = { approve: 'approved', hide: 'hidden', reject: 'rejected' };

export interface ModerationOutcome {
  changed: number;
  skipped: number;
}

/**
 * Apply an action to many items at once, in one transaction. Items not in an allowed state (for
 * example already approved, or still uploading) are skipped, never forced.
 */
export function moderate(db: DB, ids: string[], action: ReversibleAction, now: number): ModerationOutcome {
  const unique = [...new Set(ids)];
  const allowed = ALLOWED_FROM[action];
  const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');

  // Hiding also un-pins: a hidden item must not stay queued to be shown next.
  const sql =
    action === 'approve'
      ? `UPDATE media SET status = 'approved', approved_at = ? WHERE id IN (${marks(unique.length)}) AND status IN (${marks(allowed.length)})`
      : `UPDATE media SET status = 'hidden', pinned_at = NULL WHERE id IN (${marks(unique.length)}) AND status IN (${marks(allowed.length)})`;
  const params = action === 'approve' ? [now, ...unique, ...allowed] : [...unique, ...allowed];

  const changed = db.transaction(() => db.prepare(sql).run(...params).changes)();
  return { changed, skipped: unique.length - changed };
}

export const resultingStatus = (action: ModerationAction) => RESULT[action];

export interface RejectOutcome extends ModerationOutcome {
  /** Items whose files could not be deleted; they are left exactly as they were. */
  failed: number;
}

/** Statuses an admin may reject. Uploads still in flight (uploading, processing) are not touched. */
const REJECTABLE = ['pending', 'approved', 'hidden'] as const;

/**
 * Permanently reject: delete every stored file for the item, then mark it `rejected`. The row is
 * kept (it is tiny, and still counts toward the device's upload limit). The files go FIRST: if
 * storage is down the item stays as it was and can simply be rejected again, never "rejected"
 * with its photo still taking up space.
 */
export async function rejectMedia(
  db: DB,
  storage: Pick<Storage, 'remove'>,
  ids: string[],
  onError?: (id: string, message: string) => void,
): Promise<RejectOutcome> {
  const unique = [...new Set(ids)];
  const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');
  const rows = db
    .prepare(
      `SELECT id, raw_key, web_key, thumb_key FROM media WHERE id IN (${marks(unique.length)}) AND status IN (${marks(REJECTABLE.length)})`,
    )
    .all(...unique, ...REJECTABLE) as { id: string; raw_key: string; web_key: string | null; thumb_key: string | null }[];

  let changed = 0;
  let failed = 0;
  const mark = db.prepare(
    `UPDATE media SET status = 'rejected', pinned_at = NULL WHERE id = ? AND status IN (${marks(REJECTABLE.length)})`,
  );
  for (const row of rows) {
    try {
      for (const key of [row.raw_key, row.web_key, row.thumb_key]) {
        if (key) await storage.remove(key);
      }
    } catch (error) {
      failed++;
      onError?.(row.id, errorMessage(error));
      continue;
    }
    changed += mark.run(row.id, ...REJECTABLE).changes;
  }
  return { changed, skipped: unique.length - changed - failed, failed };
}
