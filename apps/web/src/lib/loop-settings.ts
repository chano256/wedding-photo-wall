import { LIMITS, type AppSettings, type SettingsPatch } from '@wedding/shared';

export interface LoopSettingsDraft {
  photoSeconds: number;
  featuredEveryN: number;
}

export type LoopSettingsValidation =
  | { ok: true; patch: SettingsPatch }
  | { ok: false; field: keyof LoopSettingsDraft; message: string };

/**
 * Validates loop timing inputs against the shared LIMITS contract and returns only changed fields
 * so PATCH /api/admin/settings stays minimal.
 */
export function validateLoopSettings(draft: LoopSettingsDraft, current: AppSettings): LoopSettingsValidation {
  if (
    !Number.isInteger(draft.photoSeconds) ||
    draft.photoSeconds < LIMITS.photoSecondsMin ||
    draft.photoSeconds > LIMITS.photoSecondsMax
  ) {
    return {
      ok: false,
      field: 'photoSeconds',
      message: `Enter a whole number between ${LIMITS.photoSecondsMin} and ${LIMITS.photoSecondsMax} seconds.`,
    };
  }
  if (
    !Number.isInteger(draft.featuredEveryN) ||
    draft.featuredEveryN < LIMITS.featuredEveryNMin ||
    draft.featuredEveryN > LIMITS.featuredEveryNMax
  ) {
    return {
      ok: false,
      field: 'featuredEveryN',
      message: `Enter a whole number between ${LIMITS.featuredEveryNMin} and ${LIMITS.featuredEveryNMax}.`,
    };
  }

  const patch: SettingsPatch = {};
  if (draft.photoSeconds !== current.photoSeconds) patch.photoSeconds = draft.photoSeconds;
  if (draft.featuredEveryN !== current.featuredEveryN) patch.featuredEveryN = draft.featuredEveryN;
  return { ok: true, patch };
}
