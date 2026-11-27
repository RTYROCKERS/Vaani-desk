#!/usr/bin/env bash
# Runs ON the backend box as the deploy user (called by .github/workflows/deploy-backend.yml).
#   deploy.sh deploy     pre-deploy DB backup → tag current image as :previous → build → up --wait → local HTTPS check
#   deploy.sh rollback   re-tag :previous as :current and restart it (data volume untouched)
#   deploy.sh status     container status (no secrets)
set -euo pipefail
cd "$(dirname "$0")"
ENV_FILE=/opt/vaani/backend.env
DEPLOY_ENV=/opt/vaani/deploy.env
DC=(docker compose --env-file "$DEPLOY_ENV")
log() { echo "[deploy-backend] $*"; }

[ -f "$ENV_FILE" ] || { echo "::error::$ENV_FILE missing (written by the workflow)"; exit 1; }
[ "$(stat -c %a "$ENV_FILE")" = 600 ] || { echo "::error::$ENV_FILE must be mode 600"; exit 1; }
[ -f "$DEPLOY_ENV" ] || { echo "::error::$DEPLOY_ENV missing"; exit 1; }
SITE_HOST="$(sed -n 's/^SITE_HOST=//p' "$DEPLOY_ENV")"

local_check() {
  # HTTPS through Caddy on this box (certificate issuance on first deploy can take ~30 s)
  for _ in $(seq 1 40); do
    if curl -fsS -m 5 --resolve "$SITE_HOST:443:127.0.0.1" "https://$SITE_HOST/readyz" >/dev/null 2>&1; then
      log "local HTTPS /readyz OK"; return 0
    fi
    sleep 3
  done
  log "local HTTPS /readyz FAILED"; return 1
}

rollback() {
  if docker image inspect vaani-backend:previous >/dev/null 2>&1; then
    log "rolling back to vaani-backend:previous"
    docker tag vaani-backend:previous vaani-backend:current
    "${DC[@]}" up -d --no-build --wait --wait-timeout 120 || true
  else
    log "no previous image to roll back to"
  fi
  "${DC[@]}" ps
  "${DC[@]}" logs --no-color --tail 80 backend caddy || true
}

install_backup_timer() {
  sudo install -m 0644 systemd/vaani-backup.service /etc/systemd/system/vaani-backup.service
  sudo install -m 0644 systemd/vaani-backup.timer /etc/systemd/system/vaani-backup.timer
  sudo systemctl daemon-reload
  sudo systemctl enable --now vaani-backup.timer >/dev/null
  log "backup timer: $(systemctl list-timers vaani-backup.timer --no-legend | awk '{print $1, $2, $3}')"
}

case "${1:-deploy}" in
  deploy)
    if [ -n "$("${DC[@]}" ps -q backend 2>/dev/null)" ]; then
      log "pre-deploy backup"
      "${DC[@]}" exec -T backend python scripts/backup_db.py --out /backups --keep 28 || log "WARNING: pre-deploy backup failed"
    fi
    if docker image inspect vaani-backend:current >/dev/null 2>&1; then
      docker tag vaani-backend:current vaani-backend:previous
    fi
    "${DC[@]}" build --pull backend
    if ! "${DC[@]}" up -d --remove-orphans --wait --wait-timeout 180 || ! local_check; then
      echo "::error::backend deploy failed health checks — rolling back"
      rollback
      exit 1
    fi
    install_backup_timer
    docker image prune -f >/dev/null
    "${DC[@]}" ps
    ;;
  rollback) rollback ;;
  status) "${DC[@]}" ps ;;
  *) echo "usage: $0 deploy|rollback|status" >&2; exit 2 ;;
esac
