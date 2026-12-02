import { describe, expect, it } from 'vitest';
import { buildQrCardsUrl, createAdminApi, tableQrSvgUrl } from '../src/lib/admin-api';
import { ApiError } from '../src/lib/errors';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function recorder(response: () => Response = () => json(200, {})) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const api = createAdminApi(async (url, init) => {
    calls.push({ url: String(url), init });
    return response();
  });
  return { api, calls, body: (i: number) => JSON.parse(String(calls[i]?.init?.body)) };
}

describe('admin api client', () => {
  it('sends the passcode as JSON, with optional username', async () => {
    const r = recorder();
    await r.api.login('correct-horse-battery');
    await r.api.login('toast-1234', '  sarah  ');
    expect(r.calls[0]?.url).toBe('/api/admin/login');
    expect(r.calls[0]?.init?.method).toBe('POST');
    expect(new Headers(r.calls[0]?.init?.headers).get('content-type')).toBe('application/json');
    expect(r.body(0)).toEqual({ passcode: 'correct-horse-battery' });
    expect(r.body(1)).toEqual({ username: 'sarah', passcode: 'toast-1234' });
  });

  it('lists, creates, and updates moderator users', async () => {
    const r = recorder();
    await r.api.listUsers();
    await r.api.createUser({ username: 'sarah', displayName: 'Sarah', passcode: 'toast-1234' });
    await r.api.updateUser(2, { disabled: true });
    expect(r.calls.map((c) => c.url)).toEqual(['/api/admin/users', '/api/admin/users', '/api/admin/users/2']);
    expect(r.calls[1]?.init?.method).toBe('POST');
    expect(r.body(1)).toEqual({ username: 'sarah', displayName: 'Sarah', passcode: 'toast-1234' });
    expect(r.calls[2]?.init?.method).toBe('PATCH');
    expect(r.body(2)).toEqual({ disabled: true });
  });

  it('lists a tab with a limit, and moderates by id', async () => {
    const r = recorder();
    await r.api.listMedia('approved');
    await r.api.listMedia('hidden', 20);
    await r.api.moderate('01M8MEP8T94NTG4GYJHTX78JCZ', 'hide');
    await r.api.moderate('01M8MEP8T94NTG4GYJHTX78JCZ', 'approve');
    expect(r.calls.map((c) => c.url)).toEqual([
      '/api/admin/media?status=approved&limit=200',
      '/api/admin/media?status=hidden&limit=20',
      '/api/admin/media/01M8MEP8T94NTG4GYJHTX78JCZ/hide',
      '/api/admin/media/01M8MEP8T94NTG4GYJHTX78JCZ/approve',
    ]);
    expect(r.calls[2]?.init?.method).toBe('POST');
  });

  it('reads the screens and presses Next on one by name', async () => {
    const r = recorder();
    await r.api.displayScreens();
    await r.api.nextOnScreen('2');
    expect(r.calls.map((c) => c.url)).toEqual(['/api/admin/display', '/api/admin/display/2/next']);
    expect(r.calls[1]?.init?.method).toBe('POST');
  });

  it('sends bulk actions and settings changes as JSON', async () => {
    const r = recorder();
    await r.api.bulk(['a', 'b'], 'hide');
    await r.api.patchSettings({ uploadsPaused: true, featuredEveryN: 6, photoSeconds: 10 });
    expect(r.calls[0]?.url).toBe('/api/admin/media/bulk');
    expect(r.body(0)).toEqual({ ids: ['a', 'b'], action: 'hide' });
    expect(r.calls[1]?.init?.method).toBe('PATCH');
    expect(r.body(1)).toEqual({ uploadsPaused: true, featuredEveryN: 6, photoSeconds: 10 });
  });

  it('supports featured uploads and pinning an item', async () => {
    const r = recorder();
    await r.api.initFeatured({ kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500, caption: 'Toast' });
    await r.api.completeFeatured('01M8MEP8T94NTG4GYJHTX78JCZ');
    await r.api.pinMedia('01M8MEP8T94NTG4GYJHTX78JCZ');
    expect(r.calls.map((c) => c.url)).toEqual([
      '/api/admin/featured/init',
      '/api/admin/featured/01M8MEP8T94NTG4GYJHTX78JCZ/complete',
      '/api/admin/media/01M8MEP8T94NTG4GYJHTX78JCZ/pin',
    ]);
    expect(r.body(0)).toEqual({ kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500, caption: 'Toast' });
    expect(r.calls[1]?.init?.method).toBe('POST');
    expect(r.calls[2]?.init?.method).toBe('POST');
  });

  it('turns failures into ApiError with the server message, so the UI can react to 401', async () => {
    const r = recorder(() => json(401, { error: 'unauthorized', message: 'Please log in.' }));
    const error = await r.api.getSettings().catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, code: 'unauthorized', message: 'Please log in.' });
  });

  it('surfaces a lockout with its message', async () => {
    const r = recorder(() => json(429, { error: 'locked_out', message: 'Too many wrong attempts.', retryAfterSeconds: 300 }));
    const error = await r.api.login('whatever-long-pass').catch((e) => e);
    expect(error).toMatchObject({ status: 429, code: 'locked_out', retryAfterSeconds: 300 });
  });

  it('uploads featured media directly and supports listing/renaming tables', async () => {
    const r = recorder();
    await r.api.initFeatured({ kind: 'photo', contentType: 'image/jpeg', sizeBytes: 500, caption: null });
    await r.api.completeFeatured('01M8MEP8T94NTG4GYJHTX78JCZ');
    await r.api.listTables();
    await r.api.renameTable(1, 'Family');

    expect(r.calls[0]?.url).toBe('/api/admin/featured/init');
    expect(r.calls[1]?.url).toBe('/api/admin/featured/01M8MEP8T94NTG4GYJHTX78JCZ/complete');
    expect(r.calls[2]?.url).toBe('/api/admin/tables');
    expect(r.calls[3]?.url).toBe('/api/admin/tables/1');
    expect(r.calls[3]?.init?.method).toBe('PATCH');
    expect(r.body(3)).toEqual({ label: 'Family' });
  });

  it('creates tables and builds QR SVG and printable card URLs', async () => {
    const r = recorder();
    await r.api.createTables(12);
    expect(r.calls[0]?.url).toBe('/api/admin/tables');
    expect(r.calls[0]?.init?.method).toBe('POST');
    expect(r.body(0)).toEqual({ count: 12 });

    expect(tableQrSvgUrl(7)).toBe('/api/admin/tables/7/qr.svg');
    expect(tableQrSvgUrl(7, true)).toBe('/api/admin/tables/7/qr.svg?download=1');
    expect(buildQrCardsUrl()).toBe('/api/admin/tables/qr-cards');
    expect(
      buildQrCardsUrl({
        tableId: 3,
        paper: 'letter',
        layout: '1up',
        title: '  Allan & Valine  ',
        wifiSsid: 'VenueNet',
        wifiPassword: 'pw',
        wifiSecurity: 'WPA',
      }),
    ).toBe('/api/admin/tables/qr-cards?tableId=3&paper=letter&layout=1up&title=Allan+%26+Valine&wifiSsid=VenueNet&wifiSecurity=WPA&wifiPassword=pw');
    expect(
      buildQrCardsUrl({
        wifiSsid: 'OpenNet',
        wifiPassword: 'ignored',
        wifiSecurity: 'nopass',
      }),
    ).toBe('/api/admin/tables/qr-cards?wifiSsid=OpenNet&wifiSecurity=nopass');
  });

  it('sends JSON DELETE for permanent media deletion', async () => {
    const r = recorder(() => json(200, { id: '01M8MEP8T94NTG4GYJHTX78JCZ', deleted: true }));
    const res = await r.api.deleteMedia('01M8MEP8T94NTG4GYJHTX78JCZ');
    expect(res).toEqual({ id: '01M8MEP8T94NTG4GYJHTX78JCZ', deleted: true });
    expect(r.calls[0]?.url).toBe('/api/admin/media/01M8MEP8T94NTG4GYJHTX78JCZ');
    expect(r.calls[0]?.init?.method).toBe('DELETE');
    expect(new Headers(r.calls[0]?.init?.headers).get('content-type')).toBe('application/json');
  });

  it('fetches table leaderboard metrics', async () => {
    const r = recorder(() =>
      json(200, {
        tables: [],
        totals: { approvedCount: 0, approvedPhotos: 0, approvedVideos: 0, pendingCount: 0, activeTables: 0, uniqueDevices: 0 },
      }),
    );
    const res = await r.api.tableMetrics();
    expect(r.calls[0]?.url).toBe('/api/admin/metrics/tables');
    expect(res.totals.approvedCount).toBe(0);
  });
});
