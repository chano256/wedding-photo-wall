import { check, sleep } from 'k6';
import { b64decode } from 'k6/encoding';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';
const TABLE_CODE = __ENV.TABLE_CODE;
const ADMIN_PASSCODE = __ENV.ADMIN_PASSCODE;
const MODE = __ENV.MODE === 'full' ? 'full' : 'quick';

if (!TABLE_CODE) throw new Error('TABLE_CODE env var is required');
if (!ADMIN_PASSCODE) throw new Error('ADMIN_PASSCODE env var is required');

// Minimal valid 64-byte JPEG (passes magic-byte sniffing and size checks).
const JPEG_BYTES = b64decode(
  '/9j/4AAQSkZJRgABAQAAAQABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/2Q==',
  'std',
);

const uploadE2eMs = new Trend('upload_e2e_ms', true);
const playlistUpdateMs = new Trend('playlist_update_ms', true);
const uploadFailed = new Counter('upload_failed');
const displayPollFailed = new Counter('display_poll_failed');
const uploadsCompleted = new Counter('uploads_completed');
const adminApproved = new Counter('admin_approved');

export const options =
  MODE === 'full'
    ? {
        scenarios: {
          all_200_at_once: {
            executor: 'per-vu-iterations',
            exec: 'burstUpload',
            vus: 200,
            iterations: 1,
            startTime: '0s',
            maxDuration: '1m',
          },
          steady_guests: {
            executor: 'per-vu-iterations',
            exec: 'guestUpload',
            vus: 200,
            iterations: 3,
            startTime: '1m',
            maxDuration: '9m',
            gracefulStop: '15s',
          },
          admin_moderator: {
            executor: 'constant-vus',
            exec: 'adminModerate',
            vus: 1,
            duration: '10m30s',
          },
          display_screens: {
            executor: 'constant-vus',
            exec: 'displayScreen',
            vus: 3,
            duration: '10m30s',
          },
        },
        thresholds: {
          http_req_failed: ['rate==0'],
          upload_failed: ['count==0'],
          display_poll_failed: ['count==0'],
          upload_e2e_ms: ['p(95)<5000', 'max<15000'],
          playlist_update_ms: ['p(95)<10000'],
        },
      }
    : {
        scenarios: {
          all_200_at_once: {
            executor: 'per-vu-iterations',
            exec: 'burstUpload',
            vus: 200,
            iterations: 1,
            startTime: '0s',
            maxDuration: '30s',
          },
          second_wave: {
            executor: 'per-vu-iterations',
            exec: 'guestUpload',
            vus: 200,
            iterations: 1,
            startTime: '4s',
            maxDuration: '30s',
            gracefulStop: '10s',
          },
          admin_moderator: {
            executor: 'constant-vus',
            exec: 'adminModerate',
            vus: 1,
            duration: '18s',
          },
          display_screens: {
            executor: 'constant-vus',
            exec: 'displayScreen',
            vus: 3,
            duration: '18s',
          },
        },
        thresholds: {
          http_req_failed: ['rate==0'],
          upload_failed: ['count==0'],
          display_poll_failed: ['count==0'],
          upload_e2e_ms: ['p(95)<5000', 'max<15000'],
          playlist_update_ms: ['p(95)<10000'],
        },
      };

let deviceCookie = '';

function runSingleUpload() {
  if (!deviceCookie) {
    const tbl = http.get(`${BASE_URL}/api/tables/${TABLE_CODE}`, {
      tags: { name: 'table_info' },
    });
    if (tbl.status !== 200) {
      uploadFailed.add(1);
      return;
    }
    deviceCookie = (tbl.cookies.wd && tbl.cookies.wd[0] && tbl.cookies.wd[0].value) || '';
  }

  const cookieHeader = deviceCookie ? { Cookie: `wd=${deviceCookie}` } : {};
  const startedAt = Date.now();
  const initRes = http.post(
    `${BASE_URL}/api/uploads/init`,
    JSON.stringify({
      tableCode: TABLE_CODE,
      kind: 'photo',
      contentType: 'image/jpeg',
      sizeBytes: JPEG_BYTES.byteLength,
    }),
    {
      headers: { 'Content-Type': 'application/json', ...cookieHeader },
      tags: { name: 'upload_init' },
    },
  );

  if (initRes.status !== 201) {
    uploadFailed.add(1);
    return;
  }

  if (!deviceCookie && initRes.cookies.wd && initRes.cookies.wd[0]) {
    deviceCookie = initRes.cookies.wd[0].value;
  }
  const completeCookieHeader = deviceCookie ? { Cookie: `wd=${deviceCookie}` } : {};

  const { mediaId, upload } = initRes.json();
  const putRes = http.put(upload.url, JPEG_BYTES, {
    headers: upload.headers,
    tags: { name: 'storage_put' },
  });
  if (putRes.status < 200 || putRes.status >= 300) {
    uploadFailed.add(1);
    return;
  }

  const completeRes = http.post(`${BASE_URL}/api/uploads/${mediaId}/complete`, '{}', {
    headers: { 'Content-Type': 'application/json', ...completeCookieHeader },
    tags: { name: 'upload_complete' },
  });

  const ok = check(completeRes, {
    'upload complete 200': (r) => r.status === 200,
    'upload pending': (r) => r.json('status') === 'pending',
  });
  if (!ok) {
    uploadFailed.add(1);
    return;
  }

  uploadsCompleted.add(1);
  uploadE2eMs.add(Date.now() - startedAt);
}

export function burstUpload() {
  runSingleUpload();
}

export function guestUpload() {
  if (MODE === 'full') {
    sleep(Math.random() * 90);
  } else {
    sleep(Math.random() * 5);
  }
  runSingleUpload();
}

let adminCookie = '';

export function adminModerate() {
  if (!adminCookie) {
    const loginRes = http.post(
      `${BASE_URL}/api/admin/login`,
      JSON.stringify({ passcode: ADMIN_PASSCODE }),
      {
        headers: { 'Content-Type': 'application/json' },
        tags: { name: 'admin_login' },
      },
    );
    check(loginRes, { 'admin login 200': (r) => r.status === 200 });
    adminCookie = (loginRes.cookies.wa && loginRes.cookies.wa[0] && loginRes.cookies.wa[0].value) || '';
    if (!adminCookie) {
      sleep(1);
      return;
    }
  }

  const authHeaders = { Cookie: `wa=${adminCookie}` };
  const listRes = http.get(`${BASE_URL}/api/admin/media?status=pending&limit=200`, {
    headers: authHeaders,
    tags: { name: 'admin_list_pending' },
  });
  if (listRes.status === 200) {
    const items = listRes.json('items') || [];
    if (items.length > 0) {
      const ids = items.map((i) => i.id);
      const t0 = Date.now();
      const bulkRes = http.post(
        `${BASE_URL}/api/admin/media/bulk`,
        JSON.stringify({ ids, action: 'approve' }),
        {
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          tags: { name: 'admin_bulk_approve' },
        },
      );
      if (bulkRes.status === 200) {
        adminApproved.add(bulkRes.json('changed') || 0);
        const probeId = ids[0];
        for (let attempt = 0; attempt < 10; attempt++) {
          const pl = http.get(`${BASE_URL}/api/display/playlist?screen=probe`, {
            tags: { name: 'display_playlist' },
          });
          if (pl.status === 200) {
            const found = (pl.json('items') || []).some((item) => item.id === probeId);
            if (found) {
              playlistUpdateMs.add(Date.now() - t0);
              break;
            }
          }
          sleep(0.2);
        }
      }
    }
  }

  sleep(MODE === 'full' ? 2 : 1);
}

export function displayScreen() {
  const screenName = String(((__VU - 1) % 3) + 1);
  const pl = http.get(`${BASE_URL}/api/display/playlist?screen=${screenName}`, {
    tags: { name: 'display_playlist' },
  });
  if (pl.status !== 200) {
    displayPollFailed.add(1);
  } else {
    const items = pl.json('items') || [];
    if (items.length > 0) {
      const nowRes = http.get(`${BASE_URL}/api/display/now?screen=${screenName}&current=${items[0].id}`, {
        tags: { name: 'display_now' },
      });
      if (nowRes.status !== 204) displayPollFailed.add(1);
    }
  }
  sleep(MODE === 'full' ? 5 : 1);
}
