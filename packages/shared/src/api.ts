// Shapes of the HTTP API, shared by server and web. Types only.
import type { MediaKind, MediaStatus } from './constants';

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

/** GET /api/admin/session (always 200) */
export interface AdminSession {
  enabled: boolean;
  authenticated: boolean;
}

/** Tabs the moderation screen can list. */
export const ADMIN_LIST_STATUSES = ['pending', 'approved', 'hidden', 'processing'] as const;
export type AdminListStatus = (typeof ADMIN_LIST_STATUSES)[number];

export interface AdminMediaItem {
  id: string;
  kind: MediaKind;
  status: MediaStatus;
  isFeatured: boolean;
  caption: string | null;
  /** null for featured media, which belongs to no table. */
  tableLabel: string | null;
  sizeBytes: number | null;
  createdAt: number;
  approvedAt: number | null;
  /** Temporary link to the original file. */
  url: string;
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

/** POST /api/admin/media/bulk */
export interface BulkModerationResult {
  changed: number;
  skipped: number;
  /** Items whose files could not be deleted from storage (reject only); they are left as they were. */
  failed?: number;
}

/** Current settings, as returned by GET/PATCH /api/admin/settings. */
export interface AppSettings {
  uploadsPaused: boolean;
  featuredEveryN: number;
  photoSeconds: number;
}
