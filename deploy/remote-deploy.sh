#!/usr/bin/env bash
# Atomic, locked, self-healing deployment script executed on the Droplet by GitHub Actions.
#
# Required env vars:
#   APP_IMAGE          Full immutable image ref (e.g. ghcr.io/owner/repo:sha-abc1234)
# Optional env vars:
#   EXPECTED_VERSION   Expected `version` field in GET /api/health (e.g. short git SHA)
#   GHCR_USER          Registry username (reads token from stdin when set)
#   APP_DIR            Deployment directory (default: /opt/wedding-photo-wall)
#   HEALTH_TIMEOUT_SEC Max seconds to wait for container readiness (default: 60)

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/wedding-photo-wall}"
HEALTH_TIMEOUT_SEC="${HEALTH_TIMEOUT_SEC:-60}"
APP_IMAGE="${APP_IMAGE:?APP_IMAGE is required}"
EXPECTED_VERSION="${EXPECTED_VERSION:-}"
GHCR_USER="${GHCR_USER:-}"

cd "$APP_DIR"

# Serialize deploys so two workflow runs can never overlap on the same host.
exec 9>"${APP_DIR}/.deploy.lock"
if ! flock -w 120 9; then
  echo "ERROR: Could not acquire deploy lock after 120s." >&2
  exit 1
fi

log() {
  printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"
}

cleanup() {
  if [[ -n "$GHCR_USER" ]]; then
    docker logout ghcr.io >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [[ ! -f .env ]]; then
  echo "ERROR: ${APP_DIR}/.env is missing." >&2
  exit 1
fi
chmod 600 .env

# --- 1. Authenticate to GHCR (ephemeral token via stdin, logged out on EXIT) ---
if [[ -n "$GHCR_USER" ]]; then
  log "Logging into ghcr.io as ${GHCR_USER}..."
  docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null
fi

# --- 2. Record previous image for automatic rollback ---
PREVIOUS_IMAGE=""
APP_CID="$(docker compose ps -q app 2>/dev/null || true)"
if [[ -n "$APP_CID" ]]; then
  PREVIOUS_IMAGE="$(docker inspect --format '{{.Config.Image}}' "$APP_CID" 2>/dev/null || true)"
fi
if [[ -z "$PREVIOUS_IMAGE" && -f .last-known-good-image ]]; then
  PREVIOUS_IMAGE="$(cat .last-known-good-image)"
fi
log "Target image: ${APP_IMAGE} (previous: ${PREVIOUS_IMAGE:-none})"

# --- 3. Pull the exact immutable image before touching running containers ---
log "Pulling ${APP_IMAGE}..."
APP_IMAGE="$APP_IMAGE" docker compose pull --quiet app caddy

# --- 4. Pre-deploy hot SQLite backup (only if app is currently running) ---
if [[ -n "$APP_CID" ]] && [[ "$(docker inspect --format '{{.State.Running}}' "$APP_CID" 2>/dev/null || true)" == "true" ]]; then
  log "Running pre-deploy hot SQLite backup..."
  if ! docker compose exec -T app node dist/db-backup.js; then
    log "WARNING: Pre-deploy backup exited non-zero; continuing with existing scheduled backups."
  fi
fi

# --- 5. Health check helper (verifies SQLite + R2 connectivity + expected version) ---
wait_for_healthy() {
  local want_version="$1"
  local deadline=$((SECONDS + HEALTH_TIMEOUT_SEC))
  local body=""

  while (( SECONDS < deadline )); do
    body="$(docker compose exec -T app node -e "
      fetch('http://127.0.0.1:3000/api/health')
        .then(async (r) => {
          const text = await r.text();
          process.stdout.write(text);
          process.exit(r.ok ? 0 : 1);
        })
        .catch(() => process.exit(1));
    " 2>/dev/null || true)"

    if [[ -n "$body" ]]; then
      local status version
      status="$(printf '%s' "$body" | jq -r '.status // empty' 2>/dev/null || true)"
      version="$(printf '%s' "$body" | jq -r '.version // empty' 2>/dev/null || true)"
      if [[ "$status" == "ok" ]]; then
        if [[ -z "$want_version" || "$version" == "$want_version" ]]; then
          log "Health check passed: ${body}"
          return 0
        fi
        log "Health ok but version='${version}' != expected='${want_version}', retrying..."
      fi
    fi
    sleep 2
  done

  log "Health check FAILED after ${HEALTH_TIMEOUT_SEC}s. Last response: ${body:-<empty>}"
  return 1
}

# --- 6. Start updated stack (never builds on the server) ---
log "Starting updated stack..."
APP_IMAGE="$APP_IMAGE" docker compose up -d --no-build --remove-orphans

if ! wait_for_healthy "$EXPECTED_VERSION"; then
  log "Recent app logs:"
  docker compose logs --tail=100 app || true

  if [[ -n "$PREVIOUS_IMAGE" && "$PREVIOUS_IMAGE" != "$APP_IMAGE" ]]; then
    log "ROLLBACK: Restoring previous image ${PREVIOUS_IMAGE}..."
    APP_IMAGE="$PREVIOUS_IMAGE" docker compose up -d --no-build --remove-orphans
    if wait_for_healthy ""; then
      log "ROLLBACK succeeded: previous release is healthy again."
    else
      log "ROLLBACK WARNING: previous release did not report healthy within ${HEALTH_TIMEOUT_SEC}s."
    fi
  else
    log "No distinct previous image available for automatic rollback."
  fi
  exit 1
fi

# Verify Caddy is also up and running
CADDY_STATE="$(docker inspect --format '{{.State.Status}}' "$(docker compose ps -q caddy)" 2>/dev/null || true)"
if [[ "$CADDY_STATE" != "running" ]]; then
  log "ERROR: caddy container is in state '${CADDY_STATE:-missing}'."
  docker compose logs --tail=50 caddy || true
  exit 1
fi

# --- 7. Persist last-known-good image & clean up old images ---
printf '%s\n' "$APP_IMAGE" > .last-known-good-image
docker image prune -f --filter "until=72h" >/dev/null 2>&1 || true

log "Deployment succeeded! Running containers:"
docker compose ps
