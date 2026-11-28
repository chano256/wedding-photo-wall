import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/* Media                                                                      */
/* -------------------------------------------------------------------------- */

export const MEDIA_KINDS = ['photo', 'video'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/**
 * Media lifecycle:
 *   uploading -> (photo)  pending                      (or approved if auto-approve is on)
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

export const LIMITS = {
  maxVideoSeconds: 10,
  maxVideoBytes: 30 * 1024 * 1024,
  /** Server-side ceiling for a photo after client-side resize (client targets far less). */
  maxPhotoBytes: 12 * 1024 * 1024,
  /** Client resizes photos so the longest edge is at most this many pixels. */
  photoMaxEdgePx: 1600,
} as const;

/**
 * Photos must be browser-renderable on the display machine, so HEIC/HEIF is intentionally
 * absent: the client converts to JPEG while resizing.
 */
export const ALLOWED_CONTENT_TYPES = {
  photo: ['image/jpeg', 'image/png', 'image/webp'],
  video: ['video/mp4', 'video/quicktime', 'video/webm'],
} as const satisfies Record<MediaKind, readonly string[]>;

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

export const SETTING_KEYS = [
  'uploads_paused',
  'auto_approve_photos',
  'featured_every_n',
  'photo_seconds',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/** Values are stored as strings in the `settings` table. Keep in sync with migration 001. */
export const DEFAULT_SETTINGS: Readonly<Record<SettingKey, string>> = {
  uploads_paused: 'false',
  auto_approve_photos: 'false',
  featured_every_n: '4',
  photo_seconds: '8',
};

export const settingsPatchSchema = z
  .object({
    uploads_paused: z.boolean(),
    auto_approve_photos: z.boolean(),
    featured_every_n: z.number().int().min(1).max(20),
    photo_seconds: z.number().int().min(3).max(60),
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

/* -------------------------------------------------------------------------- */
/* Upload contract                                                            */
/* -------------------------------------------------------------------------- */

export const tableCodeSchema = z
  .string()
  .min(4)
  .max(32)
  .regex(/^[A-Za-z0-9_-]+$/, 'Table codes use letters, digits, - and _ only');

export const uploadInitSchema = z
  .object({
    tableCode: tableCodeSchema,
    kind: z.enum(MEDIA_KINDS),
    contentType: z.string().min(1).max(100),
    sizeBytes: z.number().int().positive(),
  })
  .superRefine((value, ctx) => {
    const allowed: readonly string[] = ALLOWED_CONTENT_TYPES[value.kind];
    if (!allowed.includes(value.contentType)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contentType'],
        message: `Unsupported ${value.kind} type: ${value.contentType}`,
      });
    }
    const max = value.kind === 'photo' ? LIMITS.maxPhotoBytes : LIMITS.maxVideoBytes;
    if (value.sizeBytes > max) {
      ctx.addIssue({
        code: 'custom',
        path: ['sizeBytes'],
        message: `File is too large (max ${Math.round(max / 1024 / 1024)} MB)`,
      });
    }
  });
export type UploadInit = z.infer<typeof uploadInitSchema>;
