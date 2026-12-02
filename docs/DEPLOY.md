# Production Deployment Guide (Cloudflare R2 + DigitalOcean + Caddy)

This guide covers deploying the wedding photo wall on a single DigitalOcean Droplet with Caddy terminating HTTPS and Cloudflare R2 storing all media and hot SQLite backups.

## 1. Create the Cloudflare R2 bucket and API token

1. In the Cloudflare dashboard, open **R2 Object Storage** and create a bucket (for example `wedding-photo-wall`).
2. Create an **R2 API Token** with **Object Read & Write** scoped to that bucket. Save:
   - Account ID (shown in the R2 overview URL / S3 API endpoint)
   - Access Key ID (`S3_ACCESS_KEY_ID`)
   - Secret Access Key (`S3_SECRET_ACCESS_KEY`)
3. *(Recommended)* Connect a **Custom Domain** to the R2 bucket (for example `media.yourwedding.com`) so browser uploads and `<img src>` / `<video src>` requests use your domain instead of `*.r2.cloudflarestorage.com`.
4. Configure **CORS Policy** on the R2 bucket using [`deploy/r2-cors.json`](../deploy/r2-cors.json), replacing `https://photos.yourwedding.com` with your exact site origin:
   - `AllowedOrigins`: `["https://photos.yourwedding.com"]`
   - `AllowedMethods`: `["GET", "HEAD", "PUT"]`
   - `AllowedHeaders`: `["Content-Type"]`
   - `ExposeHeaders`: `["ETag"]`

> [!TIP]
> Verify CORS before the reception using `pnpm storage:smoke` (with `.env.prod` loaded). Direct phone uploads fail immediately if `PUT` and `Content-Type` are missing from R2 CORS.

## 2. Provision the DigitalOcean Droplet

1. Create an **Ubuntu 24.04 LTS** Droplet in the region closest to your wedding venue (2 vCPU / 4 GB RAM gives comfortable headroom for concurrent Node requests and 720p `ffmpeg` video transcodes).
2. Install Docker Engine and the Docker Compose plugin:
   ```bash
   curl -fsSL https://get.docker.com | sh
   sudo usermod -aG docker "$USER"
   ```
3. Configure UFW firewall rules so only SSH, HTTP, and HTTPS are reachable:
   ```bash
   sudo ufw allow OpenSSH
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw allow 443/udp
   sudo ufw enable
   ```

## 3. Configure DNS and Cloudflare SSL

1. In Cloudflare DNS, add an **A** record pointing `photos.yourwedding.com` to the Droplet's public IPv4 address.
   - Start with DNS-only (grey cloud) while Caddy obtains its initial Let's Encrypt certificate, or leave Proxied (orange cloud) on **Full (strict)** SSL/TLS mode.
2. In Cloudflare **SSL/TLS → Overview**, set encryption mode to **Full (strict)** so Cloudflare validates Caddy's HTTPS certificate end to end.

## 4. Configure and start the production stack

1. Clone the repository on the Droplet and create `.env.prod` from [`.env.prod.example`](../.env.prod.example):
   ```bash
   cp .env.prod.example .env.prod
   chmod 600 .env.prod
   ```
   Fill in `DOMAIN`, `S3_*`, `ADMIN_PASSCODE`, and `ADMIN_COOKIE_SECRET` (`openssl rand -hex 32`).
   Keep `S3_AUTO_CREATE_BUCKET=false` and `TRUST_PROXY=true`.
2. Start `app` and `caddy`:
   ```bash
   DOMAIN="$(grep '^DOMAIN=' .env.prod | cut -d= -f2)" docker compose -f docker-compose.prod.yml up -d --build
   ```
3. Verify the stack is healthy:
   ```bash
   docker compose -f docker-compose.prod.yml ps
   curl -fsS https://photos.yourwedding.com/api/health
   ```
4. Seed the seating tables (use the same `--base-url` your printed QR cards point to):
   ```bash
   docker compose -f docker-compose.prod.yml exec app node dist/seed-tables.js --count 25 --base-url https://photos.yourwedding.com
   ```

## 5. Pre-wedding verification checklist

- Run storage smoke test against your R2 bucket (from a machine or container with `.env.prod` exported):
  ```bash
  set -a && source .env.prod && set +a
  pnpm storage:smoke
  ```
- From a real iPhone and Android phone on cellular data (not Wi-Fi):
  - Scan a table QR code -> upload one photo and one short video (< 10s).
  - Open `/admin`, sign in with `ADMIN_PASSCODE`, approve both items.
  - Open `/display` on the venue laptop/projector browser and confirm photo rotation and H.264 video playback.
- Confirm automated SQLite backups are running locally inside `/data/backups` and uploading to `DB_BACKUP_S3_PREFIX` in R2:
  ```bash
  docker compose -f docker-compose.prod.yml exec app node dist/db-backup.js
  ```

## 6. Post-wedding full export and shutdown

After the reception, download all kept media originals, JSON/CSV metadata manifests, and a consistent SQLite snapshot before tearing down the Droplet:

```bash
# Export inside the app container to /data/export, then copy off the server (or run locally with R2 env vars):
docker compose -f docker-compose.prod.yml exec app node dist/export-media.js --out /data/export --status kept --include-derivatives
docker compose -f docker-compose.prod.yml cp app:/data/export ./wedding-export-backup
```

Or run directly from your laptop once you have pulled `/data/wedding.db` and loaded your R2 credentials:

```bash
pnpm media:export --out ./wedding-export --status kept --include-derivatives
```

Options:
- `--status kept` *(default)*: exports `approved`, `hidden`, and `pending` uploads (everything not rejected).
- `--status approved`: exports only items approved for the display wall.
- `--status all`: exports every row in `media` (including `rejected`, `uploading`, and `processing`).
- `--include-derivatives`: also downloads transcoded `web/` and `thumbs/` files alongside `originals/`.
- `--overwrite`: re-downloads files even if they already exist in the output folder (by default exports resume and skip existing non-empty files).
- `--no-db`: skips writing `wedding.db`.

Once `./wedding-export-backup` is safely backed up in two places, stop the Droplet (`docker compose -f docker-compose.prod.yml down`) and keep or archive the R2 bucket at your leisure.
