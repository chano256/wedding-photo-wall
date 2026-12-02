#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: launch-display-kiosk.sh [options] <display-url>

Launch Chrome or Chromium in full-screen kiosk mode for the wedding photo wall
with autoplay enabled, crash dialogs suppressed, and an isolated temporary profile.

Options:
  --screen <name>    Append ?screen=<name> (or &screen=<name>) to the URL
  --browser <path>   Explicit Chrome/Chromium binary path
  --print-cmd        Print the launch command without starting the browser
  -h, --help         Show this help message

Examples:
  ./scripts/launch-display-kiosk.sh https://photos.yourwedding.com/display
  ./scripts/launch-display-kiosk.sh --screen main https://photos.yourwedding.com/display
  ./scripts/launch-display-kiosk.sh --print-cmd https://photos.yourwedding.com/display?screen=side
EOF
}

SCREEN_NAME=""
BROWSER_BIN=""
PRINT_CMD=0
DISPLAY_URL=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --screen)
      [[ $# -ge 2 ]] || { echo "Error: --screen requires a value" >&2; exit 2; }
      SCREEN_NAME="$2"
      shift 2
      ;;
    --browser)
      [[ $# -ge 2 ]] || { echo "Error: --browser requires a path" >&2; exit 2; }
      BROWSER_BIN="$2"
      shift 2
      ;;
    --print-cmd)
      PRINT_CMD=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Error: unknown option '$1'" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ -n "$DISPLAY_URL" ]]; then
        echo "Error: unexpected extra argument '$1'" >&2
        usage >&2
        exit 2
      fi
      DISPLAY_URL="$1"
      shift
      ;;
  esac
done

if [[ -z "$DISPLAY_URL" ]]; then
  echo "Error: <display-url> is required" >&2
  usage >&2
  exit 2
fi

if [[ -n "$SCREEN_NAME" && "$DISPLAY_URL" != *"screen="* ]]; then
  if [[ "$DISPLAY_URL" == *"?"* ]]; then
    DISPLAY_URL="${DISPLAY_URL}&screen=${SCREEN_NAME}"
  else
    DISPLAY_URL="${DISPLAY_URL}?screen=${SCREEN_NAME}"
  fi
fi

find_browser() {
  if [[ -n "$BROWSER_BIN" ]]; then
    echo "$BROWSER_BIN"
    return 0
  fi

  local candidates=(
    "google-chrome"
    "google-chrome-stable"
    "chromium"
    "chromium-browser"
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    "/Applications/Chromium.app/Contents/MacOS/Chromium"
  )

  for candidate in "${candidates[@]}"; do
    if command -v "$candidate" >/dev/null 2>&1; then
      command -v "$candidate"
      return 0
    elif [[ -x "$candidate" ]]; then
      echo "$candidate"
      return 0
    fi
  done

  return 1
}

RESOLVED_BROWSER="$(find_browser || true)"
if [[ -z "$RESOLVED_BROWSER" ]]; then
  if [[ "$PRINT_CMD" -eq 1 ]]; then
    RESOLVED_BROWSER="google-chrome"
  else
    echo "Error: could not find Chrome or Chromium. Pass --browser <path>." >&2
    exit 1
  fi
fi

PROFILE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/wedding-display-kiosk.XXXXXX")"
CMD=(
  "$RESOLVED_BROWSER"
  "--kiosk"
  "--autoplay-policy=no-user-gesture-required"
  "--no-first-run"
  "--no-default-browser-check"
  "--noerrdialogs"
  "--disable-infobars"
  "--disable-session-crashed-bubble"
  "--check-for-update-interval=31536000"
  "--user-data-dir=$PROFILE_DIR"
  "$DISPLAY_URL"
)

if [[ "$PRINT_CMD" -eq 1 ]]; then
  rmdir "$PROFILE_DIR" 2>/dev/null || true
  printf '%q ' "${CMD[@]}"
  printf '\n'
  exit 0
fi

cleanup() {
  rm -rf "$PROFILE_DIR"
}
trap cleanup EXIT

exec "${CMD[@]}"
