// End-to-end check of the object storage the app will use (local S3 server or Cloudflare R2).
// Exercises exactly what browsers and the worker will do: presigned PUT/GET, HEAD, delete, CORS.
//   pnpm storage:smoke
import { loadConfig } from '../config';
import { createStorage } from '../storage';
import { errorMessage } from '../util';

type Status = 'PASS' | 'WARN' | 'FAIL';
interface Row {
  name: string;
  status: Status;
  detail: string;
}

const config = loadConfig();
const storage = createStorage(config);
const rows: Row[] = [];

async function step(name: string, fn: () => Promise<{ status?: Status; detail?: string } | void>) {
  try {
    const out = (await fn()) ?? {};
    rows.push({ name, status: out.status ?? 'PASS', detail: out.detail ?? '' });
  } catch (error) {
    rows.push({ name, status: 'FAIL', detail: errorMessage(error) });
  }
}

const key = `smoke/${Date.now()}.txt`;
const body = `wedding smoke test ${new Date().toISOString()}`;
const contentType = 'text/plain';
let putUrl = '';

console.log(`server endpoint : ${config.S3_ENDPOINT ?? '(aws default)'}`);
console.log(`public endpoint : ${config.S3_PUBLIC_ENDPOINT ?? config.S3_ENDPOINT ?? '(aws default)'}`);
console.log(`bucket          : ${config.S3_BUCKET}\n`);

await step('bucket reachable / created', async () => {
  const r = await storage.ensureBucket();
  return { detail: `created=${r.created} cors=${r.corsApplied ? 'applied' : `not applied (${r.corsError})`}` };
});

await step('presigned PUT upload', async () => {
  putUrl = await storage.presignPut(key, contentType, 120);
  const res = await fetch(putUrl, { method: 'PUT', headers: { 'Content-Type': contentType }, body });
  if (!res.ok) throw new Error(`PUT returned ${res.status} ${await res.text()}`);
});

await step('HEAD reports the right size', async () => {
  const info = await storage.head(key);
  if (!info) throw new Error('object not found after upload');
  const expected = Buffer.byteLength(body);
  if (info.size !== expected) throw new Error(`size ${info.size} != ${expected}`);
  return { detail: `${info.size} bytes` };
});

await step('presigned GET returns the bytes', async () => {
  const res = await fetch(await storage.presignGet(key, 120));
  if (!res.ok) throw new Error(`GET returned ${res.status}`);
  if ((await res.text()) !== body) throw new Error('body mismatch');
});

await step('CORS preflight allows browser PUT', async () => {
  const res = await fetch(putUrl, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://phone.example.test',
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  const origin = res.headers.get('access-control-allow-origin');
  const methods = res.headers.get('access-control-allow-methods') ?? '';
  if (!origin || !/PUT/i.test(methods)) {
    return {
      status: 'WARN',
      detail: `status ${res.status}; allow-origin=${origin ?? 'missing'} allow-methods=${methods || 'missing'}. Browser uploads will fail until CORS is configured.`,
    };
  }
  return { detail: `allow-origin=${origin}` };
});

await step('PUT with a different Content-Type is refused', async () => {
  const res = await fetch(putUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body });
  if (res.ok) {
    return { status: 'WARN', detail: 'accepted; this server does not enforce the signed Content-Type' };
  }
  return { detail: `refused with ${res.status}` };
});

await step('delete', async () => {
  await storage.remove(key);
  if (await storage.head(key)) throw new Error('object still present after delete');
});

const width = Math.max(...rows.map((r) => r.name.length));
for (const r of rows) {
  console.log(`${r.status.padEnd(4)}  ${r.name.padEnd(width)}  ${r.detail}`);
}
const failed = rows.some((r) => r.status === 'FAIL');
console.log(failed ? '\nSmoke test FAILED' : '\nSmoke test passed');
process.exit(failed ? 1 : 0);
