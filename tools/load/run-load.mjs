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
const K6_SCRIPT = path.join(ROOT, 'tools/load/wedding-load.js');
const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || 'load-test-passcode-12';
const FULL_MODE = process.argv.includes('--full');
const MODE = FULL_MODE ? 'full' : 'quick';

function runCommand(cmd, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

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

async function readRssMb(pid) {
  try {
    const status = await fs.readFile(`/proc/${pid}/status`, 'utf8');
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status);
    return match ? Number(match[1]) / 1024 : null;
  } catch {
    return null;
  }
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
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server did not become healthy within ${timeoutMs}ms`);
}

// External target mode: BASE_URL + TABLE_CODE + ADMIN_PASSCODE provided directly.
if (process.env.BASE_URL) {
  if (!process.env.TABLE_CODE) {
    console.error('TABLE_CODE is required when BASE_URL is set');
    process.exit(2);
  }
  const res = await runCommand('k6', ['run', K6_SCRIPT], {
    ...process.env,
    MODE,
    ADMIN_PASSCODE,
  });
  process.exit(res.code ?? 1);
}

try {
  await fs.access(SERVER_DIST);
} catch {
  console.error('Built server missing. Run `pnpm build` first.');
  process.exit(2);
}

const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wedding-load-'));
const dbPath = path.join(tempDir, 'load.db');
const backupDir = path.join(tempDir, 'backups');
const mockS3 = createMockS3();
let serverChild = null;
let serverLogs = '';

try {
  const s3Endpoint = await mockS3.start();
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const serverEnv = {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    LOG_LEVEL: 'warn',
    DATABASE_PATH: dbPath,
    BACKUP_DIR: backupDir,
    BACKUP_INTERVAL_MINUTES: '0',
    S3_ENDPOINT: s3Endpoint,
    S3_PUBLIC_ENDPOINT: s3Endpoint,
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'wedding-media',
    S3_ACCESS_KEY: 'load-access',
    S3_SECRET_KEY: 'load-secret',
    S3_FORCE_PATH_STYLE: 'true',
    S3_AUTO_CREATE_BUCKET: 'true',
    ADMIN_PASSCODE,
  };

  serverChild = spawn('node', [SERVER_DIST], { env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  serverChild.stdout?.on('data', (d) => (serverLogs += d.toString()));
  serverChild.stderr?.on('data', (d) => (serverLogs += d.toString()));

  await waitForHealth(baseUrl);

  const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode: ADMIN_PASSCODE }),
  });
  if (!loginRes.ok) throw new Error(`admin login failed: ${loginRes.status}`);
  const adminCookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';

  const tablesRes = await fetch(`${baseUrl}/api/admin/tables`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ count: 10 }),
  });
  if (!tablesRes.ok) throw new Error(`create tables failed: ${tablesRes.status}`);
  const { tables } = await tablesRes.json();
  const tableCode = tables[0].code;

  const rssBaselineMb = await readRssMb(serverChild.pid);
  const rssSamples = rssBaselineMb ? [rssBaselineMb] : [];
  const rssTimer = setInterval(async () => {
    if (!serverChild?.pid) return;
    const rss = await readRssMb(serverChild.pid);
    if (rss !== null) rssSamples.push(rss);
  }, 1000);

  let k6Result;
  try {
    k6Result = await runCommand('k6', ['run', K6_SCRIPT], {
      ...process.env,
      BASE_URL: baseUrl,
      TABLE_CODE: tableCode,
      ADMIN_PASSCODE,
      MODE,
    });
  } finally {
    clearInterval(rssTimer);
  }

  const rssFinalMb = await readRssMb(serverChild.pid);
  if (rssFinalMb !== null) rssSamples.push(rssFinalMb);
  const rssPeakMb = rssSamples.length > 0 ? Math.max(...rssSamples) : 0;
  const rssGrowthMb = rssBaselineMb !== null ? rssPeakMb - rssBaselineMb : 0;

  const dbCheck = new Database(dbPath, { readonly: true });
  const counts = dbCheck.prepare('SELECT status, COUNT(*) AS n FROM media GROUP BY status').all();
  dbCheck.close();

  console.log('\n=== Load Test Summary ===');
  console.log(`Mode: ${MODE}`);
  console.log(`Media counts: ${JSON.stringify(counts)}`);
  console.log(`Stored S3 objects: ${mockS3.objectCount()}`);
  if (rssBaselineMb !== null && rssFinalMb !== null) {
    console.log(
      `Server RSS: baseline=${rssBaselineMb.toFixed(1)} MB, peak=${rssPeakMb.toFixed(1)} MB, final=${rssFinalMb.toFixed(1)} MB, growth=${rssGrowthMb.toFixed(1)} MB`,
    );
  }

  const memoryOk = rssPeakMb < 256 && rssGrowthMb < 128;
  if (!memoryOk) {
    console.error(`FAIL: server memory exceeded budget (peak=${rssPeakMb.toFixed(1)} MB, growth=${rssGrowthMb.toFixed(1)} MB)`);
  }
  if (k6Result.code !== 0 || !memoryOk) {
    if (serverLogs.trim()) console.error('\nServer logs:\n' + serverLogs);
    process.exitCode = 1;
  } else {
    console.log('PASS: k6 thresholds and server memory ceiling met');
  }
} finally {
  if (serverChild && serverChild.exitCode === null) {
    serverChild.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        serverChild?.kill('SIGKILL');
        resolve();
      }, 3000);
      serverChild.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
  await mockS3.stop();
  await fs.rm(tempDir, { recursive: true, force: true });
}
