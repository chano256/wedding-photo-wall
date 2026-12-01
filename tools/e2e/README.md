# Real-browser end-to-end test

Drives the guest upload page in a real Chromium: picks real files, uploads them through real signed URLs to your S3-compatible storage, then inspects the database and the stored objects.

It also logs in to the admin screen and approves, hides, bulk-approves, pauses uploads and toggles auto-approve. Start the server with `ADMIN_PASSCODE` set (12+ characters) and give the same value to the test (without it the admin checks are skipped). The server should also set `S3_PUBLIC_PORT` (the test proves links follow the browser's address).

It checks, among other things: oversized photos are shrunk to 1600px, EXIF rotation is applied, camera metadata is stripped, PNGs become JPEG, a 15-second video is refused in the browser, a fake video is refused by the server, uploads survive two dropped connections without creating duplicates, and the page reacts to paused uploads.

## Requirements
Chrome or Chromium, Python 3 with Pillow (`pip install pillow`), `ffmpeg`, and the repo built (`pnpm build`).

## Run (against local RustFS)
Use a throwaway database: the test creates uploads and toggles the pause setting.

```bash
docker compose up -d storage
pnpm build
export ADMIN_PASSCODE=e2e-passcode-long-1 S3_PUBLIC_PORT=9000
export DATABASE_PATH=/tmp/e2e.db S3_AUTO_CREATE_BUCKET=true WEB_DIST_DIR=$PWD/apps/web/dist \
       S3_ENDPOINT=http://localhost:9000 S3_BUCKET=wedding-media S3_ACCESS_KEY=rustfsadmin S3_SECRET_KEY=rustfsadmin
(cd apps/server && node dist/seed-tables.js --count 2 && node dist/index.js) &   # note the code printed for "Table 1"

cd tools/e2e
npm install
python3 make-assets.py
ADMIN_PASSCODE=<passcode> \
CHROME_PATH=/usr/bin/google-chrome S3_ACCESS_KEY=rustfsadmin S3_SECRET_KEY=rustfsadmin \
  node e2e.mjs http://localhost:3000 http://localhost:9000 /tmp/e2e.db <table-code>
```
Screenshots land in `out/`. Exit code 0 means every check passed.
