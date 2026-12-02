import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createMockS3 } from './mock-s3.mjs';

const require = createRequire(new URL('../../apps/server/', import.meta.url));
const Database = require('better-sqlite3');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER_DIST = path.join(ROOT, 'apps/server/dist/index.js');
const BACKUP_DIST = path.join(ROOT, 'apps/server/dist/db-backup.js');
const ADMIN_PASSCODE = 'chaos-runner-passcode-12';
const BUCKET = 'wedding-media';

const VALID_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/2Q==',
  'base64',
);

try {
  await fs.access(SERVER_DIST);
  await fs.access(BACKUP_DIST);
} catch {
  console.error('Built server missing. Run `pnpm build` first.');
  process.exit(2);
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => {
        if (!addr || typeof addr === 'string') reject(new Error('Could not allocate free port'));
        else resolve(addr.port);
      });
    });
  });
}

function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server did not become healthy at ${baseUrl}`);
}

const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wedding-chaos-'));
const dbPath = path.join(tempDir, 'chaos.db');
const backupDir = path.join(tempDir, 'backups');
const mockS3 = createMockS3();
let activeServer = null;

async function startServer(envOverrides = {}) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    LOG_LEVEL: 'error',
    DATABASE_PATH: dbPath,
    BACKUP_DIR: backupDir,
    BACKUP_INTERVAL_MINUTES: '0',
    STALE_UPLOAD_MINUTES: '1',
    S3_ENDPOINT: s3Endpoint,
    S3_PUBLIC_ENDPOINT: s3Endpoint,
    S3_REGION: 'us-east-1',
    S3_BUCKET: BUCKET,
    S3_ACCESS_KEY: 'chaos-access',
    S3_SECRET_KEY: 'chaos-secret',
    S3_FORCE_PATH_STYLE: 'true',
    S3_AUTO_CREATE_BUCKET: 'true',
    ADMIN_PASSCODE,
    ...envOverrides,
  };
  let logs = '';
  const child = spawn('node', [SERVER_DIST], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => (logs += d.toString()));
  child.stderr.on('data', (d) => (logs += d.toString()));
  activeServer = { child, baseUrl, env, logs: () => logs };
  await waitForHealth(baseUrl);
  return activeServer;
}

async function stopServer(signal = 'SIGTERM') {
  if (!activeServer) return;
  const { child } = activeServer;
  activeServer = null;
  if (child.exitCode !== null) return;
  child.kill(signal);
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

let s3Endpoint;
try {
  s3Endpoint = await mockS3.start();

  /* 1. SIGKILL mid-upload + restart recovery ---------------------------------------------------- */
  let srv = await startServer();

  const seedLoginRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode: ADMIN_PASSCODE }),
  });
  if (!seedLoginRes.ok) throw new Error(`admin login failed: ${seedLoginRes.status}`);
  const seedAdminCookie = seedLoginRes.headers.get('set-cookie')?.split(';')[0] ?? '';

  const tablesRes = await fetch(`${srv.baseUrl}/api/admin/tables`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: seedAdminCookie },
    body: JSON.stringify({ count: 2 }),
  });
  if (!tablesRes.ok) throw new Error(`create tables failed: ${tablesRes.status}`);
  const { tables } = await tablesRes.json();
  const tableCode = tables[0].code;
  const init1 = await fetch(`${srv.baseUrl}/api/uploads/init`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      tableCode,
      kind: 'photo',
      contentType: 'image/jpeg',
      sizeBytes: VALID_JPEG.length,
    }),
  });
  const cookie1 = init1.headers.get('set-cookie').split(';')[0];
  const { mediaId: id1, upload: up1 } = await init1.json();
  const put1 = await fetch(up1.url, { method: 'PUT', headers: up1.headers, body: VALID_JPEG });
  check('chaos 1a: initial init + presigned PUT succeeded', init1.status === 201 && put1.ok);

  await stopServer('SIGKILL');
  srv = await startServer();

  const complete1 = await fetch(`${srv.baseUrl}/api/uploads/${id1}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: '{}',
  });
  const c1Body = await complete1.json();
  check(
    'chaos 1b: SIGKILL mid-upload recovers cleanly on retry after restart',
    complete1.status === 200 && c1Body.status === 'pending',
    `status=${complete1.status}`,
  );

  /* 2. Abandoned upload cleanup ----------------------------------------------------------------- */
  const init2 = await fetch(`${srv.baseUrl}/api/uploads/init`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      tableCode,
      kind: 'photo',
      contentType: 'image/jpeg',
      sizeBytes: VALID_JPEG.length,
    }),
  });
  const { mediaId: id2, upload: up2 } = await init2.json();
  await fetch(up2.url, { method: 'PUT', headers: up2.headers, body: VALID_JPEG });

  await stopServer('SIGTERM');
  const dbEdit = new Database(dbPath);
  const abandonedRawKey = dbEdit.prepare('SELECT raw_key FROM media WHERE id = ?').get(id2).raw_key;
  dbEdit.prepare('UPDATE media SET created_at = ? WHERE id = ?').run(Date.now() - 5 * 60_000, id2);
  dbEdit.close();

  srv = await startServer({ STALE_UPLOAD_MINUTES: '1' });
  const cleanupDeadline = Date.now() + 5000;
  let id2Status = 'uploading';
  while (Date.now() < cleanupDeadline) {
    const dbPoll = new Database(dbPath, { readonly: true });
    id2Status = dbPoll.prepare('SELECT status FROM media WHERE id = ?').get(id2).status;
    dbPoll.close();
    if (id2Status === 'rejected' && !mockS3.has(BUCKET, abandonedRawKey)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const dbCheck1 = new Database(dbPath, { readonly: true });
  const id1Status = dbCheck1.prepare('SELECT status FROM media WHERE id = ?').get(id1).status;
  dbCheck1.close();
  check(
    'chaos 2: stale uploading row expired & orphaned S3 object deleted on restart',
    id2Status === 'rejected' && !mockS3.has(BUCKET, abandonedRawKey) && id1Status === 'pending',
    `id2=${id2Status} id1=${id1Status}`,
  );

  /* 3. Worker restart mid-transcode ------------------------------------------------------------- */
  await stopServer('SIGTERM');
  const dbJob = new Database(dbPath);
  const vidId = '01CHA0SVIDEO00000000000001';
  dbJob
    .prepare(
      `INSERT INTO media (id, seating_table_id, device_id, kind, status, is_featured, content_type, raw_key, size_bytes, created_at)
       VALUES (?, 1, 'dev-chaos', 'video', 'processing', 0, 'video/mp4', ?, 64, ?)`,
    )
    .run(vidId, `raw/${vidId}.mp4`, Date.now());
  dbJob
    .prepare("INSERT INTO jobs (media_id, type, state, attempts, created_at, updated_at) VALUES (?, 'process_video', 'running', 1, ?, ?)")
    .run(vidId, Date.now(), Date.now());
  dbJob.close();

  srv = await startServer();
  const reclaimDeadline = Date.now() + 5000;
  let jobRow;
  while (Date.now() < reclaimDeadline) {
    const dbPoll = new Database(dbPath, { readonly: true });
    jobRow = dbPoll.prepare('SELECT state, attempts FROM jobs WHERE media_id = ?').get(vidId);
    dbPoll.close();
    if (jobRow && jobRow.state !== 'running') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  check(
    'chaos 3: worker reclaims stale running transcode job on restart',
    Boolean(jobRow && jobRow.state !== 'running'),
    JSON.stringify(jobRow),
  );

  /* 4. Filled storage quota (507) resilience ---------------------------------------------------- */
  const init4 = await fetch(`${srv.baseUrl}/api/uploads/init`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      tableCode,
      kind: 'photo',
      contentType: 'image/jpeg',
      sizeBytes: VALID_JPEG.length,
    }),
  });
  const cookie4 = init4.headers.get('set-cookie').split(';')[0];
  const { mediaId: id4, upload: up4 } = await init4.json();
  await fetch(up4.url, { method: 'PUT', headers: up4.headers, body: VALID_JPEG });

  mockS3.setFailMode('quota_full');
  const blockedComplete = await fetch(`${srv.baseUrl}/api/uploads/${id4}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie4 },
    body: '{}',
  });
  const backupRes = await runCli([BACKUP_DIST, '--dir', backupDir, '--upload'], srv.env);
  const backupFiles = (await fs.readdir(backupDir)).filter((f) => f.endsWith('.db'));

  mockS3.setFailMode('none');
  const recoveredComplete = await fetch(`${srv.baseUrl}/api/uploads/${id4}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie4 },
    body: '{}',
  });
  check(
    'chaos 4: 507 quota full returns retryable 503, preserves local SQLite backup, and recovers',
    blockedComplete.status === 503 &&
      backupRes.code === 1 &&
      backupFiles.length >= 1 &&
      recoveredComplete.status === 200,
    `blocked=${blockedComplete.status} backupFiles=${backupFiles.length} recovered=${recoveredComplete.status}`,
  );

  /* 5. Corrupt upload rejection ----------------------------------------------------------------- */
  const init5 = await fetch(`${srv.baseUrl}/api/uploads/init`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      tableCode,
      kind: 'video',
      contentType: 'video/mp4',
      sizeBytes: 64,
    }),
  });
  const cookie5 = init5.headers.get('set-cookie').split(';')[0];
  const { mediaId: id5, upload: up5 } = await init5.json();
  await fetch(up5.url, { method: 'PUT', headers: up5.headers, body: '<html>not a video</html>' });
  const badComplete = await fetch(`${srv.baseUrl}/api/uploads/${id5}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie5 },
    body: '{}',
  });
  const badBody = await badComplete.json();
  check(
    'chaos 5: disguised HTML video is rejected 422 and removed from S3',
    badComplete.status === 422 && badBody.reason === 'wrong_type' && !mockS3.has(BUCKET, `raw/${id5}.mp4`),
    `status=${badComplete.status} reason=${badBody.reason}`,
  );

  /* 6. Display outage & catch-up ---------------------------------------------------------------- */
  const loginRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode: ADMIN_PASSCODE }),
  });
  const adminCookie = loginRes.headers.get('set-cookie').split(';')[0];
  await fetch(`${srv.baseUrl}/api/admin/media/${id1}/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: '{}',
  });
  const plBefore = await (await fetch(`${srv.baseUrl}/api/display/playlist?screen=1`)).json();

  await stopServer('SIGKILL');
  srv = await startServer();

  const login2 = await fetch(`${srv.baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode: ADMIN_PASSCODE }),
  });
  const adminCookie2 = login2.headers.get('set-cookie').split(';')[0];
  await fetch(`${srv.baseUrl}/api/admin/media/${id4}/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie2 },
    body: '{}',
  });
  await fetch(`${srv.baseUrl}/api/admin/media/${id1}/hide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie2 },
    body: '{}',
  });
  const plAfter = await (await fetch(`${srv.baseUrl}/api/display/playlist?screen=1`)).json();
  check(
    'chaos 6: display playlist catches up after server outage with approved & hidden changes',
    plBefore.items.some((i) => i.id === id1) &&
      plAfter.items.some((i) => i.id === id4) &&
      !plAfter.items.some((i) => i.id === id1),
  );
} catch (error) {
  check('chaos runner completed without unexpected exception', false, String(error?.stack || error));
} finally {
  await stopServer('SIGTERM');
  await mockS3.stop();
  await fs.rm(tempDir, { recursive: true, force: true });
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} chaos checks passed`);
process.exit(passed === results.length ? 0 : 1);
