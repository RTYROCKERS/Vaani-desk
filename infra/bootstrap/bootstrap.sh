#!/usr/bin/env bash
# Idempotent host bootstrap for the Vaani EC2 boxes (Ubuntu 22.04/24.04). Safe to re-run on every deploy.
#   sudo bash bootstrap.sh backend <deploy-user>
#   sudo bash bootstrap.sh ai      <deploy-user> <backend-private-ip>
# Does: Docker Engine + compose plugin (Docker apt repo), log rotation, 2 GB swapfile, ufw defaults,
# unattended security upgrades, /opt/vaani layout. Prints no secrets (it never sees any).
set -euo pipefail

ROLE="${1:?role: backend|ai}"
DEPLOY_USER="${2:?deploy user (e.g. ubuntu)}"
BACKEND_PRIVATE_IP="${3:-}"
[ "$(id -u)" -eq 0 ] || { echo "run with sudo" >&2; exit 1; }
case "$ROLE" in backend|ai) ;; *) echo "unknown role $ROLE" >&2; exit 1;; esac
id "$DEPLOY_USER" >/dev/null
export DEBIAN_FRONTEND=noninteractive
log() { echo "[bootstrap:$ROLE] $*"; }

# ---------------------------------------------------------------- base packages (apt update at most daily)
need_pkgs=()
for p in ca-certificates curl rsync ufw unattended-upgrades sqlite3; do
  dpkg -s "$p" >/dev/null 2>&1 || need_pkgs+=("$p")
done
stamp=/var/lib/apt/periodic/vaani-update-stamp
if [ "${#need_pkgs[@]}" -gt 0 ] || [ ! -f "$stamp" ] || [ -n "$(find "$stamp" -mmin +1440 2>/dev/null)" ]; then
  apt-get update -qq && mkdir -p "$(dirname "$stamp")" && touch "$stamp"
fi
[ "${#need_pkgs[@]}" -gt 0 ] && { log "installing ${need_pkgs[*]}"; apt-get install -y -qq "${need_pkgs[@]}"; }

# ---------------------------------------------------------------- Docker Engine (official apt repo)
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  log "installing Docker Engine + compose plugin"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck source=/dev/null
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
want_daemon='{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"},"live-restore":true}'
if [ "$(cat /etc/docker/daemon.json 2>/dev/null)" != "$want_daemon" ]; then
  log "docker daemon.json: log rotation + live-restore"
  mkdir -p /etc/docker && printf '%s' "$want_daemon" > /etc/docker/daemon.json
  systemctl restart docker
fi
systemctl enable --now docker >/dev/null 2>&1
id -nG "$DEPLOY_USER" | grep -qw docker || { log "adding $DEPLOY_USER to docker group"; usermod -aG docker "$DEPLOY_USER"; }

# ---------------------------------------------------------------- 2 GB swapfile
if ! swapon --show=NAME --noheadings | grep -qx /swapfile; then
  log "creating 2 GB /swapfile"
  [ -f /swapfile ] || { fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none; }
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
fi
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
echo 'vm.swappiness=10' > /etc/sysctl.d/90-vaani-swap.conf
sysctl -q -p /etc/sysctl.d/90-vaani-swap.conf

# ---------------------------------------------------------------- firewall (host layer; AWS SGs are the main gate)
# NOTE: Docker-published ports bypass ufw (DOCKER chain). Hence: Caddy 80/443 are public by design; the AI gateway
# publishes only on the box's private IP; Ollama only on 127.0.0.1. The rules below cover non-Docker listeners.
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow OpenSSH >/dev/null
if [ "$ROLE" = backend ]; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw allow 443/udp >/dev/null
elif [ -n "$BACKEND_PRIVATE_IP" ]; then
  ufw allow from "$BACKEND_PRIVATE_IP" to any port 9000 proto tcp >/dev/null
fi
ufw --force enable >/dev/null
log "ufw: $(ufw status | head -1)"

# ---------------------------------------------------------------- unattended security upgrades (no auto-reboot)
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
CONF
cat > /etc/apt/apt.conf.d/52vaani-unattended <<'CONF'
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
CONF
systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true

# ---------------------------------------------------------------- /opt/vaani layout
install -d -m 0750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" /opt/vaani /opt/vaani/src /opt/vaani/src/infra
if [ "$ROLE" = backend ]; then
  # written by the backend container (uid 10001); readable by the deploy user's group
  install -d -m 0770 -o 10001 -g "$DEPLOY_USER" /opt/vaani/backups
fi
log "done (docker $(docker version --format '{{.Server.Version}}'), swap $(swapon --show=SIZE --noheadings | head -1))"
