#!/usr/bin/env bash
# Read-only health report for one box. Run by .github/workflows/ops.yml over SSH:
#   ssh vaani-backend 'bash -s backend 200' < infra/ops/report.sh
#   ssh vaani-ai      'bash -s ai 200'      < infra/ops/report.sh
# Changes NOTHING: no restarts, no writes outside /tmp. Never reads /opt/vaani/backend.env (secrets).
# The workflow redacts query strings, track slugs, IPs and the site host from this output before printing it,
# and counts any PIN/slug occurrences in the raw text (leak check).
set -uo pipefail
ROLE="${1:?backend|ai}"
LINES="${2:-200}"
case "$LINES" in ''|*[!0-9]*) LINES=200;; esac
[ "$LINES" -gt 2000 ] && LINES=2000

sec() { printf '\n===== %s =====\n' "$*"; }
SUDO=""; sudo -n true 2>/dev/null && SUDO="sudo -n"

sec "host"
uptime
echo "kernel: $(uname -r)"
sec "memory / swap"
free -m
swapon --show 2>/dev/null || true
sec "disk"
df -h / /var/lib/docker 2>/dev/null | awk '!seen[$0]++'
docker system df 2>/dev/null || true
sec "kernel OOM kills (last 7 days)"
$SUDO journalctl -k --since "-7d" --no-pager 2>/dev/null | grep -iE 'out of memory|oom-kill|killed process' | tail -20 || true
echo "(end)"

if [ "$ROLE" = backend ]; then
  DIR=/opt/vaani/src/infra/backend; DC=(docker compose --env-file /opt/vaani/deploy.env); PROJECT=vaani
  SERVICES=(backend caddy)
else
  DIR=/opt/vaani/src/infra/ai; DC=(docker compose --env-file /opt/vaani/ai.env); PROJECT=vaani-ai
  SERVICES=(ai-gateway ollama)
fi

sec "compose ps ($PROJECT)"
(cd "$DIR" 2>/dev/null && "${DC[@]}" ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}') || echo "compose project not found"
sec "container restarts / OOM / start time"
for c in $(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT"); do
  docker inspect -f '{{.Name}} restarts={{.RestartCount}} oom_killed={{.State.OOMKilled}} status={{.State.Status}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}} started={{.State.StartedAt}} exit={{.State.ExitCode}}' "$c"
done
sec "docker stats (one sample)"
docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}' 2>/dev/null || true
sec "images"
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.CreatedSince}}' | grep -E 'vaani|caddy|ollama' || true

for s in "${SERVICES[@]}"; do
  sec "logs: $s (last $LINES lines)"
  (cd "$DIR" && "${DC[@]}" logs --no-color --no-log-prefix --tail "$LINES" "$s" 2>&1) || true
done

if [ "$ROLE" = backend ]; then
  sec "log summary (backend, last 2000 lines): HTTP status counts / WS closes / errors"
  (cd "$DIR" && "${DC[@]}" logs --no-color --no-log-prefix --tail 2000 backend 2>&1) \
    | grep -oE '"status": ?[0-9]{3}|HTTP/1.1" [0-9]{3}|\b(4401|4403|4429)\b|ERROR|Traceback|rate_limited|unauthorized' \
    | sed -E 's/"status": ?//; s/HTTP\/1.1" //' | sort | uniq -c | sort -rn | head -20
  sec "backup timer"
  systemctl list-timers vaani-backup.timer --no-pager 2>/dev/null || true
  systemctl show vaani-backup.service -p Result -p ExecMainStatus -p ExecMainExitTimestamp 2>/dev/null || true
  sec "latest backups (/opt/vaani/backups)"
  # shellcheck disable=SC2012  # human-readable listing of our own timestamped files
  ls -lt --time-style=+%Y-%m-%dT%H:%M /opt/vaani/backups 2>/dev/null | head -6
  echo "count: $(find /opt/vaani/backups -maxdepth 1 -name '*.db' 2>/dev/null | wc -l)  total: $(du -sh /opt/vaani/backups 2>/dev/null | cut -f1)"
  sec "TLS certificate (served by Caddy)"
  SITE_HOST="$(sed -n 's/^SITE_HOST=//p' /opt/vaani/deploy.env 2>/dev/null)"
  if [ -n "$SITE_HOST" ]; then
    echo | timeout 10 openssl s_client -connect 127.0.0.1:443 -servername "$SITE_HOST" 2>/dev/null \
      | openssl x509 -noout -issuer -enddate 2>/dev/null || echo "could not read the certificate"
    end="$(echo | timeout 10 openssl s_client -connect 127.0.0.1:443 -servername "$SITE_HOST" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
    [ -n "$end" ] && echo "days left: $(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))"
  fi
  sec "env file modes (names only, never contents)"
  stat -c '%n %a %U' /opt/vaani/backend.env /opt/vaani/deploy.env 2>/dev/null || true
  sed -n 's/=.*//p' /opt/vaani/backend.env 2>/dev/null | sed 's/^/key: /' || true
  sec "readyz (local, through Caddy)"
  if [ -n "${SITE_HOST:-}" ]; then curl -fsS -m 10 --resolve "$SITE_HOST:443:127.0.0.1" "https://$SITE_HOST/readyz" || true; fi
  echo
else
  sec "ai-gateway /health (local)"
  AI_BIND_IP="$(sed -n 's/^AI_BIND_IP=//p' /opt/vaani/ai.env 2>/dev/null)"
  if [ -n "$AI_BIND_IP" ]; then curl -fsS -m 5 "http://$AI_BIND_IP:9000/health" || echo "gateway not answering"; fi
  echo
  sec "ollama models"
  docker exec vaani-ai-ollama-1 ollama list 2>/dev/null || (cd "$DIR" && "${DC[@]}" exec -T ollama ollama list 2>/dev/null) || true
  sec "ollama ps (loaded model, processor)"
  (cd "$DIR" && "${DC[@]}" exec -T ollama ollama ps 2>/dev/null) || true
fi
sec "end of report ($ROLE)"
