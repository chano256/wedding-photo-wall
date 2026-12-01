import type { ApiErrorBody } from '@wedding/shared';
import { ApiError } from './errors';

export type Fetch = typeof fetch;

/** JSON request helper: parses the body, and turns every failure into an ApiError. */
export function createRequest(fetchImpl: Fetch) {
  return async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(path, init);
    } catch {
      throw new ApiError(0, 'network', 'We could not reach the server. Please check your connection.');
    }

    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* not JSON, e.g. a proxy error page */
    }

    if (!res.ok) {
      const body = (json && typeof json === 'object' ? (json as Partial<ApiErrorBody>) : null) as ApiErrorBody | null;
      throw new ApiError(
        res.status,
        body?.error ?? `http_${res.status}`,
        body?.message ?? 'Something went wrong. Please try again.',
        body,
      );
    }
    return json as T;
  };
}

export const jsonPost = (body: unknown = {}): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
