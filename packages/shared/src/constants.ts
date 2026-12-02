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
  maxScreens: 50,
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

export const DEFAULT_THEME_ACCENT = '#8c6642';

export interface ThemePreset {
  readonly id: string;
  readonly name: string;
  readonly accent: string;
}

/**
 * Curated wedding theme accent presets. `default` preserves the product brand palette.
 */
export const THEME_PRESETS: readonly ThemePreset[] = [
  { id: 'default', name: 'Default (Champagne)', accent: DEFAULT_THEME_ACCENT },
  { id: 'sage', name: 'Sage', accent: '#3d6b56' },
  { id: 'dusty-rose', name: 'Dusty Rose', accent: '#a85c6b' },
  { id: 'burgundy', name: 'Burgundy', accent: '#7a263a' },
  { id: 'navy', name: 'Navy', accent: '#243b6b' },
  { id: 'terracotta', name: 'Terracotta', accent: '#b45334' },
  { id: 'emerald', name: 'Emerald', accent: '#166552' },
  { id: 'plum', name: 'Plum', accent: '#623a6d' },
] as const;

export const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** Normalize a 6-digit hex color or fall back to the brand default. */
export function normalizeHexColor(value: string | null | undefined, fallback = DEFAULT_THEME_ACCENT): string {
  const trimmed = value?.trim();
  if (trimmed && HEX_COLOR_PATTERN.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return fallback;
}

/** Pick dark or white button text based on WCAG relative luminance so custom colors stay legible. */
export function contrastInkForHex(hex: string): '#ffffff' | '#1c1917' {
  const normalized = normalizeHexColor(hex);
  const r = Number.parseInt(normalized.slice(1, 3), 16) / 255;
  const g = Number.parseInt(normalized.slice(3, 5), 16) / 255;
  const b = Number.parseInt(normalized.slice(5, 7), 16) / 255;
  const linear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return luminance > 0.42 ? '#1c1917' : '#ffffff';
}

export const SETTING_KEYS = [
  'uploads_paused',
  'featured_every_n',
  'photo_seconds',
  'theme_accent',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/**
 * Parse a display screen number (`1`..`LIMITS.maxScreens`).
 * Returns `null` when missing, non-numeric, or out of range.
 */
export function parseScreenNumber(value: string | null | undefined): number | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 48 || code > 57) return null;
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1 || n > LIMITS.maxScreens) return null;
  return n;
}

/** Normalize a display screen query param to its canonical numeric string, defaulting to `'1'`. */
export function normalizeScreenId(value: string | null | undefined): string {
  return String(parseScreenNumber(value) ?? 1);
}

/** Values are stored as strings in the `settings` table. Keep in sync with the migrations. */
export const DEFAULT_SETTINGS: Readonly<Record<SettingKey, string>> = {
  uploads_paused: 'false',
  featured_every_n: '4',
  photo_seconds: '8',
  theme_accent: DEFAULT_THEME_ACCENT,
};
