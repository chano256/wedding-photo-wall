// Plain constants and types. Deliberately free of runtime dependencies (no zod) so the guest
// web page can import them without pulling the validation library into its bundle.

export const MEDIA_KINDS = ['photo', 'video'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/**
 * Media lifecycle:
 *   uploading -> (photo)  pending
 *   uploading -> (video)  processing -> pending
 *   pending   -> approved | hidden | rejected
 * A video only enters the moderation queue (`pending`) after processing succeeded,
 * so anything the admin can approve is always playable.
 */
export const MEDIA_STATUSES = [
  'uploading',
  'processing',
  'pending',
  'approved',
  'hidden',
  'rejected',
] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

export const USER_ROLES = ['super', 'moderator'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const LIMITS = {
  maxVideoSeconds: 10,
  maxVideoBytes: 50 * 1024 * 1024,
  /** Server-side ceiling for a photo after client-side resize (client targets far less). */
  maxPhotoBytes: 12 * 1024 * 1024,
  /** Client resizes photos so the longest edge is at most this many pixels. */
  photoMaxEdgePx: 1600,
  maxCaptionLength: 200,
  maxTableLabelLength: 40,
  maxTables: 200,
  featuredEveryNMin: 1,
  featuredEveryNMax: 20,
  photoSecondsMin: 3,
  photoSecondsMax: 60,
  minModeratorPasscodeLength: 6,
  maxUsernameLength: 32,
  maxDisplayNameLength: 50,
} as const;

/**
 * Photos must be browser-renderable on the display machine, so HEIC/HEIF is intentionally
 * absent: the client converts to JPEG while resizing.
 */
export const ALLOWED_CONTENT_TYPES = {
  photo: ['image/jpeg', 'image/png', 'image/webp'],
  video: ['video/mp4', 'video/quicktime', 'video/webm'],
} as const satisfies Record<MediaKind, readonly string[]>;

export const SETTING_KEYS = [
  'uploads_paused',
  'featured_every_n',
  'photo_seconds',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/** Values are stored as strings in the `settings` table. Keep in sync with the migrations. */
export const DEFAULT_SETTINGS: Readonly<Record<SettingKey, string>> = {
  uploads_paused: 'false',
  featured_every_n: '4',
  photo_seconds: '8',
};
