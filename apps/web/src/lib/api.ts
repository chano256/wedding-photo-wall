import type { TableInfo, UploadCompleteResponse, UploadInit, UploadInitResponse } from '@wedding/shared';
import { createRequest, jsonPost } from './http';

export interface Api {
  tableInfo(code: string): Promise<TableInfo>;
  initUpload(body: UploadInit): Promise<UploadInitResponse>;
  completeUpload(mediaId: string): Promise<UploadCompleteResponse>;
}

export function createApi(fetchImpl: typeof fetch = (...args) => fetch(...args)): Api {
  const request = createRequest(fetchImpl);

  return {
    tableInfo: (code) => request<TableInfo>(`/api/tables/${encodeURIComponent(code)}`),
    initUpload: (body) => request<UploadInitResponse>('/api/uploads/init', jsonPost(body)),
    completeUpload: (mediaId) =>
      request<UploadCompleteResponse>(`/api/uploads/${encodeURIComponent(mediaId)}/complete`, jsonPost()),
  };
}

export const api = createApi();
