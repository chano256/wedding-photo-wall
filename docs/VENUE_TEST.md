# Table QR Cards, Printing & Venue Test Guide

Use this checklist before the wedding to generate and print final table QR cards, verify the venue router/SIM connection, and confirm the display machine plays smoothly on site.

## 1. Seed final seating tables

Run this against your **live** database after your final HTTPS domain is set (or run inside the production container). Re-running `--count` later only adds new tables and never changes existing table codes.

```bash
pnpm seed:tables \
  --count 25 \
  --extra "Head Table" \
  --base-url https://photos.yourwedding.com
```

Inside the production Docker Compose stack:

```bash
docker compose -f docker-compose.prod.yml exec app \
  node dist/seed-tables.js --count 25 --extra "Head Table" --base-url https://photos.yourwedding.com
```

## 2. Generate printable table QR cards (HTML + SVGs)

Generate a multi-page printable sheet (4 cards per A4 page with cut lines, table label, QR code, short fallback URL/code, and optional venue Wi-Fi QR):

```bash
pnpm qr:cards \
  --base-url https://photos.yourwedding.com \
  --wifi-ssid "AllanAndValine" \
  --wifi-password "celebrate" \
  --layout 4up \
  --paper a4 \
  --out ./qr-cards.html \
  --svg-dir ./qr-svgs
```

Helpful variations:
- Larger cards for standees (`2up` or `1up`): `--layout 2up` or `--layout 1up`
- US Letter paper: `--paper letter`
- Reprint one damaged/new table card only: `--only "Table 12"`
- Custom print studio layout (Canva/Figma/InDesign): import the vector `.svg` files created in `./qr-svgs` (`Table_1_<code>.svg`, `wifi.svg`)
- Production container export:
  ```bash
  docker compose -f docker-compose.prod.yml exec app \
    node dist/generate-qr-cards.js --base-url https://photos.yourwedding.com --wifi-ssid "AllanAndValine" --wifi-password "celebrate" --out /data/qr-cards.html
  docker compose -f docker-compose.prod.yml cp app:/data/qr-cards.html ./qr-cards.html
  ```

## 3. Printing & physical scan checks

- Open `./qr-cards.html` in Chrome and click **Print / Save as PDF**:
  - Set scale to **100% / Actual size** (never "Fit to printable area" if doing a 1-to-1 card template check).
  - Print on **matte cardstock (250–300 gsm)** rather than glossy paper so overhead venue spotlights do not wash out phone camera scans.
- Print **1 test sheet first** before printing all tables:
  - Test scanning **both** QR codes (Venue Wi-Fi + Table upload link) from sitting distance in dim light.
  - Verify on at least **one iPhone (iOS Camera)** and **one lower-end Android phone**.

## 4. Venue 4G/5G router & SIM checklist

- Position the 4G/5G router high and clear of kitchen walls/metal pillars near the reception area.
- Confirm **>= 5 Mbps upload speed** during an afternoon/evening visit (around reception hour if possible) on the primary SIM.
- Load **10–20 GB** data on the primary SIM and keep an **activated backup SIM** from a second carrier in the router kit; test swapping SIMs once so you know how long reconnection takes.
- Confirm guests on venue Wi-Fi can reach both `https://photos.yourwedding.com` and your R2 upload endpoint (`pnpm storage:smoke` or real upload test).

## 5. Display machine & screen setup

On the venue display laptop/mini-PC:
- Plug into AC power and turn **display sleep**, **OS sleep**, **screensaver**, **notifications**, and **automatic OS restarts/updates** off.
- Pack a **spare HDMI / USB-C display cable** and tape down power/display cables at the table.
- Match projector/TV output to **1920x1080 (1080p) landscape**, Extended display if running multiple monitors, or Mirrored cleanly without black bars.
- Launch Chrome in kiosk mode using [`scripts/launch-display-kiosk.sh`](../scripts/launch-display-kiosk.sh) (Linux / macOS):
  ```bash
  ./scripts/launch-display-kiosk.sh --screen main https://photos.yourwedding.com/display
  ```
  *(On Windows PowerShell / shortcut, launch Chrome with `--kiosk --autoplay-policy=no-user-gesture-required --noerrdialogs --disable-infobars --disable-session-crashed-bubble "https://photos.yourwedding.com/display?screen=main"`.)*
- If running multiple screens (for example main projector + lobby TV), give each browser its own `?screen=main`, `?screen=side` query param so `/admin` reports them individually.

## 6. On-site venue verification test

Run this exact 10-minute walkthrough at the venue:
1. Scan a printed card's **Wi-Fi QR** (if printed) -> confirm phone joins the router Wi-Fi.
2. Scan the printed **Table QR** -> upload **1 photo** and **1 short iPhone/Android video (< 10s)**.
3. Sign into `/admin` -> confirm both appear cleanly in **Pending**, then tap **Approve**.
4. Confirm both appear on `/display` (photo holds cleanly, transcoded H.264 video plays smoothly).
5. Unplug the router internet cable (or toggle airplane mode on the display machine) for **2–5 minutes** -> confirm `/display` continues looping cached items without freezing or showing a blank screen, then reconnect and confirm polling resumes.
6. Tap **Hide** on one test item in `/admin` -> confirm it disappears from `/display` on the next poll cycle.
