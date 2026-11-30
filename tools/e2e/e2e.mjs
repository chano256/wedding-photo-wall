import puppeteer from 'puppeteer-core';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Reuse the server's dependencies (better-sqlite3, AWS SDK) instead of installing them again.
const require = createRequire(new URL('../../apps/server/', import.meta.url));
const Database = require('better-sqlite3');

const [, , base, storageBase, dbPath, code] = process.argv;
if (!base || !storageBase || !dbPath || !code) {
  console.error('Usage: node e2e.mjs <app-url> <storage-url> <path-to-sqlite-db> <table-code>');
  process.exit(2);
}
const A = (f) => fileURLToPath(new URL(`./assets/${f}`, import.meta.url));
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });
const S3 = { bucket: process.env.S3_BUCKET ?? 'wedding-media', key: process.env.S3_ACCESS_KEY ?? 't', secret: process.env.S3_SECRET_KEY ?? 't', region: process.env.S3_REGION ?? 'us-east-1' };
if (!fs.existsSync(A('big.jpg'))) {
  console.error('Test media is missing. Run: python3 make-assets.py');
  process.exit(2);
}
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
const db = new Database(dbPath);
const rows = () => db.prepare('SELECT id, kind, status, content_type, raw_key, size_bytes FROM media ORDER BY created_at, id').all();

function jpegInfo(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2, hasExif = false, size = null;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (marker === 0xe1 && buf.subarray(i + 4, i + 8).toString() === 'Exif') hasExif = true;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      size = { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) }; break;
    }
    i += 2 + len;
  }
  return { ...size, hasExif };
}
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const s3 = new S3Client({ region: S3.region, endpoint: storageBase, forcePathStyle: true, credentials: { accessKeyId: S3.key, secretAccessKey: S3.secret }, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
const getObject = async (key) => Buffer.from(await (await fetch(await getSignedUrl(s3, new GetObjectCommand({ Bucket: S3.bucket, Key: key }), { expiresIn: 60 }))).arrayBuffer());

async function launchOptions() {
  // Normal use: point CHROME_PATH at an installed Chrome/Chromium.
  if (process.env.CHROME_PATH) return { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'], headless: true };
  // Fallback for CI/sandboxes: a bundled Chromium (npm install --no-save @sparticuz/chromium).
  const { default: chromium } = await import('@sparticuz/chromium');
  return { executablePath: await chromium.executablePath(), args: [...chromium.args, '--no-sandbox'], headless: 'shell' };
}
const browser = await puppeteer.launch(await launchOptions());
const consoleErrors = [];
async function newPage() {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`console: ${m.text()}`); });
  return page;
}
const texts = (page) => page.$$eval('ul li', (els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
const waitTerminal = (page, n, timeout = 90000) =>
  page.waitForFunction((n) => { const l = [...document.querySelectorAll('ul li')]; return l.length === n && l.every((li) => /Uploaded|Could not upload/.test(li.innerText)); }, { timeout }, n);

try {
  /* A. unknown table ------------------------------------------------------ */
  let page = await newPage();
  await page.goto(`${base}/t/zzzzzzzz`, { waitUntil: 'networkidle0' });
  check('unknown table shows a friendly message', (await page.content()).includes('didn’t recognise this table'));
  await page.screenshot({ path: OUT + 'shot-unknown.png' });
  await page.close();

  /* B. empty state ----------------------------------------------------------*/
  page = await newPage();
  await page.goto(`${base}/t/${code}`, { waitUntil: 'networkidle0' });
  const body0 = await page.$eval('body', (b) => b.innerText);
  check('page shows table label and main button', body0.includes('Table 1') && body0.includes('Add photos or videos'), JSON.stringify(body0.slice(0, 60)));
  await page.screenshot({ path: OUT + 'shot-empty.png' });

  /* C. a mixed batch of good and bad files ----------------------------------*/
  const files = ['big.jpg', 'portrait_exif.jpg', 'transparent.png', 'short.mp4', 'long.mp4', 'notes.txt', 'fake.mp4'];
  const input = await page.$('input[type=file]');
  await input.uploadFile(...files.map(A));
  await waitTerminal(page, files.length);
  const t = await texts(page);
  console.log('\n  UI list:'); t.forEach((x, i) => console.log(`   ${files[i].padEnd(18)} ${x}`));
  console.log();
  await page.screenshot({ path: OUT + 'shot-batch.png', fullPage: true });

  const byName = Object.fromEntries(files.map((f, i) => [f, t[i]]));
  for (const f of ['big.jpg', 'portrait_exif.jpg', 'transparent.png', 'short.mp4']) check(`${f}: UI says Uploaded`, /Uploaded/.test(byName[f]), byName[f]);
  check('long.mp4: refused in the browser with the length', /15 seconds long/.test(byName['long.mp4']) && /10 seconds or less/.test(byName['long.mp4']), byName['long.mp4']);
  check('notes.txt: refused as unsupported', /not supported/.test(byName['notes.txt']), byName['notes.txt']);
  check('fake.mp4: refused by the server, no "Try again"', /not supported/.test(byName['fake.mp4']) && !/Try again/.test(byName['fake.mp4']), byName['fake.mp4']);

  const r = rows();
  console.log('\n  DB rows:', r.map((x) => `${x.kind}/${x.status}`).join(', '));
  check('exactly 5 uploads reached the server (long video and txt never did)', r.length === 5, `rows=${r.length}`);
  const photos = r.filter((x) => x.kind === 'photo');
  check('3 photos are pending, all stored as image/jpeg', photos.length === 3 && photos.every((p) => p.status === 'pending' && p.content_type === 'image/jpeg'));
  const vids = r.filter((x) => x.kind === 'video');
  check('good video is processing with a queued job; fake video is rejected', vids.some((v) => v.status === 'processing') && vids.some((v) => v.status === 'rejected') && db.prepare("SELECT COUNT(*) n FROM jobs WHERE state='queued'").get().n === 1);

  // inspect what actually landed in storage
  const infos = [];
  for (const p of photos) infos.push(jpegInfo(await getObject(p.raw_key)));
  console.log('  stored photo info:', JSON.stringify(infos));
  check('every stored photo is a real JPEG', infos.every((i) => i && i.w && i.h));
  check('big 4000x3000 photo was shrunk to 1600x1200', infos.some((i) => i && i.w === 1600 && i.h === 1200));
  check('EXIF-rotated photo came out portrait (orientation applied)', infos.some((i) => i && i.h === 1600 && i.w < 1600));
  check('camera metadata (EXIF) was stripped from all photos', infos.every((i) => i && !i.hasExif));
  check('uploads are far smaller than the originals', photos.every((p) => p.size_bytes < 600_000), photos.map((p) => p.size_bytes).join(','));
  const vid = vids.find((v) => v.status === 'processing');
  const vbytes = await getObject(vid.raw_key);
  check('video stored byte-for-byte (not re-encoded)', vbytes.length === fs.statSync(A('short.mp4')).size && vbytes.subarray(4, 8).toString() === 'ftyp');

  /* D. network failure mid-upload then recovery ---------------------------- */
  await page.close();
  page = await newPage();
  await page.goto(`${base}/t/${code}`, { waitUntil: 'networkidle0' });
  let aborted = 0;
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (req.method() === 'PUT' && req.url().startsWith(storageBase) && aborted < 2) { aborted++; req.abort('connectionreset'); } else req.continue();
  });
  const before = rows().length;
  await (await page.$('input[type=file]')).uploadFile(A('big.jpg'));
  await waitTerminal(page, 1, 60000);
  const t2 = await texts(page);
  check('after 2 dropped connections the upload still succeeds', /Uploaded/.test(t2[0]), `${t2[0]} (aborted ${aborted})`);
  check('retries reuse the same upload (one new row, not three)', rows().length === before + 1, `new rows=${rows().length - before}`);

  /* E. paused uploads ------------------------------------------------------- */
  db.prepare("UPDATE settings SET value='true' WHERE key='uploads_paused'").run();
  await page.goto(`${base}/t/${code}`, { waitUntil: 'networkidle0' });
  const disabled = await page.$eval('button', (b) => b.disabled);
  check('paused: banner shown and button disabled', disabled && (await page.$eval('body', (b) => b.innerText)).includes('paused'));
  await page.screenshot({ path: OUT + 'shot-paused.png' });
  db.prepare("UPDATE settings SET value='false' WHERE key='uploads_paused'").run();
  try {
    await page.waitForFunction(() => !document.querySelector('button').disabled, { timeout: 15000 });
    check('unpausing re-enables the button by itself (polling)', true);
  } catch { check('unpausing re-enables the button by itself (polling)', false); }

  /* F. a brand-new guest (no cookies yet) sends several small photos at once --------- */
  const guest = await browser.createBrowserContext();
  const gpage = await guest.newPage();
  await gpage.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await gpage.goto(`${base}/t/${code}`, { waitUntil: 'networkidle0' });
  const beforeF = rows().length;
  await (await gpage.$('input[type=file]')).uploadFile(...[0, 1, 2, 3].map((i) => A(`tiny${i}.jpg`)));
  await waitTerminal(gpage, 4, 60000);
  const tF = await texts(gpage);
  const newRows = rows().slice(beforeF);
  check('first-time guest, 4 photos at once: every one shows Uploaded', tF.every((x) => /Uploaded/.test(x)), tF.map((x) => x.split(' ')[0]).join(','));
  check('first-time guest: exactly 4 new rows, all pending, none stuck or duplicated', newRows.length === 4 && newRows.every((r) => r.status === 'pending'), newRows.map((r) => r.status).join(','));
  check('first-time guest: all uploads belong to ONE device', new Set(db.prepare('SELECT device_id FROM media ORDER BY created_at DESC LIMIT 4').all().map((r) => r.device_id)).size === 1);
  await guest.close();

  // Chromium logs expected HTTP errors (the 404/422 cases above) as console errors; only real JavaScript errors count.
  const jsErrors = consoleErrors.filter((e) => !e.includes('Failed to load resource'));
  check('no JavaScript errors in the browser console', jsErrors.length === 0, jsErrors.slice(0, 3).join(' | '));
} catch (error) {
  check('test run completed without crashing', false, String(error.stack || error).slice(0, 400));
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
