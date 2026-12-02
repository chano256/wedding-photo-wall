# Wedding photo wall

Guests scan a QR code on their table, upload photos or short videos from their phone (no app, no account), and approved media loops on the venue screen alongside our own photos and videos.

Docs: [PLAN.md](docs/PLAN.md) | [HANDOFF.md](docs/HANDOFF.md) | [DEPLOY.md](docs/DEPLOY.md) | [RUNBOOK.md](docs/RUNBOOK.md) | [AGENTS.md](AGENTS.md)

## Requirements
- Node 22+ and pnpm 10 (`corepack enable`)
- Docker (for RustFS local storage and full container runs)

## Quick start

### Option A — Full local Docker stack (includes `ffmpeg` for iPhone video transcoding)
```bash
pnpm install
cp .env.example .env      # adjust ADMIN_PASSCODE if desired (12+ chars)
pnpm docker:dev           # builds & starts app (:3000) + RustFS (:9000) via docker-compose.dev.yml
```

### Option B — Hot-reload dev (Node host + RustFS container)
```bash
pnpm install
cp .env.example .env
pnpm docker:storage       # RustFS storage only
pnpm dev                  # server :3000, web :5173
```

Open http://localhost:3000 (Docker) or http://localhost:5173 (`pnpm dev`). `pnpm storage:smoke` checks storage end to end.

## Create seating tables & test on a real phone
1. Put your phone on the same Wi-Fi and run `pnpm lan-ip` to find your Wi-Fi IP.
2. Seed tables and print a scannable Table 1 QR code:
   - **Docker:**
     ```bash
     docker compose -f docker-compose.yml -f docker-compose.dev.yml exec app node dist/seed-tables.js --count 5 --base-url http://<LAN-IP>:3000
     docker compose -f docker-compose.yml -f docker-compose.dev.yml exec app node dist/seed-tables.js --list --only "Table 1" --qr --base-url http://<LAN-IP>:3000
     ```
   - **`pnpm dev`:**
     ```bash
     pnpm seed:tables --count 25 --extra "Head table"
     pnpm seed:tables --list --only "Table 1" --qr --base-url http://<LAN-IP>:5173
     ```
3. With `S3_PUBLIC_PORT=9000` in `.env`, presigned upload/image links automatically use your LAN IP. Make sure your host firewall allows ports `3000` (or `5173`) and `9000` on Wi-Fi.

## Moderation & display
- **Admin:** open `/admin` and sign in with `ADMIN_PASSCODE`. Approve puts an item on screen; **Hide** removes it from the screen while keeping every original file in storage; **Pin** jumps an item next; **Pause uploads** closes guest uploads temporarily.
- **Display:** open `/display` in Chrome (`F11` fullscreen, or `./scripts/launch-display-kiosk.sh`). Additional screens use `/display?screen=2`.

## Scripts
| Command | What it does |
|---|---|
| `pnpm dev` | Server (tsx watch) and web (Vite) together |
| `pnpm docker:dev` | Build & start local Docker stack (`app` + `storage`) |
| `pnpm docker:storage` | Start local RustFS storage container only |
| `pnpm docker:down` | Stop local Docker dev stack |
| `pnpm check` | Typecheck, tests, build |
| `pnpm storage:init` | Create bucket and apply CORS (local storage or R2) |
| `pnpm storage:smoke` | End-to-end storage verification |
| `pnpm lan-ip` | Print LAN addresses for phone testing |
| `pnpm seed:tables` | Create/list table QR links |
| `pnpm qr:cards` | Generate printable HTML table QR cards and optional SVGs |
| `pnpm media:list` | List uploaded items from SQLite |
| `pnpm db:backup` | Run a hot SQLite `.backup` snapshot |
| `pnpm media:export` | Export media files, JSON/CSV manifests, and `wedding.db` |
| `pnpm test:chaos` | Real-process crash/outage/507 chaos suite |
| `pnpm test:load` | Local k6 reception load test (`-- --full` for 10 min) |

For Cloudflare R2 + DigitalOcean deployment (`docker compose up -d --build`), printable QR cards, rehearsal, and post-wedding export, see [`docs/DEPLOY.md`](docs/DEPLOY.md) and [`docs/RUNBOOK.md`](docs/RUNBOOK.md).

## Layout
```
apps/server     Hono API, SQLite, worker, CLI tools
apps/web        Vue 3 + Vite + Tailwind (upload, admin, display)
packages/shared Contracts shared by server and web (limits, schemas)
docs/           PLAN, HANDOFF, DEPLOY, RUNBOOK
```
