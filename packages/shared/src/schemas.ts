import { z } from 'zod';
import { ALLOWED_CONTENT_TYPES, HEX_COLOR_PATTERN, LIMITS, MEDIA_KINDS, type MediaKind } from './constants';

export const settingsPatchSchema = z
  .object({
    uploadsPaused: z.boolean(),
    featuredEveryN: z.number().int().min(LIMITS.featuredEveryNMin).max(LIMITS.featuredEveryNMax),
    photoSeconds: z.number().int().min(LIMITS.photoSecondsMin).max(LIMITS.photoSecondsMax),
    themeAccent: z
      .string()
      .trim()
      .regex(HEX_COLOR_PATTERN, 'Enter a 6-digit hex color like #8c6642')
      .transform((s) => s.toLowerCase()),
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
  username: z.string().trim().max(40).optional(),
  passcode: z.string().min(1).max(200),
});

export const userCreateSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(2, 'Username must be at least 2 characters')
      .max(LIMITS.maxUsernameLength, `Username is too long (max ${LIMITS.maxUsernameLength} characters)`)
      .regex(/^[a-zA-Z0-9._-]+$/, 'Username may use letters, numbers, ., _ and - only')
      .transform((s) => s.toLowerCase()),
    displayName: z
      .string()
      .trim()
      .min(1, 'Name cannot be empty')
      .max(LIMITS.maxDisplayNameLength, `Name is too long (max ${LIMITS.maxDisplayNameLength} characters)`),
    passcode: z
      .string()
      .min(LIMITS.minModeratorPasscodeLength, `Passcode must be at least ${LIMITS.minModeratorPasscodeLength} characters`)
      .max(100, 'Passcode is too long (max 100 characters)'),
  })
  .strict();
export type UserCreate = z.input<typeof userCreateSchema>;

export const userUpdateSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(1, 'Name cannot be empty')
      .max(LIMITS.maxDisplayNameLength, `Name is too long (max ${LIMITS.maxDisplayNameLength} characters)`),
    passcode: z
      .string()
      .min(LIMITS.minModeratorPasscodeLength, `Passcode must be at least ${LIMITS.minModeratorPasscodeLength} characters`)
      .max(100, 'Passcode is too long (max 100 characters)'),
    disabled: z.boolean(),
  })
  .partial()
  .strict()
  .refine(
    (v) => v.displayName !== undefined || v.passcode !== undefined || v.disabled !== undefined,
    'Provide at least one field to update',
  );
export type UserUpdate = z.infer<typeof userUpdateSchema>;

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
