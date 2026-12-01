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
3. **Pending** is the queue. **Approve** puts a photo on the big screen; **Reject** deletes it for good (the file is removed from storage). **Approve all** handles a burst.
4. On the **Approved** tab, **Hide** takes a photo off the screen but keeps it. On the **Hidden** tab, **Delete** (or **Delete all**) frees the space.
5. **Pause uploads** stops guests from uploading until you resume.

There is deliberately no auto-approve: every photo is checked by a person. Without a passcode the admin area does not exist (it never falls back to a default). Approved photos are not shown anywhere yet: the venue display is Phase 4.

## See what guests uploaded
Until the admin page exists (Phase 3):
```bash
pnpm media:list              # table of uploads with their status
pnpm media:list --urls       # plus a link per file (open on this machine to view the photo)
```
Uploads start as `pending`; nothing appears on the venue display until they are approved (Phase 3) and the display exists (Phase 4).

## Everything in Docker
```bash
S3_PUBLIC_ENDPOINT=http://<your-lan-ip>:9000 docker compose up --build   # app on :3000
```

## Browser end-to-end test
`tools/e2e` drives the upload page in a real Chromium against real storage. See [tools/e2e/README.md](tools/e2e/README.md).

## Scripts
| Command | What it does |
|---|---|
| `pnpm dev` | Server (tsx watch) and web (Vite) together |
| `pnpm check` | Typecheck, tests, build |
| `pnpm storage:init` | Create bucket and apply CORS (local storage or R2) |
| `pnpm storage:smoke` | End-to-end storage verification |
| `pnpm lan-ip` | Print LAN addresses for phone testing |

## Layout
```
apps/server     Hono API, SQLite, storage layer, migrations
apps/web        Vue 3 + Vite + Tailwind (upload, admin, display)
packages/shared Contracts shared by server and web (limits, schemas)
docs/           Plan and handoff
```
