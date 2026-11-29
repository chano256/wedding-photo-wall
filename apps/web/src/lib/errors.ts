import type { ApiErrorBody } from '@wedding/shared';

/** An /api call failed. status 0 means the request never got a response (network down). */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly body: ApiErrorBody | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  get retryAfterSeconds(): number | undefined {
    return this.body?.retryAfterSeconds;
  }
}

/** The direct upload to storage failed. status 0 means the connection failed or timed out. */
export class PutError extends Error {
  constructor(
    public readonly status: number,
    message = `Upload to storage failed (${status})`,
  ) {
    super(message);
    this.name = 'PutError';
  }
}

/** A problem we can explain to the guest in plain words. */
export class UploadError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    /** Whether pressing "Try again" can help. */
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'UploadError';
  }
}
