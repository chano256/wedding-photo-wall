# Production Deploy, GitHub CI/CD, Cloudflare Setup, QR Cards & Export

Zero-SSH production architecture: **GitHub Actions (CI + GHCR + CD)** → **DigitalOcean Droplet (Caddy + Docker)** + **Cloudflare (DNS + SSL + R2 private object storage)**.

Once one-time setup is done, **every push to `main`** runs the full verification pipeline (typecheck, 350+ unit/API/web tests, real-process chaos suite, real RustFS + Chromium + FFmpeg E2E), publishes an immutable SHA-tagged image to GHCR, takes a hot SQLite backup on the Droplet, deploys the new container, verifies `/api/health` + deployed commit SHA, and **automatically rolls back** if anything fails — with zero SSH.

---

## 1. Cloudflare Setup (Exact Checklist)

### 1a. R2 Private Bucket & API Token
1. In Cloudflare Dashboard → **R2 Object Storage** → **Create bucket**:
   - Name: e.g. `wedding-photo-wall`
   - Leave **Public Access disabled** (the bucket stays strictly private; uploads use presigned `PUT` URLs and display/admin views use expiring presigned `GET` URLs).
2. Note your **Cloudflare Account ID** (shown on the R2 Overview page). Your S3 API endpoint is:
   ```text
   https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com
   ```
   > [!IMPORTANT]
   > Set **both** `S3_ENDPOINT` and `S3_PUBLIC_ENDPOINT` to `https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com` (with `S3_REGION=auto` and `S3_FORCE_PATH_STYLE=true`). Do **not** use an R2 Custom Domain (`media.yourwedding.com`) for `S3_PUBLIC_ENDPOINT` — R2 Custom Domains only serve public GETs and reject SigV4 presigned `PUT` uploads.
3. Under **R2 → Manage R2 API Tokens → Create API token**:
   - Permissions: **Object Read & Write**
   - Specify bucket: select only your `wedding-photo-wall` bucket
   - Save the **Access Key ID** (`S3_ACCESS_KEY`) and **Secret Access Key** (`S3_SECRET_KEY`).
4. In your bucket → **Settings → CORS Policy**, paste [`deploy/r2-cors.json`](../deploy/r2-cors.json) and replace `https://photos.yourwedding.com` with your exact production origin (`AllowedMethods`: `GET`, `HEAD`, `PUT`; `AllowedHeaders`: `Content-Type`; `ExposeHeaders`: `ETag`).

### 1b. Domain DNS & SSL/TLS
1. In Cloudflare **DNS → Records**, add an **A** record:
   - Name: `photos` (for `photos.yourwedding.com`) or `@` (for root domain)
   - IPv4 address: your DigitalOcean Droplet IP
   - Proxy status: **Proxied** (orange cloud)
2. In **SSL/TLS → Overview**, set encryption mode to **Full (strict)** (Caddy automatically provisions and renews a valid Let's Encrypt certificate on the Droplet).
3. In **SSL/TLS → Edge Certificates**, enable **Always Use HTTPS** and **Automatic HTTPS Rewrites**.
4. **WAF / Rate Limiting note:** Do **not** add aggressive per-IP rate limiting in Cloudflare WAF — up to 200 guests share one venue 4G/5G router IP. The app already enforces fair per-device cookie limits (`4` uploads / `10` min), a generous per-IP ceiling (`300/min` via `CF-Connecting-IP` with `TRUST_PROXY=true`), and a global ceiling (`600/min`).

---

## 2. One-Time DigitalOcean Droplet Bootstrap (Zero SSH)

> [!NOTE]
> A **2 vCPU / 2–4 GB** Ubuntu 24.04 LTS Droplet for wedding week (~\$4–6 total, hourly billing) gives safe RAM/CPU headroom for Caddy + Node + `ffmpeg` 720p transcodes.

1. **Generate a dedicated deploy SSH keypair** on your laptop (no passphrase, used only by GitHub Actions):
   ```bash
   ssh-keygen -t ed25519 -C "github-actions-wedding-deploy" -f ~/.ssh/wedding_deploy_ed25519 -N ""
   cat ~/.ssh/wedding_deploy_ed25519.pub   # public key -> goes into bootstrap script
   cat ~/.ssh/wedding_deploy_ed25519       # private key -> goes into GitHub Secret DEPLOY_SSH_KEY
   ```
2. **Create the Ubuntu 24.04 LTS Droplet in DigitalOcean**:
   - Expand **Add Initialization scripts (User Data)**.
   - Copy the contents of [`deploy/bootstrap-droplet.sh`](../deploy/bootstrap-droplet.sh), replace `REPLACE_WITH_YOUR_DEPLOY_PUBLIC_KEY` with your `wedding_deploy_ed25519.pub` line, and paste it into User Data.
   - Create the Droplet and wait ~2 minutes for cloud-init to finish.
   - *(If you already have a Droplet, run once over SSH: `DEPLOY_SSH_PUBLIC_KEY="$(cat ~/.ssh/wedding_deploy_ed25519.pub)" sudo -E bash deploy/bootstrap-droplet.sh`.)*
3. What `bootstrap-droplet.sh` sets up automatically (idempotent):
   - 2 GB swapfile (`vm.swappiness=10`) as an OOM safety net during concurrent `ffmpeg` transcodes
   - Docker Engine + Compose plugin with `json-file` log rotation (`10m × 5`) so logs can never fill the disk
   - UFW firewall (`22/tcp`, `80/tcp`, `443/tcp`, `443/udp`), `fail2ban`, SSH password auth disabled, unattended security patches with **auto-reboot disabled**
   - Dedicated non-root `deploy` user in the `docker` group owning `/opt/wedding-photo-wall`
4. *(Recommended)* Grab the server's SSH host key from your laptop so GitHub Actions pins it against MITM:
   ```bash
   ssh-keyscan -t ed25519 <DROPLET_IP> | awk '{print $2, $3}'
   ```
   Save that output for the optional `DEPLOY_HOST_KEY` secret below.

---

## 3. GitHub Configuration (Exact Checklist)

### 3a. Create the `production` Environment
Go to **GitHub Repo → Settings → Environments → New environment** and name it **`production`**.

Add the following **Environment Secrets** (`Settings → Environments → production → Environment secrets`):

| Secret | Required | Example / How to generate |
|---|---|---|
| `DEPLOY_HOST` | Yes | Droplet IPv4 address (e.g. `164.92.x.x`) |
| `DEPLOY_SSH_KEY` | Yes | Full private key contents of `~/.ssh/wedding_deploy_ed25519` |
| `DEPLOY_HOST_KEY` | Recommended | Output of `ssh-keyscan -t ed25519 <DROPLET_IP> \| awk '{print $2, $3}'` (e.g. `ssh-ed25519 AAAA...`) |
| `S3_ACCESS_KEY` | Yes | Cloudflare R2 Access Key ID |
| `S3_SECRET_KEY` | Yes | Cloudflare R2 Secret Access Key |
| `ADMIN_PASSCODE` | Yes | Moderation login passcode (**at least 12 characters**) |
| `ADMIN_SESSION_SECRET` | Yes | `openssl rand -hex 32` (keeps admin sessions valid across restarts) |
| `FEATURED_PASSCODE` | Optional | Separate passcode required to upload curated featured media |
| `SENTRY_DSN` | Optional | Sentry project DSN (`https://<key>@<host>/<projectId>`) |

Add the following **Environment Variables** (`Settings → Environments → production → Environment variables`):

| Variable | Required | Example / Default |
|---|---|---|
| `DEPLOY_ENABLED` | Yes (to go live) | Set to `true` when Cloudflare + Droplet are ready (leaving it unset/false keeps CI green without attempting SSH) |
| `DOMAIN` | Yes | `photos.yourwedding.com` (no `https://`) |
| `S3_ENDPOINT` | Yes | `https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `S3_PUBLIC_ENDPOINT` | Yes | `https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `S3_BUCKET` | Yes | `wedding-photo-wall` |
| `S3_REGION` | Optional | `auto` (default) |
| `S3_FORCE_PATH_STYLE` | Optional | `true` (default) |
| `DEPLOY_USER` | Optional | `deploy` (default) |
| `DEPLOY_PORT` | Optional | `22` (default) |
| `UPLOAD_MAX_PER_DEVICE` | Optional | `4` (default) |
| `UPLOAD_WINDOW_MINUTES` | Optional | `10` (default) |
| `BACKUP_INTERVAL_MINUTES` | Optional | `5` (default) |
| `BACKUP_RETENTION_COUNT` | Optional | `12` (default) |
| `APP_MEM_LIMIT` | Optional | `1536M` (default for 2 GB Droplet; set `768M` if testing on a 1 GB \$6 Droplet) |
| `LOG_LEVEL` | Optional | `info` (default) |
| `SENTRY_ENVIRONMENT` | Optional | `production` (default) |

### 3b. Repository Permissions & Branch Protection
1. **Settings → Actions → General → Workflow permissions**:
   - Select **Read repository contents and packages permissions** (each workflow explicitly requests only the permissions it needs; `ci.yml`'s `publish` job requests `packages: write` to push to GHCR using the built-in `GITHUB_TOKEN`).
2. **Settings → Branches → Add branch protection rule** for `main`:
   - Enable **Require a pull request before merging** (optional for solo dev, recommended before feature freeze)
   - Enable **Require status checks to pass before merging** and select:
     - `Typecheck, Unit, Chaos & Config`
     - `Docker Build Verify`
     - `End-to-End (RustFS + Chromium + FFmpeg)`
3. **First deployment:**
   - Once all secrets/variables above are set and `DEPLOY_ENABLED=true`, push to `main` (or go to **Actions → Deploy Production → Run workflow** with `image_tag: latest`).
   - Open `https://photos.yourwedding.com/api/health` to confirm `status: "ok"` and your commit SHA in `version`.
   - Open `https://photos.yourwedding.com/admin` → **Tables & QR codes** → create your seating tables.

---

## 4. Day-to-Day Deploys, Config Changes & 1-Click Rollback (Zero SSH)

- **Normal code change:** Push or merge to `main`.
  1. `.github/workflows/ci.yml` runs `Typecheck, Unit, Chaos & Config`, `Docker Build Verify`, and `End-to-End (RustFS + Chromium + FFmpeg)`.
  2. When all three pass on `main`, `Publish Immutable Image (GHCR)` pushes `ghcr.io/<owner>/<repo>:sha-<7chars>` and `:latest` with `APP_VERSION=<7chars>`.
  3. `.github/workflows/deploy.yml` automatically triggers, syncs `docker-compose.yml`, `deploy/Caddyfile`, `deploy/remote-deploy.sh`, and a freshly rendered `.env`, triggers a pre-deploy hot SQLite `.backup`, pulls the immutable image, verifies `/api/health` + exact `version` SHA, and verifies the public HTTPS URL.
  4. If the new container fails health checks within 60s, `remote-deploy.sh` prints the container logs, **automatically rolls back** to `.last-known-good-image`, and fails the GitHub Actions run.
- **Changing `.env` settings (e.g. rotating `ADMIN_PASSCODE` or tuning `UPLOAD_MAX_PER_DEVICE`):**
  - Edit the secret/variable in **GitHub → Settings → Environments → production**, then run **Actions → Deploy Production → Run workflow** (`image_tag: latest`). Zero SSH needed.
- **1-click rollback to any previous release:**
  - Go to **Actions → Deploy Production → Run workflow**, enter the previous `sha-<7chars>` tag (visible in every past CI run summary and under **Packages**), and click **Run workflow**.

---

## 5. Printable Table QR Cards & Venue Test

1. Open `https://photos.yourwedding.com/admin` → **Tables & QR codes**:
   - Choose paper size (`A4` / `US Letter`), layout (`4-up` / `2-up` / `1-up`), optional card title/subtitle, and optional Venue Wi-Fi QR details.
   - Click **Print all QR cards** (or **Print** on a single table, or **Show QR** → **Download SVG** for Canva/print shops). The cards automatically use your live site URL.
2. Print 1 test sheet from Chrome at **100% / Actual size** on **matte cardstock (250–300 gsm)**, and verify scanning on an iPhone and Android phone before printing all tables.
3. At the venue:
   - Place the 4G/5G router high in the room (`>= 5` Mbps upload, 10–20 GB data bundle + activated backup SIM).
   - Connect display laptop to AC power + 1080p HDMI (spare cable in bag, OS sleep & auto-updates off) and launch Chrome kiosk:
     ```bash
     ./scripts/launch-display-kiosk.sh --screen main https://photos.yourwedding.com/display
     ```
   - Test scanning a card → upload photo + `< 10s` video → approve in `/admin` → verify `/display` playback → unplug internet for 2–5 minutes to confirm cached loop resilience.

---

## 6. Dress Rehearsal & Feature Freeze (3 Weeks Before Wedding)

Run one full dry run using **only** [`docs/RUNBOOK.md`](RUNBOOK.md) with your two helpers (Admin Helper + Screen Helper, Allan hands-off):

- [ ] Upload **30–60 curated featured photos/videos** in `/admin` so the screen is populated before guests arrive.
- [ ] Print 2 copies of [`docs/RUNBOOK.md`](RUNBOOK.md) with URLs, passcode, Wi-Fi, and helper phone numbers filled in.
- [ ] Test 2–4 phones uploading photos + `< 10s` iPhone HEVC video + intentional `> 10s` rejection.
- [ ] Admin Helper verifies Approve, Hide, Pin, Pause/Resume uploads, and loop cadence settings.
- [ ] Screen Helper verifies kiosk launch, multi-screen `/admin` Next/Hide controls, and 5-minute network disconnect recovery.
- [ ] Verify S3 SQLite backups exist under `backups/latest.db` in R2 and test rehearsal export (`pnpm media:export --out ./rehearsal-export --status kept --include-derivatives`).
- [ ] **Feature freeze:** record git SHA and stop changing features/URLs (`Commit: ____________`, `Date: ________`).

---

## 7. Post-Wedding Full Export & Shutdown

Leave uploads open a few days if desired, toggle **Pause uploads** in `/admin`, then export everything from your laptop (do not write large exports onto a small Droplet disk):

```bash
# 1. Pull the latest SQLite backup from R2 (or copy from the server: scp deploy@<DROPLET_IP>:... / docker compose cp)
# 2. Download kept originals (approved + hidden + pending), derivatives, offline index.html gallery, JSON/CSV manifests, and wedding.db
pnpm media:export --out ./wedding-export --status kept --include-derivatives
```

Verify `./wedding-export/index.html`, `originals/`, `manifest.json`, `manifest.csv`, and `wedding.db`, back up to two locations, then destroy the temporary Droplet and R2 bucket once verified.
