import { z } from 'zod';
import { ALLOWED_CONTENT_TYPES, LIMITS, MEDIA_KINDS, type MediaKind } from './constants';

export const settingsPatchSchema = z
  .object({
    uploadsPaused: z.boolean(),
    featuredEveryN: z.number().int().min(LIMITS.featuredEveryNMin).max(LIMITS.featuredEveryNMax),
    photoSeconds: z.number().int().min(LIMITS.photoSecondsMin).max(LIMITS.photoSecondsMax),
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const tableCodeSchema = z
  .string()
  .min(4)
  .max(32)
  .regex(/^[A-Za-z0-9_-]+$/, 'Table codes use letters, digits, - and _ only');

const mediaFileFields = {
  kind: z.enum(MEDIA_KINDS),
  contentType: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive(),
};

function validateMediaFile(
  value: { kind: MediaKind; contentType: string; sizeBytes: number },
  ctx: z.RefinementCtx,
) {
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
}

export const uploadInitSchema = z
  .object({
    tableCode: tableCodeSchema,
    ...mediaFileFields,
  })
  .superRefine(validateMediaFile);
export type UploadInit = z.infer<typeof uploadInitSchema>;

export const featuredInitSchema = z
  .object({
    ...mediaFileFields,
    caption: z
      .string()
      .trim()
      .max(LIMITS.maxCaptionLength, `Caption is too long (max ${LIMITS.maxCaptionLength} characters)`)
      .transform((s) => (s.length === 0 ? null : s))
      .nullish()
      .transform((v) => v ?? null),
  })
  .superRefine(validateMediaFile);
export type FeaturedInit = z.input<typeof featuredInitSchema>;
export type FeaturedInitParsed = z.output<typeof featuredInitSchema>;

const mediaId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'Not a valid media id');

export const adminLoginSchema = z.object({
  passcode: z.string().min(1).max(200),
});

/** approve: show it. hide: stop showing it (reversible). Nothing is deleted from the admin. */
export const moderationActionSchema = z.enum(['approve', 'hide']);
export type ModerationAction = z.infer<typeof moderationActionSchema>;

export const tableCreateSchema = z
  .object({
    count: z
      .number()
      .int('Enter a whole number of tables')
      .min(1, 'Enter at least 1 table')
      .max(LIMITS.maxTables, `At most ${LIMITS.maxTables} tables are supported`),
  })
  .strict();
export type TableCreate = z.infer<typeof tableCreateSchema>;

export const tableRenameSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1, 'Table name cannot be empty')
      .max(
        LIMITS.maxTableLabelLength,
        `Table name is too long (max ${LIMITS.maxTableLabelLength} characters)`,
      ),
  })
  .strict();
export type TableRename = z.infer<typeof tableRenameSchema>;

export const bulkModerationSchema = z.object({
  ids: z.array(mediaId).min(1).max(200),
  action: moderationActionSchema,
});
