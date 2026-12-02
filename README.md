# Wedding photo wall

Guests scan a QR code on their table, upload photos or short videos from their phone (no app, no account), and approved media loops on the venue screen alongside our own photos and videos.

Full plan: [docs/PLAN.md](docs/PLAN.md). Current status and next tasks: [docs/HANDOFF.md](docs/HANDOFF.md). Rules for AI agents: [AGENTS.md](AGENTS.md).

## Requirements
- Node 22+ and pnpm 10 (`corepack enable` picks the pinned version)
- Docker (for the local S3-compatible storage)

## Quick start (development)
```bash
pnpm install
cp .env.example .env
docker compose up -d storage        # local S3-compatible storage (RustFS)
pnpm dev                            # server :3000, web :5173
```
Open http://localhost:5173 for the status page. `pnpm storage:smoke` checks the storage end to end.

## Create the tables (QR links)
```bash
pnpm seed:tables --count 25 --extra "Head table"   # safe to re-run; existing codes never change
pnpm seed:tables --list                           # show every table and its link
```
Each table gets a random code; its QR points to `/t/<code>`. Use `--base-url https://<your-domain>` for the final cards and `--csv links.csv` to export the links.

## Test on a real phone
1. Put the phone on the same Wi-Fi as your laptop.
2. `pnpm lan-ip` lists your addresses. Use the Wi-Fi one; ignore the Docker ones (`172.x`, `br-...`).
3. Open `http://<that-ip>:5173/t/<table-code>` in the phone's browser (type it, or scan a QR code):
   ```bash
   pnpm seed:tables --list --only "Table 1" --qr --base-url http://<that-ip>:5173
   ```
4. Nothing to configure when your network changes (home, office, hotspot): with `S3_PUBLIC_PORT=9000` in `.env`, storage links follow the address the browser used.
5. If the phone cannot connect, check the laptop firewall allows port 5173 from the Wi-Fi (`sudo ufw status`).

## Admin (approve what guests upload)
1. Add a long passcode to `.env` (at least 12 characters; three or four random words work well) and restart `pnpm dev`:
   ```
   ADMIN_PASSCODE=correct-horse-battery-staple
   ```
2. Open `http://localhost:5173/admin` and enter the passcode.
3. **Pending** is the queue. **Approve** puts a photo on the big screen; **Approve all** handles a burst. (Reject/Delete currently exist but are being replaced by Hide-only: nothing is deleted until after the wedding.)
4. On the **Approved** tab, **Hide** takes a photo off the screen but keeps it; it can be approved again from the **Hidden** tab.
5. **Pause uploads** stops guests from uploading until you resume.

There is deliberately no auto-approve: every photo is checked by a person. Without a passcode the admin area does not exist (it never falls back to a default). 

## Venue display
Open `http://localhost:5173/display` (or `<domain>/display`) in Chrome on the laptop connected to the big screen; press F11 for full screen. A second or third screen uses `/display?screen=2`, `/display?screen=3`. Approved photos appear within about 5 seconds. On the admin page the **On the big screen now** panel shows what each screen is showing, with **Next** and **Hide**.

## See what guests uploaded
The admin page lists everything, but from the terminal:
```bash
pnpm media:list              # table of uploads with their status
pnpm media:list --urls       # plus a link per file (open on this machine to view the photo)
```
Uploads start as `pending`; nothing appears on the venue display until an admin approves them and the display exists (Phase 4).

## Everything in Docker
```bash
S3_PUBLIC_ENDPOINT=http://<your-lan-ip>:9000 docker compose up --build   # app on :3000
```

## Browser end-to-end test (`tools/e2e`)
Drives the guest upload page in a real Chromium: picks real files, uploads them through real signed URLs to your S3-compatible storage, then inspects the database and the stored objects.

It also logs in to the admin screen and approves, hides, bulk-approves, and pauses uploads. Start the server with `ADMIN_PASSCODE` set (12+ characters) and give the same value to the test (without it the admin checks are skipped). The server should also set `S3_PUBLIC_PORT` (the test proves links follow the browser's address).

It checks, among other things: oversized photos are shrunk to 1600px, EXIF rotation is applied, camera metadata is stripped, PNGs become JPEG, a 15-second video is refused in the browser, a fake video is refused by the server, uploads survive two dropped connections without creating duplicates, and the page reacts to paused uploads.

### Requirements
Chrome or Chromium, Python 3 with Pillow (`pip install pillow`), `ffmpeg`, and the repo built (`pnpm build`).

### Run (against local RustFS)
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

## Load and chaos testing (`tools/load`)
Requires `pnpm build` and `k6` (`test:load`). Both scripts spin up a throwaway SQLite DB, an in-memory S3 mock, and the compiled server automatically:
```bash
pnpm test:chaos          # real-process crash/restart, 507 quota, corrupt upload & outage checks
pnpm test:load           # quick 200-guests-at-once + second wave k6 check (~18s) with server RSS monitoring
pnpm test:load -- --full # full 10-minute reception load profile (200 at once + steady single uploads)
```
To run `k6` against a live Docker/RustFS stack instead, pass `BASE_URL`, `TABLE_CODE`, and `ADMIN_PASSCODE`.

## Continuous integration
`.github/workflows/ci.yml` runs on every push to `main` and every pull request: `check` (typecheck, tests, build), `docker-build` (the production image) and `e2e` (RustFS storage, `storage:smoke` and the Chromium test; screenshots are attached to the run). Not yet configured: a linter (none is set up in the project).

## Scripts
| Command | What it does |
|---|---|
| `pnpm dev` | Server (tsx watch) and web (Vite) together |
| `pnpm check` | Typecheck, tests, build |
| `pnpm storage:init` | Create bucket and apply CORS (local storage or R2) |
| `pnpm storage:smoke` | End-to-end storage verification |
| `pnpm lan-ip` | Print LAN addresses for phone testing |
| `pnpm media:export` | Export media files, JSON/CSV manifests, and `wedding.db` from S3/R2 |
| `pnpm qr:cards` | Generate printable HTML table QR cards and optional standalone SVG QR files |

For production deployment on a DigitalOcean Droplet with Caddy and Cloudflare R2, see [`docs/DEPLOY.md`](docs/DEPLOY.md). For table card printing and venue hardware/network testing, see [`docs/VENUE_TEST.md`](docs/VENUE_TEST.md).

## Layout
```
apps/server     Hono API, SQLite, storage layer, migrations
apps/web        Vue 3 + Vite + Tailwind (upload, admin, display)
packages/shared Contracts shared by server and web (limits, schemas)
docs/           Plan and handoff
```
