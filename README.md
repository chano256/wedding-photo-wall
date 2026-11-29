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
1. Connect the phone to the same Wi-Fi as your laptop.
2. `pnpm lan-ip`, then set `S3_PUBLIC_ENDPOINT=http://<that-ip>:9000` in `.env` and restart `pnpm dev`.
3. Open `http://<that-ip>:5173` on the phone.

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
