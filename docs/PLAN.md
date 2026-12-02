# Wedding Live Photo Wall: Project Plan

Single source of truth for scope, decisions, architecture, build order and the day-of runbook. Update this file as decisions change.

**Owner:** Allan
**Wedding date:** TBD (about 4 months from late Nov 2026)
**Expected guests:** ~100, plan for 200 max
**Tables:** about 10, may grow to 15-20. No hard limit: tables are created, renamed, and printed on demand directly in `/admin` (existing QR codes never change).

---

## 1. Goal

Every table has a printed QR card. Guests scan it with their phone camera (no app, no account), take or pick a photo or a short video, and after approval it appears on the venue screen in a looping display, mixed with our own curated photos and videos. Everything is saved to our own storage so we wake up the next day with hundreds of candid moments.

## 2. Scope

### In scope
- Guest upload page (photos, videos up to 10 seconds), reached via per-table QR codes
- Moderation: nothing is shown until approved
- Display page for the venue screen: loop of approved guest media interleaved with featured (our own) media
- Admin page: moderate, upload featured media, pause uploads, tune the loop
- Printable table QR cards
- Full export of everything after the wedding

### Out of scope
- Payments or mobile money integration of any kind
- Guest accounts, comments, likes

## 3. Key decisions

| Area | Decision |
|---|---|
| Approach | Build and test fully locally first; touch Cloudflare only after local tests pass |
| Language | TypeScript on Node (current LTS) |
| Backend | Hono (with `@hono/node-server`), `better-sqlite3`, plain SQL migrations, `zod` for validation |
| Frontend | Vue 3 + Vite + Tailwind, three views: upload, admin, display |
| Database | SQLite in WAL mode (no Redis, no database server) |
| Job queue | A `jobs` table polled by a worker loop (video transcoding) |
| Storage | S3-compatible object storage: RustFS locally (MinIO's community edition is discontinued), Cloudflare R2 in production, selected by environment config |
| Uploads | Direct from phone to storage via presigned PUT URLs; the server never proxies file bytes |
| Live updates | Display polls the server every ~5 seconds (no WebSockets) |
| Video | Max 10 seconds, max 50 MB, transcoded to H.264 720p for the display |
| Moderation | Mandatory manual approval before anything appears. **No auto-approve.** |
| Deletion | **No delete/reject in the app.** Admin can only Approve or Hide (reversible). Everything is kept until the owner reviews it all after the wedding and deletes by hand. R2 storage is not a concern at ~200 guests. |
| Admin access | `/admin` protected by a long `ADMIN_PASSCODE` (12+ chars). The secret URL segment was dropped. |
| Domain | Not chosen yet (candidates: allanwedsvaline, allanandvaline). Everything uses a configurable base URL, so it can be decided late. |
| Screens | Laptop(s) running `/display` in Chrome kiosk. Possibly 2-3 screens supplied by the venue company; each screen is just another browser on `/display`. |
| Packaging | Docker Compose |
| Repo layout | pnpm workspaces: `apps/server`, `apps/web`, `packages/shared` |
| Hosting (later) | Existing DigitalOcean server, Cloudflare in front |

## 4. Architecture

```
Guest phone --(scan QR: /t/{tableCode})--> Vue upload page
        |                                      |
        | 1. POST /api/uploads/init  --------> Hono API --- SQLite
        | <-- presigned PUT URL + mediaId        |
        | 2. PUT file ------------------------> Object storage (RustFS / R2)
        | 3. POST /api/uploads/:id/complete --> Hono API
                                                 |
                                   jobs table -> Worker (ffprobe, ffmpeg, thumbnails)

Venue screen (Chrome kiosk) --> /display --poll--> GET /api/display/playlist
Admin helper's phone        --> /admin  (passcode) --> approve / hide / featured / settings
```

## 5. Data model (SQLite)

**seating_tables**: `id`, `code` (short unguessable string used in the QR), `label` (e.g. "Table 7"), `created_at`

**media**
- `id` (ULID), `seating_table_id` (nullable only for featured media), `device_id`
- `kind`: `photo` | `video`
- `status`: `uploading` | `processing` | `pending` | `approved` | `hidden` | `rejected`
  - Lifecycle: photo `uploading -> pending`; video `uploading -> processing -> pending`; then `pending -> approved | hidden | rejected`
- `is_featured` (bool), `caption` (nullable), `pinned_at` (nullable)
- `raw_key`, `web_key`, `thumb_key` (object storage keys)
- `size_bytes`, `duration_ms`, `width`, `height`
- `created_at`, `approved_at`

**settings** (`key`, `value`): `uploads_paused`, `featured_every_n` (default 4), `photo_seconds` (default 8)

**jobs**: `id`, `media_id`, `type`, `state` (`queued` | `running` | `done` | `failed`), `attempts`, `error`, `updated_at`

## 6. API sketch

### Guest
- `GET /t/:code`: upload page (validates the table code)
- `POST /api/uploads/init`: body `{ tableCode, kind, contentType, sizeBytes }`; checks pause switch and rate limits; returns `{ mediaId, uploadUrl }`
- `POST /api/uploads/:id/complete`: verifies the object exists (HEAD), checks size, creates a processing job (videos) or marks `pending` (photos)

### Admin (passcode, signed cookie session)
- `GET /api/admin/media?status=pending|approved|hidden`
- `POST /api/admin/media/:id/approve` and `/hide` (and bulk). No reject/delete endpoint (see decisions).
- `POST /api/admin/featured/init` and `/complete`: same flow as guest upload, `is_featured = true`, skips moderation
- `POST /api/admin/media/:id/pin`: show next
- `GET/PATCH /api/admin/settings`

### Display
- `GET /api/display/playlist?cursor=...`: ordered playlist with short-lived presigned GET URLs

## 7. Behaviour details

### Upload flow
1. Client resizes photos to about 1600px (JPEG) before upload (`browser-image-compression` or canvas).
2. For video, the client reads metadata and rejects clips over 10s, with a friendly message.
3. Client PUTs the file straight to storage, then calls `complete`.
4. **The client is never trusted.** After upload the server re-checks size (HEAD) and, for video, duration and codec (ffprobe). Violations are deleted and marked `rejected`.
5. Show clear progress, retry on failure, and a "thank you" state. One tap to upload another.

### Video processing
- Worker downloads the original, runs ffprobe, transcodes to H.264 720p (stripped audio is fine for the display), and makes a poster thumbnail.
- iPhone HEVC `.mov` files must be tested early; this is the most likely source of surprises.
- A video enters the moderation queue (`pending`) only after processing succeeds, so anything an admin can approve is always playable.

### Display loop
- Server builds the playlist: approved guest items (newest prioritised, fairly interleaved across distinct phones/tables so one guest never plays back-to-back while others wait) interleaved with featured items at 1 featured per N guest items (default N = 4).
- **Before any guest media exists, the loop shows featured items only**, so the screen is never empty.
- Pinned items jump to the front once.
- Client preloads the next 2-3 items and caches loaded media. If polling fails, it keeps looping what it has.
- Photos show for about 8s; videos play to the end, muted, `playsinline`.
- Browser launched in kiosk mode with autoplay allowed; OS sleep and updates disabled.

### Resilience and security
- **Do not rate-limit by IP alone**: guests share one router/carrier IP. Guests upload **1 file at a time**, limited per device (cookie ID) to **4 uploads per 10 minutes** (no lifetime per-device cap; configurable via env), with a generous per-IP ceiling (300/min behind trusted proxy) and global ceiling (600/min).
- Content-type allowlist; random object keys; private bucket; presigned GET URLs expire (hours, not days).
- Global "pause uploads" switch.
- Admin protected by a long passcode with login lockout. Cloudflare in front protects against abuse and bots in production.
- SQLite backed up every few minutes (`.backup`) to a local volume and, in production, to a `backups/` prefix in storage.
- Structured logging, plus Sentry (free tier) in production.

## 8. Local development

- `docker compose up --build` starts the app and RustFS. The app creates the bucket and applies CORS on startup when `S3_AUTO_CREATE_BUCKET=true`.
- For day-to-day work run `docker compose up storage` plus `pnpm dev` (server on :3000, Vite on :5173 with an `/api` proxy).
- Env vars select the storage: `S3_ENDPOINT` (server to storage), `S3_PUBLIC_ENDPOINT` (what phones use; baked into presigned URLs), `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`. Moving to R2 only changes these values. `pnpm storage:smoke` verifies any backend end to end.
- Real-phone testing: phones on the same Wi-Fi open `http://<laptop-LAN-IP>:<port>/t/<code>`. Generate QR codes pointing at that address during development.
- Keep to the standard file-picker with `capture`; avoid APIs that need a secure context, since local testing uses plain HTTP.
- Seed script: creates tables, sample featured media, and fake guest uploads.

## 9. Testing plan

**Devices:** at least one iPhone and one low-end Android, on the real router Wi-Fi.

**Load (k6 or similar):** 200 simulated guests uploading 1 file at once, followed by steady single-file uploads (4 total per guest over 10 minutes). Targets: no failed uploads, playlist updates within about 10s of approval, server memory stays flat.

**Chaos tests:**
- Kill the app container mid-upload, then confirm recovery
- Drop the network on the display machine for 5 minutes (loop continues, catches up after)
- Restart the worker mid-transcode (job resumes)
- Fill storage quota, upload a corrupt video, upload a 60s video

**Acceptance criteria:** a guest can go from scan to "uploaded" in under 15 seconds on a normal connection; an admin can approve an item in two taps; the display runs 4 hours unattended with no leaks or freezes.

## 10. Cloudflare and deployment (only after local tests pass)

1. Create the R2 bucket (private); add a CORS rule allowing `PUT`/`GET` from the production domain
2. Create an R2 API token scoped to that bucket
3. Buy the domain and point it through Cloudflare
4. Deploy the Compose stack to DigitalOcean with HTTPS
5. Repeat the upload, video and load tests against real R2, from phones on mobile data and on the router
6. Confirm a full export works before the wedding

## 11. Venue and day-of

- 4G/5G router plus a data bundle (plan for 10-20 GB) and a backup SIM from a second network; the Wi-Fi name and password go on the table cards
- Display machine: a laptop or mini PC running Chrome in kiosk mode, power plugged in, sleep off, a spare cable ready
- **Roles:** one friend owns `/admin` (moderation), one owns the screen and hardware. Allan touches nothing on the day.
- **Runbook (one page):** URLs, passcodes, what to do if the screen freezes, if the internet drops, if uploads stall. Fallback: the official photographer still covers everything.
- Test the whole setup at the venue beforehand if allowed

## 12. Timeline

| Phase | Work | Done when | Status |
|---|---|---|---|
| 1 | Repo, Docker Compose, local S3 storage, SQLite schema | Storage smoke test & health checks pass | **Done** |
| 2 | Upload slice on real phones | Photo scan-to-storage works on LAN | **Code done** (real-phone LAN test pending) |
| 3 | Admin moderation and featured media | Approve/hide/pause, featured uploads, pinning, loop settings work | **Done** |
| 4 | Display loop | Multi-screen interleaved loop & admin Next/Hide panel run smoothly | **Done** (real venue screen test pending) |
| 5 | Video pipeline | iPhone clip transcoded to H.264 720p + poster & plays on display | **Code done** (local `ffmpeg` e2e & real iPhone HEVC test pending) |
| 6 | Hardening and backups | Stale upload cleanup, SQLite `.backup` + S3 backup, rate limits, Sentry | **Done** |
| 7 | Local load and chaos testing | All acceptance criteria met | **Done** (local k6 + chaos + 4h display soak verified; full 10-min k6 against Docker/RustFS & real-phone checks pending) |
| 8 | Cloudflare and DigitalOcean deploy | Tests pass against R2 and the real domain | **Prep done** (`.env.example` + Caddy `docker-compose.yml` + `DEPLOY.md` & `export` CLI ready; live deploy pending credentials) |
| 9 | Table QR cards, print, venue test | Cards printed, router and screen verified | **Prep done** (`/admin` table creation & QR card printing, kiosk launcher & venue section in `DEPLOY.md` ready; print & on-site test pending) |
| 10 | Rehearsal and **feature freeze (3 weeks before wedding)** | No new features after this | **Prep done** (rehearsal & freeze checklist in `DEPLOY.md`; live dry run pending) |
| 11 | Buffer, runbook, role briefing | Everyone knows their job | **Prep done** (one-page day-of runbook in `RUNBOOK.md`; helper briefing pending) |

### 12a. Pre-Deploy Polish Plan — DONE

Keep all core wedding-night guardrails intact (zero new npm packages, Hide-only moderation, no auto-approve, `apps/server/src/admin/config.ts` untouched, and no signed `ContentLength` change in `presignPut` unless requested):

1. **Fairer upload cap (`4` uploads per `10` minutes per phone, no lifetime device cap):**
   - Lower `DEFAULT_UPLOAD_LIMITS.perDevice` to `{ max: 4, windowMs: 10 * 60_000 }`, configurable via `UPLOAD_MAX_PER_DEVICE=4` and `UPLOAD_WINDOW_MINUTES=10` (with CI `e2e` overriding to `20`).
2. **Fair playback rotation:**
   - In `/api/display/playlist`, round-robin approved guest rows across distinct `device_id` / `table_label` buckets so one phone's uploads do not play back-to-back while other guests wait, preserving the existing `featuredEveryN` cadence.
3. **Cinematic `/display` transitions & periodic Polaroid photo stack:**
   - Replace the fade-to-black dip with an overlapping cross-fade, add a blurred ambient backdrop behind portrait iPhone photos, apply subtle Ken Burns motion, and show a clean table badge + caption pill.
   - Every ~20 regular slides (when >= 6 approved photos exist), display a 10-second Polaroid photo stack collage of 6–8 already-cached photos alongside a *"moments shared"* counter.
4. **Offline post-wedding keepsake gallery (`index.html` inside `pnpm media:export`):**
   - Generate a self-contained offline viewer (works over `file://`) with table filter, search, thumbnail grid, and full-screen photo/video lightbox so memories stay browseable forever after the server and R2 are turned off.

## 13. After the wedding

- Export all media from storage to a personal drive and a second backup
- Keep the app live for a few days so guests can finish uploading, then pause uploads
- Shut down the server and storage once the export is verified

## 14. Open items

- [ ] Venue screens: laptop(s); venue company may supply 2-3 screens (decide later)
- [ ] Wedding date (not needed to build)
- [ ] Domain name (flexible, decide later)
- [ ] Who runs admin and who runs the screen on the day
- [ ] Curate the featured photos and videos (aim for about 30-60 items)

## 15. Risks

| Risk | Mitigation |
|---|---|
| Venue internet fails | Dedicated router plus a second SIM; display keeps looping cached media; official photographer as backup |
| HEVC iPhone videos won't play | Transcode to H.264; test early with real clips |
| Inappropriate uploads | Mandatory approval, pause switch, trusted admin helper |
| Display freezes | Kiosk mode, spare machine, runbook, polling that tolerates failure |
| Storage or bandwidth limits | Client-side compression, size caps, check R2 limits before launch |
| Scope creep | Feature freeze 3 weeks before the wedding |

---

## 16. Post-Wedding Future Roadmap — Multi-Tenant Web SaaS (Not a Guest App Store App)

If we turn this into a product for other weddings and events **after** our own wedding:

- **Guests always stay on instant mobile web (never an App Store app):** The core value is zero friction — scan QR → upload straight from the phone browser with no download, no account, and no fighting venue Wi-Fi to install a large app. Requiring an app install dramatically reduces guest participation.
- **Scale as a multi-tenant web SaaS:** Fork this repo **after** the wedding into a platform where couples/event planners pay per event and automatically get an isolated event URL/slug, generated printable QR cards, `/admin` moderation, `/display` screen link, and post-event keepsake export.
- **Optional App Store presence later:** Only consider an optional Host/MC companion app (or installable PWA) for moderation, remote screen control, and album downloads — never for guests.
- **Pre-wedding boundary:** Keep this repository single-wedding and unchanged in scope until after the reception so nothing risks wedding-night reliability.
