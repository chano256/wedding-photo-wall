import type {
  AdminDisplayState,
  AdminListStatus,
  AdminMediaList,
  AdminSession,
  AppSettings,
  BulkModerationResult,
  FeaturedInit,
  ModerationAction,
  ModerationResult,
  PinResult,
  SettingsPatch,
  UploadCompleteResponse,
  UploadInitResponse,
} from '@wedding/shared';
import { createRequest, jsonPost, type Fetch } from './http';

export interface AdminApi {
  session(): Promise<AdminSession>;
  login(passcode: string): Promise<void>;
  logout(): Promise<void>;
  listMedia(status: AdminListStatus, limit?: number): Promise<AdminMediaList>;
  moderate(id: string, action: ModerationAction): Promise<ModerationResult>;
  pinMedia(id: string): Promise<PinResult>;
  bulk(ids: string[], action: ModerationAction): Promise<BulkModerationResult>;
  initFeatured(body: FeaturedInit): Promise<UploadInitResponse>;
  completeFeatured(id: string): Promise<UploadCompleteResponse>;
  displayScreens(): Promise<AdminDisplayState>;
  nextOnScreen(screen: string): Promise<void>;
  getSettings(): Promise<AppSettings>;
  patchSettings(patch: SettingsPatch): Promise<AppSettings>;
}

export function createAdminApi(fetchImpl: Fetch = (...args) => fetch(...args)): AdminApi {
  const request = createRequest(fetchImpl);
  const base = '/api/admin';

  return {
    session: () => request<AdminSession>(`${base}/session`),
    login: async (passcode) => {
      await request(`${base}/login`, jsonPost({ passcode }));
    },
    logout: async () => {
      await request(`${base}/logout`, jsonPost());
    },
    listMedia: (status, limit = 200) => request<AdminMediaList>(`${base}/media?status=${status}&limit=${limit}`),
    moderate: (id, action) => request<ModerationResult>(`${base}/media/${encodeURIComponent(id)}/${action}`, jsonPost()),
    pinMedia: (id) => request<PinResult>(`${base}/media/${encodeURIComponent(id)}/pin`, jsonPost()),
    bulk: (ids, action) => request<BulkModerationResult>(`${base}/media/bulk`, jsonPost({ ids, action })),
    initFeatured: (body) => request<UploadInitResponse>(`${base}/featured/init`, jsonPost(body)),
    completeFeatured: (id) =>
      request<UploadCompleteResponse>(`${base}/featured/${encodeURIComponent(id)}/complete`, jsonPost()),
    displayScreens: () => request<AdminDisplayState>(`${base}/display`),
    nextOnScreen: async (screen) => {
      await request(`${base}/display/${encodeURIComponent(screen)}/next`, jsonPost());
    },
    getSettings: () => request<AppSettings>(`${base}/settings`),
    patchSettings: (patch) =>
      request<AppSettings>(`${base}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
  };
}

export const adminApi = createAdminApi();
