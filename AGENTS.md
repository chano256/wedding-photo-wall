# Instructions for AI coding agents

Project: QR-powered live photo/video wall for a wedding reception (about 200 guests, one night).
Read `docs/PLAN.md` (scope and decisions) and `docs/HANDOFF.md` (current status, gotchas, next tasks) before changing anything.

## Commands
- `pnpm install` then `pnpm check` (typecheck + tests + build). Run `pnpm check` before declaring any task done.
- `docker compose up storage` + `pnpm dev`: local storage, server on :3000, web on :5173.
- `pnpm storage:smoke`: end-to-end check of the configured S3 backend.
- `pnpm lan-ip`: LAN address for testing on a real phone.

## Architecture rules (do not change without asking the owner)
- TypeScript everywhere. Hono server, Vue 3 + Vite + Tailwind web, SQLite (better-sqlite3, plain SQL migrations), S3-compatible storage.
- Uploads go **browser -> storage via presigned URL**. The server never proxies file bytes.
- **Never trust the client.** Re-validate size, type, duration server-side after upload.
- No WebSockets, no Redis, no extra services. The display polls.
- Presigned URLs must be signed against `S3_PUBLIC_ENDPOINT` (see HANDOFF gotchas).
- Do not rate-limit by IP alone: all guests share one router IP. Limit per device (cookie).
- Migrations are forward-only. Never edit an applied migration; add `NNN_name.sql`. Keep `DEFAULT_SETTINGS` in `@wedding/shared` in sync with seeded settings (a test enforces this).
- Shared contracts (limits, schemas, enums) live in `packages/shared`; import them instead of redefining.
- Keep dependencies minimal. The system must be boring and reliable on the night.

## Conventions
- Strict TypeScript, `zod` for all external input, structured logs via the injected `pino` logger (no `console.log` in server code except CLI scripts).
- Add tests with every feature. Server tests live in `apps/server/test` and use in-memory SQLite and fake storage.
- Small, focused commits. Update `docs/HANDOFF.md` status when a phase finishes.
