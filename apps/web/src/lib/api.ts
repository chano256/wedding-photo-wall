import type { ApiErrorBody, TableInfo, UploadCompleteResponse, UploadInit, UploadInitResponse } from '@wedding/shared';
import { ApiError } from './errors';

export interface Api {
  tableInfo(code: string): Promise<TableInfo>;
  initUpload(body: UploadInit): Promise<UploadInitResponse>;
  completeUpload(mediaId: string): Promise<UploadCompleteResponse>;
}

export function createApi(fetchImpl: typeof fetch = (...args) => fetch(...args)): Api {
  async function request<T>(path: string, init?: RequestInit): Promise<T> {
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
  }

  const post = (path: string, body: unknown) =>
    request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  return {
    tableInfo: (code) => request<TableInfo>(`/api/tables/${encodeURIComponent(code)}`),
    initUpload: (body) => post('/api/uploads/init', body) as Promise<UploadInitResponse>,
    completeUpload: (mediaId) =>
      post(`/api/uploads/${encodeURIComponent(mediaId)}/complete`, {}) as Promise<UploadCompleteResponse>,
  };
}

export const api = createApi();
