// Shapes of the HTTP API, shared by server and web. Types only.
import type { MediaKind, MediaStatus, UserRole } from './constants';

export type UploadRejectionReason = 'empty' | 'too_large' | 'wrong_type';

/** Error body returned by every /api route. `error` is a stable machine code. */
export interface ApiErrorBody {
  error: string;
  message: string;
  reason?: UploadRejectionReason;
  retryAfterSeconds?: number;
  issues?: { path: string; message: string }[];
}

/** GET /api/tables/:code */
export interface TableInfo {
  label: string;
  uploadsPaused: boolean;
  themeAccent: string;
}

/** POST /api/uploads/init -> 201 */
export interface UploadInitResponse {
  mediaId: string;
  upload: { url: string; method: 'PUT'; headers: Record<string, string> };
}

/** POST /api/uploads/:id/complete -> 200 */
export interface UploadCompleteResponse {
  mediaId: string;
  status: MediaStatus;
}

/* ----------------------------- admin ----------------------------- */

export interface AdminSessionUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
}

/** GET /api/admin/session (always 200) */
export interface AdminSession {
  enabled: boolean;
  authenticated: boolean;
  user?: AdminSessionUser;
}

export interface AdminUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  disabled: boolean;
  createdAt: number;
}

export interface AdminUserList {
  users: AdminUser[];
}

export interface AdminTable {
  id: number;
  code: string;
  label: string;
}

export interface AdminTableList {
  tables: AdminTable[];
}

/** POST /api/admin/tables -> 201 */
export interface AdminTableCreateResult {
  created: AdminTable[];
  tables: AdminTable[];
}

export interface AdminTableMetric {
  tableId: number;
  label: string;
  approvedCount: number;
  approvedPhotos: number;
  approvedVideos: number;
  pendingCount: number;
  uniqueDevices: number;
}

/** GET /api/admin/metrics/tables */
export interface AdminTableMetrics {
  tables: AdminTableMetric[];
  totals: {
    approvedCount: number;
    approvedPhotos: number;
    approvedVideos: number;
    pendingCount: number;
    activeTables: number;
    uniqueDevices: number;
  };
}

/** Tabs the moderation screen can list. */
export const ADMIN_LIST_STATUSES = ['pending', 'approved', 'hidden', 'processing'] as const;
export type AdminListStatus = (typeof ADMIN_LIST_STATUSES)[number];

export interface AdminMediaItem {
  id: string;
  kind: MediaKind;
  status: MediaStatus;
  isFeatured: boolean;
  pinned: boolean;
  caption: string | null;
  /** null for featured media, which belongs to no table. */
  tableLabel: string | null;
  sizeBytes: number | null;
  durationMs: number | null;
  createdAt: number;
  approvedAt: number | null;
  /** Display name of the user who last approved or hid this item. */
  moderatedBy: string | null;
  moderatedAt: number | null;
  /** Temporary link to the display-ready file (or original if not transcoded). */
  url: string;
  /** Temporary link to the JPEG thumbnail/poster frame when available. */
  thumbUrl: string | null;
}

/** GET /api/admin/media */
export interface AdminMediaList {
  items: AdminMediaItem[];
  counts: Record<MediaStatus, number>;
  nextCursor: string | null;
}

/** POST /api/admin/media/:id/(approve|hide) */
export interface ModerationResult {
  id: string;
  status: MediaStatus;
}

/** POST /api/admin/media/:id/pin */
export interface PinResult {
  id: string;
  pinnedAt: number;
}

/** DELETE /api/admin/media/:id (super admin only) */
export interface DeleteMediaResult {
  id: string;
  deleted: true;
}

/** POST /api/admin/media/bulk */
export interface BulkModerationResult {
  changed: number;
  skipped: number;
}

/** Current settings, as returned by GET/PATCH /api/admin/settings. */
export interface AppSettings {
  uploadsPaused: boolean;
  featuredEveryN: number;
  photoSeconds: number;
  themeAccent: string;
}

/* ---------------------------------- venue display ---------------------------------- */

/** One thing to show on the venue screen. `url` is a temporary link to the display-ready file. */
export interface DisplayItem {
  id: string;
  kind: MediaKind;
  url: string;
  /** Temporary link to the JPEG poster frame when available. */
  posterUrl?: string | null;
  caption: string | null;
  /** Our own (featured) media rather than a guest upload. */
  featured: boolean;
  /** Table label where a guest photo/video was uploaded (null for featured media). */
  tableLabel?: string | null;
  /** Pinned by an admin to show next (once). */
  pinned?: boolean;
}

/**
 * GET /api/display/playlist?screen=<name>&current=<media id>
 * `items` holds approved guest media newest first (interleaved fairly across devices),
 * then featured media. The screen decides the order it plays them in (new guest items first,
 * one featured item every `featuredEveryN`). `skip` changes whenever an admin presses Next
 * for this screen.
 */
export interface DisplayPlaylist {
  items: DisplayItem[];
  photoSeconds: number;
  featuredEveryN: number;
  skip: number;
  /** Total approved guest items (used for the periodic collage memory counter). */
  totalGuestCount?: number;
  /** Couple-selected wedding theme accent hex color. */
  themeAccent?: string;
}

/** A screen that polled recently, as listed to the admin by GET /api/admin/display. */
export interface AdminDisplayScreen {
  screen: string;
  secondsSinceSeen: number;
  /** What it is showing now (null before its first item, or if that item no longer exists). */
  current: AdminMediaItem | null;
}

export interface AdminDisplayState {
  screens: AdminDisplayScreen[];
}
