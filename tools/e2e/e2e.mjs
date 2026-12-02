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
const rows = () => db.prepare('SELECT id, kind, status, content_type, raw_key, web_key, thumb_key, width, height, duration_ms, size_bytes FROM media ORDER BY created_at, id').all();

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
  check('page shows table label and main button', body0.includes('Table 1') && body0.includes('Add a photo or video'), JSON.stringify(body0.slice(0, 60)));
  await page.screenshot({ path: OUT + 'shot-empty.png' });

  /* C. a mixed batch of good and bad files (1 at a time) --------------------*/
  const files = ['big.jpg', 'portrait_exif.jpg', 'transparent.png', 'short.mp4', 'long.mp4', 'notes.txt', 'fake.mp4'];
  for (let i = 0; i < files.length; i++) {
    const input = await page.$('input[type=file]');
    await input.uploadFile(A(files[i]));
    await waitTerminal(page, i + 1);
  }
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
  const goodVidInitial = vids.find((v) => v.status !== 'rejected');
  check('good video was accepted for processing; fake video is rejected', vids.length === 2 && Boolean(goodVidInitial) && vids.some((v) => v.status === 'rejected'));

  // wait for the background worker to finish transcoding short.mp4
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const active = db.prepare("SELECT COUNT(*) n FROM jobs WHERE state IN ('queued', 'running')").get().n;
    if (active === 0) break;
    await new Promise((res) => setTimeout(res, 250));
  }
  const vid = db.prepare('SELECT id, status, raw_key, web_key, thumb_key, width, height, duration_ms FROM media WHERE id = ?').get(goodVidInitial.id);
  const vidJob = db.prepare('SELECT state FROM jobs WHERE media_id = ?').get(goodVidInitial.id);
  check(
    'video worker transcoded short.mp4 to pending with web_key, thumb_key, dimensions and duration',
    vid.status === 'pending' && vidJob?.state === 'done' && Boolean(vid.web_key) && Boolean(vid.thumb_key) && vid.width > 0 && vid.height > 0 && vid.duration_ms > 0,
    `${vid.status} job=${vidJob?.state} ${vid.width}x${vid.height} ${vid.duration_ms}ms`,
  );

  // inspect what actually landed in storage
  const infos = [];
  for (const p of photos) infos.push(jpegInfo(await getObject(p.raw_key)));
  console.log('  stored photo info:', JSON.stringify(infos));
  check('every stored photo is a real JPEG', infos.every((i) => i && i.w && i.h));
  check('big 4000x3000 photo was shrunk to 1600x1200', infos.some((i) => i && i.w === 1600 && i.h === 1200));
  check('EXIF-rotated photo came out portrait (orientation applied)', infos.some((i) => i && i.h === 1600 && i.w < 1600));
  check('camera metadata (EXIF) was stripped from all photos', infos.every((i) => i && !i.hasExif));
  check('uploads are far smaller than the originals', photos.every((p) => p.size_bytes < 600_000), photos.map((p) => p.size_bytes).join(','));
  const vbytes = await getObject(vid.raw_key);
  const webBytes = vid.web_key ? await getObject(vid.web_key) : null;
  const thumbInfo = vid.thumb_key ? jpegInfo(await getObject(vid.thumb_key)) : null;
  check('video stored byte-for-byte, with transcoded MP4 and JPEG poster in storage', vbytes.length === fs.statSync(A('short.mp4')).size && vbytes.subarray(4, 8).toString() === 'ftyp' && Boolean(webBytes && webBytes.subarray(4, 8).toString() === 'ftyp') && Boolean(thumbInfo && thumbInfo.w > 0 && thumbInfo.h > 0));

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

  /* F. a brand-new guest (no cookies yet) sends several small photos 1 at a time --------- */
  const guest = await browser.createBrowserContext();
  const gpage = await guest.newPage();
  await gpage.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await gpage.goto(`${base}/t/${code}`, { waitUntil: 'networkidle0' });
  const beforeF = rows().length;
  for (let i = 0; i < 4; i++) {
    await (await gpage.$('input[type=file]')).uploadFile(A(`tiny${i}.jpg`));
    await waitTerminal(gpage, i + 1, 60000);
  }
  const tF = await texts(gpage);
  const newRows = rows().slice(beforeF);
  check('first-time guest, 4 photos at once: every one shows Uploaded', tF.every((x) => /Uploaded/.test(x)), tF.map((x) => x.split(' ')[0]).join(','));
  check('first-time guest: exactly 4 new rows, all pending, none stuck or duplicated', newRows.length === 4 && newRows.every((r) => r.status === 'pending'), newRows.map((r) => r.status).join(','));
  check('first-time guest: all uploads belong to ONE device', new Set(db.prepare('SELECT device_id FROM media ORDER BY created_at DESC LIMIT 4').all().map((r) => r.device_id)).size === 1);
  await guest.close();

  /* G. uploads follow the address the browser used --------------------------------------- */
  // The server is configured with a WRONG fixed storage address (S3_PUBLIC_ENDPOINT) plus S3_PUBLIC_PORT, so
  // uploads only work if the links are built from the host the browser actually used, as when the laptop
  // moves between home and office networks.
  const altBase = base.replace('localhost', '127.0.0.1');
  const hostCtx = await browser.createBrowserContext();
  const hostPage = await hostCtx.newPage();
  await hostPage.goto(`${altBase}/t/${code}`, { waitUntil: 'networkidle0' });
  const beforeHost = rows().length;
  await (await hostPage.$('input[type=file]')).uploadFile(A('tiny1.jpg'));
  await waitTerminal(hostPage, 1, 30000);
  const hostRow = rows().slice(beforeHost);
  check('storage links follow the address the browser used (opened via 127.0.0.1)', hostRow.length === 1 && hostRow[0].status === 'pending', hostRow.map((r) => r.status).join(','));
  await hostCtx.close();

  /* H. the admin screen -------------------------------------------------------------- */
  const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE;
  if (!ADMIN_PASSCODE) {
    console.log('  (admin checks skipped: set ADMIN_PASSCODE)');
  } else {
    const count = (status) => db.prepare('SELECT COUNT(*) n FROM media WHERE status = ?').get(status).n;
    const setting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key).value;
    const bodyText = (p) => p.$eval('body', (b) => b.innerText);
    const waitText = (p, text, timeout = 15000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text);
    const clickButton = async (p, text, scope = 'body') => {
      const handle = await p.evaluateHandle((sc, t) => [...document.querySelector(sc).querySelectorAll('button')].find((b) => b.innerText.trim().startsWith(t)), scope, text);
      const el = handle.asElement();
      if (!el) throw new Error(`no button "${text}"`);
      await el.click();
    };
    const objectExists = async (key) => (await fetch(await getSignedUrl(s3, new GetObjectCommand({ Bucket: S3.bucket, Key: key }), { expiresIn: 60 }))).ok;
    const idsWith = (status) => new Set(db.prepare('SELECT id FROM media WHERE status = ?').all(status).map((r) => r.id));
    const login = async (p, pass) => {
      await p.goto(`${base}/admin`, { waitUntil: 'networkidle0' });
      await p.type('input[type=password]', pass);
      await p.keyboard.press('Enter');
    };

    const admin = await newPage();
    admin.on('dialog', (d) => d.accept());

    await login(admin, 'wrong-passcode-xx');
    await waitText(admin, 'not right');
    check('admin: a wrong passcode is refused with a clear message', !(await bodyText(admin)).includes('Moderation'));
    // an old bookmark with a secret segment still lands on the login page
    await admin.goto(`${base}/admin/some-old-secret-link`, { waitUntil: 'networkidle0' });
    check('admin: old /admin/<secret> bookmarks redirect to /admin', new URL(admin.url()).pathname === '/admin');

    await login(admin, ADMIN_PASSCODE);
    await waitText(admin, 'Moderation');
    const pending0 = count('pending');
    await waitText(admin, `Pending (${pending0})`);
    check('admin: pending count on the tab matches the database', true, `pending=${pending0}`);
    check('admin: one card per pending upload', (await admin.$$('ul > li')).length === pending0);
    await admin.waitForFunction(() => [...document.querySelectorAll('ul img')].length > 0 && [...document.querySelectorAll('ul img')].every((i) => i.complete && i.naturalWidth > 0), { timeout: 15000 });
    check('admin: every thumbnail loads (links built from the browser address, not the wrong fixed one)', true);
    check('admin: there is no auto-approve switch', !(await bodyText(admin)).includes('Auto-approve'));
    await admin.screenshot({ path: OUT + 'shot-admin.png' });

    // approve one
    await clickButton(admin, 'Approve', 'ul li:first-child');
    await waitText(admin, `Pending (${pending0 - 1})`);
    check('admin: Approve moves an upload out of Pending', count('approved') >= 1 && count('pending') === pending0 - 1);

    // hide one pending upload: the file is KEPT (nothing is ever deleted from the admin)
    const hiddenPending = idsWith('hidden');
    await clickButton(admin, 'Hide', 'ul li:first-child');
    await waitText(admin, `Pending (${pending0 - 2})`);
    const newlyHidden = [...idsWith('hidden')].filter((id) => !hiddenPending.has(id));
    const hiddenKey = newlyHidden.length === 1 ? db.prepare('SELECT raw_key FROM media WHERE id = ?').get(newlyHidden[0]).raw_key : null;
    check('admin: Hide on a pending upload marks it hidden', newlyHidden.length === 1);
    check('admin: Hide keeps the file in storage', hiddenKey !== null && (await objectExists(hiddenKey)));
    check('admin: there is no Reject or Delete button', !/Reject|Delete/.test(await bodyText(admin)));

    // approve everything left
    await clickButton(admin, 'Approve all');
    await clickButton(admin, 'Yes, approve all', 'dialog[open]');
    await waitText(admin, 'Pending (0)');
    check('admin: Approve all clears the queue', count('pending') === 0);
    check(
      'admin: unprocessed videos are never approved',
      db.prepare("SELECT COUNT(*) n FROM media m LEFT JOIN jobs j ON j.media_id = m.id WHERE m.kind='video' AND m.status='approved' AND (m.web_key IS NULL OR j.state != 'done')").get().n === 0,
    );

    // the approved tab lists them, with working thumbnails
    await clickButton(admin, 'Approved');
    await waitText(admin, `Approved (${count('approved')})`);
    await admin.waitForFunction((n) => document.querySelectorAll('ul > li').length === n, { timeout: 15000 }, count('approved'));
    await admin.waitForFunction(() => [...document.querySelectorAll('ul img')].every((i) => i.complete && i.naturalWidth > 0), { timeout: 15000 });
    check('admin: the Approved tab lists every approved upload', true);
    await admin.screenshot({ path: OUT + 'shot-admin-approved.png' });

    // hide an approved photo, then bring it back from the Hidden tab
    const hiddenBefore = idsWith('hidden');
    await clickButton(admin, 'Hide', 'ul li:first-child');
    await waitText(admin, 'Hidden (2)');
    const hid = [...idsWith('hidden')].filter((id) => !hiddenBefore.has(id));
    const hidKey = db.prepare('SELECT raw_key FROM media WHERE id = ?').get(hid[0]).raw_key;
    check('admin: Hide takes a photo off the screen but keeps the file', hid.length === 1 && (await objectExists(hidKey)));
    await clickButton(admin, 'Hidden');
    await admin.waitForSelector('ul > li');
    check('admin: the Hidden tab offers Approve but no Delete', !(await bodyText(admin)).includes('Delete'));
    await clickButton(admin, 'Approve', 'ul li:first-child');
    await waitText(admin, 'Hidden (1)');
    check('admin: a hidden photo can be approved again', count('hidden') === 1 && count('approved') >= 1);

    // venue display: approved photos & transcoded videos play, the admin can skip and hide what is on screen
    const approvedCount = count('approved');
    const screen1 = await browser.newPage();
    await screen1.setViewport({ width: 1280, height: 720 });
    screen1.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
    await screen1.goto(`${base}/display`, { waitUntil: 'domcontentloaded' });
    const shownSrc = (pg) => pg.$eval('main img, main video', (el) => el.currentSrc || el.src).catch(() => null);
    const waitShownReady = (pg, prevSrc = null) =>
      pg.waitForFunction(
        (prev) => {
          const img = document.querySelector('main img');
          if (img && img.complete && img.naturalWidth > 0) return !prev || img.src !== prev;
          const vid = document.querySelector('main video');
          if (vid && vid.readyState >= 2 && vid.videoWidth > 0) {
            const src = vid.currentSrc || vid.src;
            return !prev || src !== prev;
          }
          return false;
        },
        { timeout: 20000 },
        prevSrc,
      );
    await waitShownReady(screen1);
    const first = await shownSrc(screen1);
    check('display: an approved item is on screen and loaded', !!first && approvedCount > 0, `${approvedCount} approved items`);
    await screen1.screenshot({ path: OUT + 'shot-display.png' });

    if (approvedCount >= 3) {
      const screen2 = await browser.newPage();
      await screen2.setViewport({ width: 1280, height: 720 });
      await screen2.goto(`${base}/display?screen=2`, { waitUntil: 'domcontentloaded' });
      await waitShownReady(screen2);
      check('display: a second screen starts on a different item', (await shownSrc(screen2)) !== first);

      // the admin panel lists both screens (they report every few seconds)
      await clickButton(admin, 'Approved');
      await admin.waitForFunction(() => document.querySelectorAll('[data-screen]').length === 2, { timeout: 20000 });
      check('admin: the big-screen panel lists both screens', true);
      await admin.screenshot({ path: OUT + 'shot-admin-screens.png' });

      // Next skips the first screen only
      const before1 = await shownSrc(screen1);
      await admin.evaluate(() => [...document.querySelectorAll('[data-screen="1"] button')].find((b) => b.innerText.trim() === 'Next').click());
      await waitShownReady(screen1, before1);
      check('display: admin Next moves that screen on', (await shownSrc(screen1)) !== before1);

      // Hide the item on screen 1: it goes hidden and the screen leaves it
      await new Promise((r) => setTimeout(r, 5500)); // let the server learn what screen 1 shows now
      const onScreen = await shownSrc(screen1);
      const hiddenNow = new Set(idsWith('hidden'));
      await admin.evaluate(() => [...document.querySelectorAll('[data-screen="1"] button')].find((b) => b.innerText.trim() === 'Hide').click());
      await waitShownReady(screen1, onScreen);
      const newlyHidden2 = [...idsWith('hidden')].filter((id) => !hiddenNow.has(id));
      const hiddenRow = newlyHidden2.length === 1 ? db.prepare('SELECT raw_key, web_key FROM media WHERE id = ?').get(newlyHidden2[0]) : null;
      check(
        'display: Hide on the panel hides that item and the screen drops it',
        newlyHidden2.length === 1 && Boolean(hiddenRow) && onScreen.includes((hiddenRow.web_key ?? hiddenRow.raw_key).split('/').pop()),
        `hidden ${newlyHidden2.length}`,
      );
      await screen2.close();
    }
    await screen1.close();

    // pause switch really stops guests
    await clickButton(admin, 'Pause uploads');
    await waitText(admin, 'Uploads paused');
    check('admin: the pause switch is saved', setting('uploads_paused') === 'true');
    const guestP = await newPage();
    await guestP.goto(`${base}/t/${code}`, { waitUntil: 'networkidle0' });
    check('admin: guests see the pause and cannot upload', (await bodyText(guestP)).includes('paused') && (await guestP.$eval('button', (b) => b.disabled)));
    await guestP.close();
    await clickButton(admin, 'Uploads paused');
    await waitText(admin, 'Pause uploads');
    check('admin: resuming re-opens uploads', setting('uploads_paused') === 'false');

    // nothing is ever approved automatically
    const g2 = await browser.createBrowserContext();
    const g2p = await g2.newPage();
    await g2p.goto(`${base}/t/${code}`, { waitUntil: 'networkidle0' });
    const beforeAuto = rows().length;
    await (await g2p.$('input[type=file]')).uploadFile(A('tiny0.jpg'));
    await waitTerminal(g2p, 1, 30000);
    const fresh = rows().slice(beforeAuto);
    check('a new guest photo always waits for a person (never auto-approved)', fresh.length === 1 && fresh[0].status === 'pending', fresh.map((r) => r.status).join(','));
    await g2.close();

    // the login survives a reload, and logging out really ends it
    await admin.reload({ waitUntil: 'networkidle0' });
    await waitText(admin, 'Moderation');
    check('admin: still logged in after a reload', true);
    await clickButton(admin, 'Log out');
    await admin.waitForSelector('input[type=password]');
    const after = await admin.evaluate(async () => (await fetch('/api/admin/settings')).status);
    check('admin: after logging out the API refuses the browser', after === 401, `status ${after}`);
    await admin.close();
  }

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
