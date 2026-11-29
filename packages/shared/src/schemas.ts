import { z } from 'zod';
import { ALLOWED_CONTENT_TYPES, LIMITS, MEDIA_KINDS } from './constants';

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
