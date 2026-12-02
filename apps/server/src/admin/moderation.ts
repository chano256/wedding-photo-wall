import type { ModerationAction } from '@wedding/shared';
import type { DB } from '../db';

/** Which statuses each action may be applied to. Anything else is left alone. */
const ALLOWED_FROM: Record<ModerationAction, readonly string[]> = {
  approve: ['pending', 'hidden'],
  hide: ['pending', 'approved'],
};
const RESULT: Record<ModerationAction, string> = { approve: 'approved', hide: 'hidden' };

export interface ModerationOutcome {
  changed: number;
  skipped: number;
}

/**
 * Nothing is ever deleted from the admin: only approve and hide (both reversible). Files stay in
 * storage until the owner reviews everything after the wedding.
 *
 * Apply an action to many items at once, in one transaction. Items not in an allowed state (for
 * example already approved, or still uploading) are skipped, never forced.
 */
export function moderate(
  db: DB,
  ids: string[],
  action: ModerationAction,
  now: number,
  userId: number | null = null,
): ModerationOutcome {
  const unique = [...new Set(ids)];
  const allowed = ALLOWED_FROM[action];
  const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');

  // Hiding also un-pins: a hidden item must not stay queued to be shown next.
  const sql =
    action === 'approve'
      ? `UPDATE media SET status = 'approved', approved_at = ?, moderated_by_user_id = ?, moderated_at = ? WHERE id IN (${marks(unique.length)}) AND status IN (${marks(allowed.length)})`
      : `UPDATE media SET status = 'hidden', pinned_at = NULL, moderated_by_user_id = ?, moderated_at = ? WHERE id IN (${marks(unique.length)}) AND status IN (${marks(allowed.length)})`;
  const params =
    action === 'approve' ? [now, userId, now, ...unique, ...allowed] : [userId, now, ...unique, ...allowed];

  const changed = db.transaction(() => db.prepare(sql).run(...params).changes)();
  return { changed, skipped: unique.length - changed };
}

export const resultingStatus = (action: ModerationAction) => RESULT[action];
