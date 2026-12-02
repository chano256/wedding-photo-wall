#!/usr/bin/env bash
# One-time, idempotent Ubuntu 24.04 LTS server bootstrap for wedding-photo-wall.
#
# Zero-SSH option (recommended):
#   1. Replace REPLACE_WITH_YOUR_DEPLOY_PUBLIC_KEY below with the contents of your
#      deploy SSH public key (e.g. `cat ~/.ssh/wedding_deploy_ed25519.pub`).
#   2. Paste this entire script into DigitalOcean Droplet -> "Add Initialization scripts" (User Data).
#   3. Create the Droplet. Wait ~2 minutes for cloud-init to finish, then trigger GitHub Actions deploy.
#
# Manual one-time option (if the Droplet already exists):
#   DEPLOY_SSH_PUBLIC_KEY="$(cat ~/.ssh/wedding_deploy_ed25519.pub)" sudo -E bash deploy/bootstrap-droplet.sh

set -euo pipefail

DEPLOY_USER="${DEPLOY_USER:-deploy}"
APP_DIR="${APP_DIR:-/opt/wedding-photo-wall}"
SWAP_SIZE_GB="${SWAP_SIZE_GB:-2}"
DEPLOY_SSH_PUBLIC_KEY="${DEPLOY_SSH_PUBLIC_KEY:-REPLACE_WITH_YOUR_DEPLOY_PUBLIC_KEY}"

log() {
  printf '[bootstrap] %s\n' "$*"
}

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "ERROR: bootstrap-droplet.sh must run as root (or via DigitalOcean User Data)." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

log "Updating apt packages and installing baseline tools..."
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  ca-certificates \
  curl \
  fail2ban \
  gnupg \
  jq \
  ufw \
  unattended-upgrades

# --- 1. Swapfile safety net (prevents OOM during concurrent ffmpeg 720p transcodes on 2 GB Droplets) ---
if ! swapon --show | grep -q '/swapfile'; then
  if [[ ! -f /swapfile ]]; then
    log "Creating ${SWAP_SIZE_GB}G swapfile..."
    fallocate -l "${SWAP_SIZE_GB}G" /swapfile || dd if=/dev/zero of=/swapfile bs=1M count="$((SWAP_SIZE_GB * 1024))"
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile
  if ! grep -q '^/swapfile ' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
fi
sysctl -w vm.swappiness=10 >/dev/null
cat >/etc/sysctl.d/99-wedding-swap.conf <<'EOF'
vm.swappiness=10
EOF

# --- 2. Unattended security updates (never auto-reboot during the wedding) ---
cat >/etc/apt/apt.conf.d/51-wedding-unattended <<'EOF'
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
EOF

# --- 3. Docker Engine + Compose plugin ---
if ! command -v docker >/dev/null 2>&1; then
  log "Installing Docker Engine..."
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

# Configure global Docker log rotation so container logs can never exhaust disk space.
mkdir -p /etc/docker
cat >/etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "5"
  },
  "live-restore": true
}
EOF
systemctl reload docker || systemctl restart docker

# --- 4. Dedicated non-root deploy user + application directory ---
if ! id -u "$DEPLOY_USER" >/dev/null 2>&1; then
  log "Creating deploy user '${DEPLOY_USER}'..."
  adduser --disabled-password --gecos "GitHub Actions Deploy" "$DEPLOY_USER"
fi
usermod -aG docker "$DEPLOY_USER"

mkdir -p "$APP_DIR/deploy"
chown -R "${DEPLOY_USER}:${DEPLOY_USER}" "$APP_DIR"

DEPLOY_HOME="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "${DEPLOY_HOME}/.ssh"

if [[ "$DEPLOY_SSH_PUBLIC_KEY" != "REPLACE_WITH_YOUR_DEPLOY_PUBLIC_KEY" && -n "$DEPLOY_SSH_PUBLIC_KEY" ]]; then
  AUTH_KEYS="${DEPLOY_HOME}/.ssh/authorized_keys"
  touch "$AUTH_KEYS"
  if ! grep -qxF "$DEPLOY_SSH_PUBLIC_KEY" "$AUTH_KEYS"; then
    printf '%s\n' "$DEPLOY_SSH_PUBLIC_KEY" >> "$AUTH_KEYS"
  fi
  chmod 600 "$AUTH_KEYS"
  chown "${DEPLOY_USER}:${DEPLOY_USER}" "$AUTH_KEYS"
  log "Installed deploy SSH public key for '${DEPLOY_USER}'."
else
  log "WARNING: DEPLOY_SSH_PUBLIC_KEY was not set; add your public key to ${DEPLOY_HOME}/.ssh/authorized_keys."
fi

# --- 5. SSH hardening (disable password auth, keep key auth) ---
mkdir -p /etc/ssh/sshd_config.d
cat >/etc/ssh/sshd_config.d/99-wedding-hardening.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
PubkeyAuthentication yes
EOF
sshd -t && (systemctl reload ssh || systemctl reload sshd || true)

# --- 6. Firewall (UFW) + fail2ban ---
log "Configuring UFW firewall (22/tcp, 80/tcp, 443/tcp, 443/udp)..."
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

systemctl enable --now fail2ban

log "Bootstrap complete!"
if [[ -f /etc/ssh/ssh_host_ed25519_key.pub ]]; then
  log "Server SSH ed25519 host key (for optional DEPLOY_HOST_KEY secret):"
  cat /etc/ssh/ssh_host_ed25519_key.pub
fi
