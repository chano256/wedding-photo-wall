// Shapes of the HTTP API, shared by server and web. Types only.
import type { MediaStatus } from './constants';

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
