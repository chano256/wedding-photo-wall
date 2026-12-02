import type {
  AdminDisplayState,
  AdminListStatus,
  AdminMediaList,
  AdminSession,
  AdminSessionUser,
  AdminTable,
  AdminTableCreateResult,
  AdminTableList,
  AdminTableMetrics,
  AdminUser,
  AdminUserList,
  AppSettings,
  BulkModerationResult,
  DeleteMediaResult,
  FeaturedInit,
  ModerationAction,
  ModerationResult,
  PinResult,
  SettingsPatch,
  UploadCompleteResponse,
  UploadInitResponse,
  UserCreate,
  UserUpdate,
} from '@wedding/shared';
import { createRequest, jsonPost, type Fetch } from './http';

export interface QrCardsPrintOptions {
  tableId?: number;
  paper?: 'a4' | 'letter';
  layout?: '4up' | '2up' | '1up';
  title?: string;
  subtitle?: string;
  wifiSsid?: string;
  wifiPassword?: string;
  wifiSecurity?: 'WPA' | 'WEP' | 'nopass';
}

export function buildQrCardsUrl(opts: QrCardsPrintOptions = {}): string {
  const params = new URLSearchParams();
  if (opts.tableId !== undefined) params.set('tableId', String(opts.tableId));
  if (opts.paper) params.set('paper', opts.paper);
  if (opts.layout) params.set('layout', opts.layout);
  if (opts.title?.trim()) params.set('title', opts.title.trim());
  if (opts.subtitle?.trim()) params.set('subtitle', opts.subtitle.trim());
  if (opts.wifiSsid?.trim()) {
    params.set('wifiSsid', opts.wifiSsid.trim());
    if (opts.wifiSecurity) params.set('wifiSecurity', opts.wifiSecurity);
    if (opts.wifiSecurity !== 'nopass' && opts.wifiPassword) {
      params.set('wifiPassword', opts.wifiPassword);
    }
  }
  const qs = params.toString();
  return `/api/admin/tables/qr-cards${qs ? `?${qs}` : ''}`;
}

export function tableQrSvgUrl(tableId: number, download = false): string {
  return `/api/admin/tables/${tableId}/qr.svg${download ? '?download=1' : ''}`;
}

export interface AdminLoginResult {
  ok: true;
  user?: AdminSessionUser;
}

export interface AdminApi {
  session(): Promise<AdminSession>;
  login(passcode: string, username?: string): Promise<AdminLoginResult>;
  logout(): Promise<void>;
  listMedia(status: AdminListStatus, limit?: number): Promise<AdminMediaList>;
  moderate(id: string, action: ModerationAction): Promise<ModerationResult>;
  pinMedia(id: string): Promise<PinResult>;
  deleteMedia(id: string): Promise<DeleteMediaResult>;
  bulk(ids: string[], action: ModerationAction): Promise<BulkModerationResult>;
  initFeatured(body: FeaturedInit): Promise<UploadInitResponse>;
  completeFeatured(id: string): Promise<UploadCompleteResponse>;
  displayScreens(): Promise<AdminDisplayState>;
  nextOnScreen(screen: string): Promise<void>;
  tableMetrics(): Promise<AdminTableMetrics>;
  getSettings(): Promise<AppSettings>;
  patchSettings(patch: SettingsPatch): Promise<AppSettings>;
  listTables(): Promise<AdminTableList>;
  createTables(count: number): Promise<AdminTableCreateResult>;
  renameTable(id: number, label: string): Promise<AdminTable>;
  listUsers(): Promise<AdminUserList>;
  createUser(body: UserCreate): Promise<AdminUser>;
  updateUser(id: number, patch: UserUpdate): Promise<AdminUser>;
}

export function createAdminApi(fetchImpl: Fetch = (...args) => fetch(...args)): AdminApi {
  const request = createRequest(fetchImpl);
  const base = '/api/admin';

  return {
    session: () => request<AdminSession>(`${base}/session`),
    login: (passcode, username) => {
      const trimmed = username?.trim();
      const body = trimmed ? { username: trimmed, passcode } : { passcode };
      return request<AdminLoginResult>(`${base}/login`, jsonPost(body));
    },
    logout: async () => {
      await request(`${base}/logout`, jsonPost());
    },
    listMedia: (status, limit = 200) => request<AdminMediaList>(`${base}/media?status=${status}&limit=${limit}`),
    moderate: (id, action) => request<ModerationResult>(`${base}/media/${encodeURIComponent(id)}/${action}`, jsonPost()),
    pinMedia: (id) => request<PinResult>(`${base}/media/${encodeURIComponent(id)}/pin`, jsonPost()),
    deleteMedia: (id) =>
      request<DeleteMediaResult>(`${base}/media/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
      }),
    bulk: (ids, action) => request<BulkModerationResult>(`${base}/media/bulk`, jsonPost({ ids, action })),
    initFeatured: (body) => request<UploadInitResponse>(`${base}/featured/init`, jsonPost(body)),
    completeFeatured: (id) =>
      request<UploadCompleteResponse>(`${base}/featured/${encodeURIComponent(id)}/complete`, jsonPost()),
    displayScreens: () => request<AdminDisplayState>(`${base}/display`),
    nextOnScreen: async (screen) => {
      await request(`${base}/display/${encodeURIComponent(screen)}/next`, jsonPost());
    },
    tableMetrics: () => request<AdminTableMetrics>(`${base}/metrics/tables`),
    getSettings: () => request<AppSettings>(`${base}/settings`),
    patchSettings: (patch) =>
      request<AppSettings>(`${base}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    listTables: () => request<AdminTableList>(`${base}/tables`),
    createTables: (count) => request<AdminTableCreateResult>(`${base}/tables`, jsonPost({ count })),
    renameTable: (id, label) =>
      request<AdminTable>(`${base}/tables/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label }),
      }),
    listUsers: () => request<AdminUserList>(`${base}/users`),
    createUser: (body) => request<AdminUser>(`${base}/users`, jsonPost(body)),
    updateUser: (id, patch) =>
      request<AdminUser>(`${base}/users/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
  };
}

export const adminApi = createAdminApi();
