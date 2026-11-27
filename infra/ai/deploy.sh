#!/usr/bin/env bash
# Runs ON the AI box as the deploy user (called by .github/workflows/deploy-ai.yml through the backend jump host).
#   deploy.sh deploy     tag :previous → build (bakes pinned Whisper/Piper) → up --wait → pull qwen2.5:3b → warm-up
#                        → wait for /health status "ok" (stt, tts, llm all true)
#   deploy.sh rollback   restore vaani-ai-gateway:previous
#   deploy.sh status
set -euo pipefail
cd "$(dirname "$0")"
AI_ENV=/opt/vaani/ai.env
DC=(docker compose --env-file "$AI_ENV")
MODEL=qwen2.5:3b
log() { echo "[deploy-ai] $*"; }

[ -f "$AI_ENV" ] || { echo "::error::$AI_ENV missing (written by the workflow)"; exit 1; }
BIND="$(sed -n 's/^AI_BIND_IP=//p' "$AI_ENV")"
URL="http://$BIND:9000"

wait_health_ok() {
  for _ in $(seq 1 "${1:-60}"); do
    body="$(curl -fsS -m 5 "$URL/health" 2>/dev/null || true)"
    case "$body" in *'"status":"ok"'*) log "health: $body"; return 0;; esac
    sleep 5
  done
  log "health not ok: ${body:-no answer}"; return 1
}

rollback() {
  if docker image inspect vaani-ai-gateway:previous >/dev/null 2>&1; then
    log "rolling back to vaani-ai-gateway:previous"
    docker tag vaani-ai-gateway:previous vaani-ai-gateway:current
    "${DC[@]}" up -d --no-build --wait --wait-timeout 180 || true
  fi
  "${DC[@]}" ps
  "${DC[@]}" logs --no-color --tail 80 || true
}

case "${1:-deploy}" in
  deploy)
    docker image inspect vaani-ai-gateway:current >/dev/null 2>&1 && docker tag vaani-ai-gateway:current vaani-ai-gateway:previous
    "${DC[@]}" --progress plain build --pull ai-gateway   # log shows model size/sha256 verification lines
    if ! "${DC[@]}" up -d --remove-orphans --wait --wait-timeout 300; then
      echo "::error::AI containers did not become healthy — rolling back"; rollback; exit 1
    fi
    log "pulling $MODEL (no-op when present)"
    "${DC[@]}" exec -T ollama ollama pull "$MODEL" >/dev/null
    log "model: $("${DC[@]}" exec -T ollama ollama list | awk -v m="$MODEL" '$1==m {print $1, "id="$2, $3$4}')"
    log "warm-up (loads the model into RAM)"
    curl -fsS -m 180 -o /dev/null -H 'content-type: application/json' \
      -d "{\"model\":\"$MODEL\",\"prompt\":\"ok\",\"stream\":false,\"options\":{\"num_predict\":1}}" "$URL/llm/generate" \
      || log "WARNING: warm-up call failed"
    if ! wait_health_ok 60; then
      echo "::error::ai-gateway /health is not ok — rolling back"; rollback; exit 1
    fi
    docker image prune -f >/dev/null
    "${DC[@]}" ps
    ;;
  rollback) rollback ;;
  status) "${DC[@]}" ps ;;
  *) echo "usage: $0 deploy|rollback|status" >&2; exit 2 ;;
esac
