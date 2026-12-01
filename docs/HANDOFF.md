# Handoff: Phase 1 complete, start Phase 2

## Status
**Phase 1 (foundation) is done.** The repo has: pnpm workspaces (`apps/server`, `apps/web`, `packages/shared`), Hono server with config validation, SQLite with a checksummed migration runner and the full initial schema, an S3 storage layer (presign, head, put, delete, ensure bucket + CORS), health endpoints, a static-serving SPA fallback, a Vue app shell with placeholder views, Docker Compose, and a Dockerfile.

### What was verified
- `pnpm typecheck`, `pnpm test` (244 tests) and `pnpm build` pass.
- The built server runs against an S3-compatible server (moto) : `pnpm storage:smoke` passes (bucket create, CORS, presigned PUT/GET, HEAD, delete), `/api/health` goes 200 -> 503 when storage dies while `/api/health/live` stays 200, SPA deep links serve `index.html`, SIGTERM shuts down cleanly.
- A clean copy installs with `--frozen-lockfile`, builds, and `pnpm deploy` produces a runnable production layout (this mirrors the Dockerfile build stage).

### What was NOT verified (do these first on a machine with Docker)
1. `docker compose up --build`: Docker was not available when this was scaffolded. The Dockerfile and compose file were written carefully but never executed.
2. **RustFS behaviour.** MinIO's community edition is discontinued, so the compose file uses `rustfs/rustfs`. Confirm: the image tag (pin `RUSTFS_TAG`), the env var names (`RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`, `RUSTFS_CORS_ALLOWED_ORIGINS`), and volume permissions (the container runs as UID 10001; if you see "permission denied" on `/data`, fix ownership of the volume). Then run `pnpm storage:smoke` against it. Check that the CORS preflight row is PASS, not WARN. If RustFS misbehaves, swap in another S3-compatible server (Garage, SeaweedFS); only the compose service changes.
3. Real phones, and Cloudflare R2 (Phase 8).

## Gotchas already handled (do not undo)
- **Two storage endpoints.** `S3_ENDPOINT` is how the server reaches storage (Docker hostname). `S3_PUBLIC_ENDPOINT` is what phones reach and is what presigned URLs are signed against, because the host is part of the signature. Locally set it to your laptop's LAN IP (`pnpm lan-ip`), e.g. `http://192.168.1.23:9000`. `localhost` only works on the same machine.
- **AWS SDK checksums.** The S3 client sets `requestChecksumCalculation/responseChecksumValidation: 'WHEN_REQUIRED'`. Without it, new SDK versions add CRC32 params that break browser uploads on R2 and some local servers. A test guards this.
- **Signed Content-Type.** `presignPut` signs the content type, so the browser PUT must send exactly the same `Content-Type`.
- **CORS** is applied via `PutBucketCors` when possible (R2 supports it). Some local servers configure CORS globally via env and ignore the call; `storage:smoke` tells you which.
- **pnpm 10 build scripts.** `better-sqlite3` ships prebuilt binaries and is intentionally not in `onlyBuiltDependencies`; allowing its script triggers a pointless source build.
- **TypeScript is pinned to 5.9.x**: `vue-tsc` does not support TypeScript 7 yet.
- **Server startup never blocks on storage.** Bucket creation retries in the background; `/api/health` reports degraded until it works.
- **HEIC is not accepted.** Photos must be JPEG/PNG/WebP; the client converts to JPEG while resizing.

## Phase 2: guest upload slice
Goal: scan a QR on a real phone (on the dev LAN), upload a photo, see the object in storage and a `pending` row in SQLite.

1. **Seed tables: DONE.** `pnpm seed:tables --count N [--extra "Head table"] [--base-url URL] [--csv file]` creates `seating_tables` with random 8-character codes (alphabet without lookalike characters), prints the `/t/<code>` link for each, and is idempotent: existing tables keep their codes so printed QR cards stay valid. `--list` shows existing tables. Migration 002 makes labels unique. In production: `docker compose exec app node dist/seed-tables.js --count 25 --base-url https://<domain>`. Logic and tests: `apps/server/src/tables.ts`, `apps/server/test/tables.test.ts`.
2. **`POST /api/uploads/init`: DONE** (`apps/server/src/routes/uploads.ts`).
   - Request: `{ tableCode, kind: 'photo'|'video', contentType, sizeBytes }` (validated by `uploadInitSchema`). Response `201`: `{ mediaId, upload: { url, method: 'PUT', headers: { 'Content-Type': ... } } }`. The browser must PUT the file to `upload.url` with exactly those headers.
   - Errors (JSON `{ error, message, ... }`): `400 invalid_json | invalid_request` (with `issues`), `404 unknown_table`, `409 uploads_paused`, `413 payload_too_large`, `429 rate_limited` (with `Retry-After` and `retryAfterSeconds`).
   - Identifies the device with an anonymous `wd` cookie (HttpOnly, SameSite=Lax, Secure over https). Limits: 60 uploads per device per 10 minutes (counted from the `media` table, rejected uploads count) plus a global ceiling of 600 per minute (in memory); see `DEFAULT_UPLOAD_LIMITS`. A per-IP limit is intentionally not implemented because all guests share one router IP (revisit in Phase 6 with trusted proxy headers).
3. **`POST /api/uploads/:id/complete`: DONE.** Call after the PUT succeeds; safe to retry.
   - `200 { mediaId, status }` where status is `pending` (photo), `approved` (photo with `auto_approve_photos`) or `processing` (video; a `process_video` job is queued but no worker exists until Phase 5, so videos stay `processing` for now).
   - `409 upload_incomplete` (the file has not arrived yet: retry), `503 storage_unavailable` (retry), `404 not_found` (unknown id, someone else's id, missing cookie: all identical on purpose), `422 upload_rejected` with `reason`: `empty | too_large | wrong_type` (the object is deleted and the row marked `rejected`; replays also return 422).
   - Verification is server-side and does not trust the client: the size cap is enforced on the object's ACTUAL size (the declared size is only recorded for reference, and the actual size is stored); the stored Content-Type must equal the declared one (RustFS does not enforce the signed Content-Type); and the first bytes must match the claimed kind (magic numbers in `sniff.ts`: JPEG/PNG/WebP, MP4/MOV/WebM; HEIC stills are refused). Duration and codec checks for video belong to Phase 5 (ffprobe).
   - Not done yet (Phase 6): expire stale `uploading` rows and delete their orphaned objects.
   - Design notes: media ids are ULID-style (`ids.ts`, no dependency); `readStart` in the storage layer reads only the first bytes of an object; `pnpm storage:smoke` now checks it against the real backend.
4. **Upload page: DONE** (`apps/web/src/views/UploadView.vue`, logic in `apps/web/src/lib/`).
   - `GET /api/tables/:code` returns `{ label, uploadsPaused }` for the page header and pause banner (the page re-checks every 10 s while paused and when the tab becomes visible).
   - `lib/uploader.ts`: a DOM-free queue (2 files at once) with injected dependencies, so every retry path is unit-tested. Rate limits wait out `Retry-After`; network errors and 5xx retry with jittered backoff (1, 2, 4, 8 s); a refused signed URL is replaced with a fresh one (max 2 times); a failure at the last step retries only `complete`, so nothing is uploaded twice; a server that lost the upload triggers a restart from `init`.
   - `lib/browser.ts` (browser only): photos are decoded with EXIF orientation applied, shrunk to 1600 px and re-encoded as JPEG (this also strips camera metadata such as GPS, and converts PNG/HEIC); videos are checked for type, size (30 MB) and duration (10 s, plus 0.5 s tolerance; if the browser cannot read the metadata the video is let through and the server decides); upload uses XMLHttpRequest for real progress.
   - Guest-facing messages are plain language for every failure; non-retryable failures show no "Try again".
   - `@wedding/shared` is split into `constants.ts` (no dependencies), `schemas.ts` (zod) and `api.ts` (types), with `sideEffects: false`, so the guest page does not bundle zod (page chunk 15 kB, 5.7 kB gzipped).
5. **Tests: DONE.** Server API tests (94), client logic tests (45), shared (8), plus `tools/e2e`: a real-Chromium end-to-end test (23 checks; see `tools/e2e/README.md`). Re-run it against your real RustFS: it is the strongest check that browser uploads work with your storage's CORS behaviour.

### Developer commands added after the first manual test
- `pnpm seed:tables --list --only "Table 1" --qr --base-url http://<lan-ip>:5173` prints a scannable QR (own renderer with the full 4-module quiet zone and explicit black-on-white colours; verified with a real decoder).
- `pnpm media:list [--urls] [--status pending]` lists uploads (flags uploads abandoned for more than 5 minutes) and prints temporary links to view files. Both commands are also bundled for the container (`node dist/seed-tables.js`, `node dist/media-list.js`).

### Fixed after the first manual test: device cookie race
The first manual test left one row stuck in `uploading` next to a `pending` row of identical size. Two causes fit that evidence: (a) a first-time guest starts several uploads at once, each request without a cookie invents its own device id, only one cookie survives and the other upload can no longer complete; (b) the page was reloaded mid-upload (the file reaches storage but the server is never told). (a) is a real design flaw, so `GET /api/tables/:code` now issues the device cookie when the page loads (the page enables its button only after that response), covered by deterministic tests. The browser test could not reproduce (a) by timing alone. `complete` now logs why it refused (`hasDeviceCookie`, `validId`) so the next occurrence can be diagnosed; abandoned uploads are handled by the Phase 6 cleanup.

## Phase 3a: admin moderation: DONE
- **Access:** the admin page is `/admin`, protected by `ADMIN_PASSCODE` alone (at least 12 characters: anyone who can reach the page can try to guess it, so length is the real defence). No passcode set means the admin area is disabled (503 `admin_disabled`), never a default password. Config lives in `apps/server/src/admin/config.ts`, deliberately separate from `config.ts` (the owner has edited that file, and a separate loader keeps patches from conflicting; fold them together if you like). An earlier version also required a secret link segment; the owner dropped it, so `ADMIN_SECRET_PATH` is ignored (old `/admin/<secret>` bookmarks redirect to `/admin`).
- **Session:** stateless signed cookie `wa` (HMAC-SHA256, `<expiresAtMs>.<signature>`), HttpOnly, SameSite=Strict, path `/api/admin`, 12 h by default. Without `ADMIN_SESSION_SECRET` a random per-process key is used, so a restart logs everyone out. Logout deletes the cookie client-side; a copied token stays valid until it expires (accepted for a one-night event; add a revocation list if that ever matters).
- **Brute force:** 5 wrong passcodes within 10 minutes lock login for ONE minute (`FailureLimiter`); attempts during the lock are refused without extending it. Known trade-off of having no secret link: anyone who can reach the page could trigger that minute-long lock to annoy the helper. It is kept short for that reason, and guessing cannot succeed against a long passcode. Passcode comparison is constant-time.
- **CSRF:** mutations need `Content-Type: application/json` (415 otherwise) on top of SameSite=Strict.
- **API** (all under `/api/admin`, session required except `session`/`login`): `GET media?status=pending|approved|hidden|processing&limit&cursor` (items with temporary links, counts for every status, cursor paging newest first), `POST media/:id/approve|hide|reject` (409 with the current status for impossible moves), `POST media/bulk` `{ ids, action }` (max 200; ineligible items are skipped, never forced; reject also reports `failed`), `GET|PATCH settings` (camelCase: `uploadsPaused`, `featuredEveryN`, `photoSeconds`).
- **State rules** (`admin/moderation.ts`): approve works from `pending|hidden`, hide from `pending|approved` (reversible); hiding clears `pinned_at`. **Reject is permanent:** it deletes the raw, web and thumbnail files from storage and then marks the row `rejected` (the row stays: it is tiny and still counts toward the device's upload limit). Files go first: if storage fails the item is left untouched and can be rejected again, so nothing is ever "rejected" while still taking up space. Rejectable from `pending|approved|hidden`, never from `uploading|processing`. The UI offers Reject on pending cards, Hide on approved cards, and Approve + Delete on hidden cards, plus Delete all on the Hidden tab.
- **No auto-approve, on purpose:** removed from the API, UI and upload flow; migration 003 deletes the setting row. Every photo waits for a person.
- **Storage links follow the browser (development):** with `S3_PUBLIC_PORT` set, presigned links use the hostname the browser used to reach the app (`public-endpoint.ts`; the Vite dev proxy forwards it as `X-Forwarded-Host`), so nothing breaks when the laptop changes network (home, office, hotspot). A fixed `S3_PUBLIC_ENDPOINT` is for production (R2). The host value is validated strictly because it comes from a request header.
- **Download links** (`presignGet` without an explicit expiry) are signed as of the start of the current hour, so the 5-second polling of the admin list returns identical URLs and browsers keep their cached thumbnails; explicit expiries are signed exactly.
- **UI:** `AdminView.vue` + `components/MediaCard.vue`: login, tabs with live counts (polls every 5 s while visible), Approve / Hide / Reject / Delete, bulk actions with a confirm, pause switch. Thumbnails are the 1600 px originals for now (smaller thumbnails arrive with Phase 5's processing).

### Phase 4 requirements raised by the owner (venue display)
- A way for the admin to press **Next** on the live display (skip the current photo) and to **Hide the photo currently on screen**, in case a bad one was approved by mistake. Suggested design: the display polls the playlist anyway; add an admin action that bumps a `skip` counter (and Hide already removes the item from the playlist), so no WebSocket is needed.
- The display is where approved photos finally appear; until it exists they are only visible on the admin Approved tab.

### Phase 3b (next): featured media and loop settings
Admin upload of our own photos/videos (`is_featured = 1`, no table, skips moderation, same direct-to-storage flow: factor the verification in `routes/uploads.ts` `complete` into something both can use), pinning an item to show next, a caption, removing featured items, and UI controls for `featuredEveryN` / `photoSeconds`.

### Still to verify (needs real hardware, not possible in the build environment)
- **Phones (still open).** The owner could not scan the QR (shaky camera), so no real phone has been tried yet. The link can simply be typed into the phone's browser: `http://<lan-ip>:5173/t/<table-code>`. The page was verified in desktop Chromium emulating a phone, not on real iOS Safari or Android Chrome. Test: choosing from the gallery and taking a photo/video, HEIC photos on iPhone (should arrive as JPEG), a 10 s video from the camera (iPhone 4K/60 clips can exceed the 30 MB limit; the page explains this, consider raising `LIMITS.maxVideoBytes` if guests hit it), and screen lock mid-upload.
- **RustFS + browser.** `pnpm storage:smoke` now also checks that the real PUT response carries CORS headers (browsers judge uploads by it, not only by the preflight).

Done when: on a real phone, scan-to-uploaded takes under 15 seconds, the object exists in storage, and the `media` row is `pending`. Update this file and stop for review before starting Phase 3.

## Later phases
See the timeline in `docs/PLAN.md` (admin moderation, display loop, video pipeline, hardening, load/chaos testing, Cloudflare deploy, table cards, rehearsal).
