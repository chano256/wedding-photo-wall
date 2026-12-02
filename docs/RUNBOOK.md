# Wedding Photo Wall — Day-Of One-Page Runbook

> **Golden Rule:** Allan touches **nothing** on wedding day. **Admin Helper** owns `/admin`; **Screen Helper** owns the projector/TV and router. Official photographer remains our backup for everything.

---

## Quick Reference *(fill in before printing)*

| Item | Value |
|---|---|
| Public / Upload Domain | `https://` |
| Admin Page & Passcode | `https://________________/admin` &middot; Passcode: `________________` |
| Display URL(s) | `https://________________/display?screen=main` |
| Venue Router Wi-Fi / PW | SSID: `________________` &middot; Password: `________________` |
| Router / Backup SIM | Carrier 1: `________` &middot; Backup SIM location: `________________` |
| Helpers (Phone #) | Admin: `________________` &middot; Screen: `________________` |

---

## 1. Screen Helper Setup (Arrive Early — 15 Min Check)

1. Plug display laptop into **AC power** (turn **off** screen sleep, OS sleep, screensavers, and OS updates).
2. Connect projector/TV HDMI cable (set to **1920x1080**, keep **spare HDMI cable** in laptop bag).
3. Launch Chrome kiosk mode:
   - Linux / macOS: `./scripts/launch-display-kiosk.sh --screen main https://<domain>/display`
   - Windows Chrome shortcut: `chrome.exe --kiosk --autoplay-policy=no-user-gesture-required --noerrdialogs --disable-infobars --disable-session-crashed-bubble "https://<domain>/display?screen=main"`
4. Confirm featured photos/videos are already looping smoothly before guests arrive. **Do not exit fullscreen** unless troubleshooting.

---

## 2. Admin Helper Routine (During Reception)

- Open `/admin` on your phone/tablet (keeps you logged in for 12 hours).
- Check the **Pending** tab every few minutes:
  - Tap **Approve** for good guest photos & clips (appears on screen within ~5–10 seconds).
  - Tap **Hide** if anything blurry, duplicate, or off-tone appears (**nothing is deleted** — hidden items stay safely backed up for Allan & Valine later).
  - Tap **Pin** on approved VIP/speech moments to jump them to the front of the screen queue.
  - Tap **Pause uploads** only in an emergency (for example abuse or network saturation).
- **Screens panel:** If something on the live display needs changing immediately, tap **Next** or **Hide** directly from `/admin` instead of walking to the laptop.
- **Tables & QR codes panel:** If a table loses its printed card, tap **Show QR** so guests can scan right off your screen (or tap **Print** for a fresh card). If the venue adds an extra table, enter the count and tap **Create tables**, then rename it. *(Note: **Featured media**, **Tables**, **Moderators**, and **Settings** are restricted to the couple login.)*

---

## 3. Emergency Troubleshooting

| What Happened | Immediate Action |
|---|---|
| **Display screen is black or frozen** | 1. Check laptop power + HDMI plug. 2. Press `Ctrl+R` (Windows/Linux) or `Cmd+R` (Mac) to reload Chrome. 3. If still stuck, press `Alt+F4` / `Cmd+Q` and re-run the kiosk command above. |
| **Venue router internet drops** | **Do not close Chrome!** The display keeps looping cached photos/videos automatically. Restart router; if no signal returns in 3 minutes, insert the **backup SIM**. |
| **Guests say upload failed** | 1. Confirm **Pause uploads** is OFF in `/admin`. 2. Tell guest: upload **1 file at a time**, videos **max 10 seconds / 50 MB**, and wait on confirmation screen. 3. Have guest switch between venue Wi-Fi and mobile data. |
| **Videos slow to show in Pending** | Normal under a burst — the server transcodes **1 video at a time** (~15–45s each). Photos still enter Pending immediately. |
| **Table lost QR card / extra table added** | In `/admin` → **Tables & QR codes**: tap **Show QR** so guests can scan off the admin screen (or **Create tables** to add a new table and rename it). |
| **Whole site unreachable** | Leave cached `/display` loop running (or open local folder of featured photos fullscreen as fallback). The official photographer still captures the night. |
