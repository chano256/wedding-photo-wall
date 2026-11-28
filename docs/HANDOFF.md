# Handoff: Phase 1 complete, start Phase 2

## Status
**Phase 1 (foundation) is done.** The repo has: pnpm workspaces (`apps/server`, `apps/web`, `packages/shared`), Hono server with config validation, SQLite with a checksummed migration runner and the full initial schema, an S3 storage layer (presign, head, put, delete, ensure bucket + CORS), health endpoints, a static-serving SPA fallback, a Vue app shell with placeholder views, Docker Compose, and a Dockerfile.

### What was verified
- `pnpm typecheck`, `pnpm test` (56 tests) and `pnpm build` pass.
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
2. **`POST /api/uploads/init`**: validate with `uploadInitSchema`; resolve table by code (404 if unknown); reject with 409 when `uploads_paused` is true; identify the device via an anonymous cookie (create if missing); rate-limit per device (about 30 uploads / 10 min, computed from `media` rows; add a generous per-IP ceiling only as a safety net); create a `media` row (`uploading`, ULID id via the `ulid` package, `raw_key` like `raw/<id>.<ext>`); return `{ mediaId, uploadUrl, headers: { 'Content-Type': ... } }`.
3. **`POST /api/uploads/:id/complete`**: only for rows owned by the calling device and in `uploading`; `HEAD` the object (404 -> error); compare size against the cap and against the declared size; on violation delete the object and set `rejected`. Photos -> `pending` (or `approved` if `auto_approve_photos`, setting `approved_at`). Videos -> `processing` and enqueue a `process_video` job (the worker comes in Phase 5, so for now leave a TODO and keep status `processing`).
4. **Upload page** (`UploadView.vue`, mobile first): one file input `accept="image/*,video/*"` (do not force `capture`, so guests can use camera or gallery); photos are resized client-side to `LIMITS.photoMaxEdgePx` and converted to JPEG (this also handles HEIC on iOS Safari); videos are checked with a `<video>` metadata probe for `LIMITS.maxVideoSeconds`; upload via `XMLHttpRequest` for real progress; retry with backoff; clear success state with a one-tap "add another"; friendly errors for paused uploads, too-long videos, and network failure. Multiple files are allowed. No accounts, no typing.
5. **Tests**: API tests with in-memory DB and fake storage (init validation, pause switch, rate limit, ownership, complete state transitions, rejection cleanup). Keep `pnpm check` green.

Done when: on a real phone, scan-to-uploaded takes under 15 seconds, the object exists in storage, and the `media` row is `pending`. Update this file and stop for review before starting Phase 3.

## Later phases
See the timeline in `docs/PLAN.md` (admin moderation, display loop, video pipeline, hardening, load/chaos testing, Cloudflare deploy, table cards, rehearsal).
