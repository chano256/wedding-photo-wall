import { z } from 'zod';
import { ALLOWED_CONTENT_TYPES, LIMITS, MEDIA_KINDS } from './constants';

export const settingsPatchSchema = z
  .object({
    uploadsPaused: z.boolean(),
    featuredEveryN: z.number().int().min(1).max(20),
    photoSeconds: z.number().int().min(3).max(60),
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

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

const mediaId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'Not a valid media id');

export const adminLoginSchema = z.object({
  passcode: z.string().min(1).max(200),
});

/** approve: show it. hide: stop showing it (reversible). reject: delete the file for good. */
export const moderationActionSchema = z.enum(['approve', 'hide', 'reject']);
export type ModerationAction = z.infer<typeof moderationActionSchema>;

export const bulkModerationSchema = z.object({
  ids: z.array(mediaId).min(1).max(200),
  action: moderationActionSchema,
});
