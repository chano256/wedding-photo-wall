# Production Deploy, Table QR Cards, Rehearsal & Export

Everything needed to deploy with Cloudflare R2 + DigitalOcean + Caddy (`docker-compose.yml`), print table QR cards, run the 3-week rehearsal, and export everything after the wedding.

---

## 1. Cloudflare R2 & Domain Setup

1. Create a private R2 bucket (for example `wedding-photo-wall`) and an **Object Read & Write** API token (`S3_ACCESS_KEY`, `S3_SECRET_KEY`).
2. *(Recommended)* Connect a Custom Domain to the bucket (for example `media.yourwedding.com`) for `S3_PUBLIC_ENDPOINT`.
3. Apply the CORS rule from [`deploy/r2-cors.json`](../deploy/r2-cors.json) replacing `https://photos.yourwedding.com` with your production origin (`GET`, `HEAD`, `PUT`, allowed header `Content-Type`, exposed header `ETag`).
4. In Cloudflare DNS, add an **A** record pointing your domain to the Droplet IP and set **SSL/TLS → Overview** to **Full (strict)**.

---

## 2. DigitalOcean Droplet & Start

> [!NOTE]
> A 2 vCPU / 2–4 GB temporary Droplet for wedding week (~\$4–6 total, hourly billing) gives safe RAM/CPU headroom for Caddy + Node + `ffmpeg` 720p transcodes.

1. On Ubuntu 24.04 LTS, install Docker (`curl -fsSL https://get.docker.com | sh`) and open firewall ports:
   ```bash
   sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 443/udp && sudo ufw enable
   ```
2. Clone the repo and create `.env` from [`.env.example`](../.env.example):
   ```bash
   cp .env.example .env && chmod 600 .env
   ```
   Update `.env` for production:
   - `DOMAIN=photos.yourwedding.com`
   - `S3_ENDPOINT=https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com`
   - `S3_PUBLIC_ENDPOINT=https://media.yourwedding.com` (remove `S3_PUBLIC_PORT`)
   - `S3_REGION=auto`, `S3_BUCKET=...`, `S3_ACCESS_KEY=...`, `S3_SECRET_KEY=...`
   - `S3_AUTO_CREATE_BUCKET=false`, `S3_CORS_ORIGINS=https://photos.yourwedding.com`
   - `ADMIN_PASSCODE=...`, `FEATURED_PASSCODE=...`, `ADMIN_SESSION_SECRET=...` (`openssl rand -hex 32`)
   - `TRUST_PROXY=true`, `BACKUP_UPLOAD_TO_S3=true`, optional `SENTRY_DSN`
3. Build and start (`docker-compose.yml` defaults to production with Caddy HTTPS):
   ```bash
   docker compose up -d --build
   docker compose ps
   curl -fsS https://photos.yourwedding.com/api/health
   ```
4. Seed final seating tables (idempotent — safe to re-run to add tables):
   ```bash
   docker compose exec app node dist/seed-tables.js --count 25 --extra "Head Table" --base-url https://photos.yourwedding.com
   ```
5. Verify R2 upload/CORS and database backups:
   ```bash
   set -a && source .env && set +a && pnpm storage:smoke
   docker compose exec app node dist/db-backup.js
   ```

---

## 3. Printable Table QR Cards & Venue Test

1. Generate printable HTML cards (`4up` / `2up` / `1up`, `a4` / `letter`, optional venue Wi-Fi QR) and vector SVGs:
   ```bash
   pnpm qr:cards \
     --base-url https://photos.yourwedding.com \
     --wifi-ssid "VenueWiFi" --wifi-password "celebrate" \
     --layout 4up --paper a4 --out ./qr-cards.html --svg-dir ./qr-svgs
   ```
   From a production container without local Node:
   ```bash
   docker compose exec app node dist/generate-qr-cards.js --base-url https://photos.yourwedding.com --wifi-ssid "VenueWiFi" --wifi-password "celebrate" --out /data/qr-cards.html
   docker compose cp app:/data/qr-cards.html ./qr-cards.html
   ```
2. Open `qr-cards.html` in Chrome, print 1 test sheet at **100% / Actual size** on **matte cardstock (250–300 gsm)**, and verify scanning on an iPhone and Android phone before printing all tables.
3. At the venue:
   - Place the 4G/5G router high in the room (`>= 5` Mbps upload, 10–20 GB data bundle + activated backup SIM).
   - Connect display laptop to AC power + 1080p HDMI (spare cable in bag, OS sleep & auto-updates off) and launch Chrome kiosk:
     ```bash
     ./scripts/launch-display-kiosk.sh --screen main https://photos.yourwedding.com/display
     ```
   - Test scanning a card -> upload photo + `< 10s` video -> approve in `/admin` -> verify `/display` playback -> unplug internet for 2–5 minutes to confirm cached loop resilience.

---

## 4. Dress Rehearsal & Feature Freeze (3 Weeks Before Wedding)

Run one full dry run using **only** [`docs/RUNBOOK.md`](RUNBOOK.md) with your two helpers (Admin Helper + Screen Helper, Allan hands-off):

- [ ] Upload **30–60 curated featured photos/videos** in `/admin` so the screen is populated before guests arrive.
- [ ] Print 2 copies of [`docs/RUNBOOK.md`](RUNBOOK.md) with URLs, passcode, Wi-Fi, and helper phone numbers filled in.
- [ ] Test 2–4 phones uploading photos + `< 10s` iPhone HEVC video + intentional `> 10s` rejection.
- [ ] Admin Helper verifies Approve, Hide, Pin, Pause/Resume uploads, and loop cadence settings.
- [ ] Screen Helper verifies kiosk launch, multi-screen `/admin` Next/Hide controls, and 5-minute network disconnect recovery.
- [ ] Verify backup (`dist/db-backup.js`) and rehearsal export (`pnpm media:export --out ./rehearsal-export --status kept --include-derivatives`).
- [ ] **Feature freeze:** record git SHA and stop changing features/URLs (`Commit: ____________`, `Date: ________`).

---

## 5. Post-Wedding Full Export & Shutdown

Leave uploads open a few days if desired, toggle **Pause uploads** in `/admin`, then export everything from your laptop (do not write large exports onto a small Droplet disk):

```bash
# 1. Copy wedding.db off the server (or run export inside a machine with R2 creds & plenty of disk)
docker compose cp app:/data/wedding.db ./data/wedding.db
# 2. Download kept originals (approved + hidden + pending), derivatives, JSON/CSV manifests, and wedding.db
pnpm media:export --out ./wedding-export --status kept --include-derivatives
```

Verify `./wedding-export/originals/`, `manifest.json`, `manifest.csv`, and `wedding.db`, back up to two locations, then run `docker compose down` on the Droplet.
