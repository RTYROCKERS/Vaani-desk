# infra/ — production on 2 × EC2 (Session 3)

The **local demo needs none of this**: `docker compose up` at the repo root (no `.env`, no keys) is unchanged and
guarded by `compose-smoke.yml`. Everything here is used only by the deploy workflows, and the repo holds **no IPs,
hostnames that contain IPs, keys or secrets**.

```
infra/
├── local/nginx.conf                 # root docker-compose.yml (zero-key demo) — Session 2
├── bootstrap/bootstrap.sh           # idempotent host setup, both boxes
├── backend/                         # backend box: FastAPI + Caddy (HTTPS, WSS)
│   ├── docker-compose.yml           # prod compose (env_file /opt/vaani/backend.env REQUIRED)
│   ├── Caddyfile                    # auto-HTTPS for SITE_HOST, WS proxy, redacted access logs
│   ├── deploy.sh                    # deploy | rollback | status (runs on the box)
│   └── systemd/vaani-backup.{service,timer}   # SQLite backup every 6 h → /opt/vaani/backups
└── ai/                              # AI box (CPU, 2 vCPU / 8 GB)
    ├── docker-compose.yml           # Ollama (127.0.0.1:11434) + ai-gateway (<private IP>:9000)
    ├── deploy.sh                    # deploy (build, pull qwen2.5:3b, warm-up, health) | rollback | status
    └── gateway/                     # FastAPI ai-gateway: /health /stt /tts /llm/generate (+ pytest, mocked engines)
```

## Rollout order: `deploy-ai` → `deploy-backend` → `frontend-pages`

All three run from GitHub Actions (Claude sessions cannot SSH: port 22 is blocked from the session container).
Push to `main` triggers each by path; every one also has **Run workflow** (`workflow_dispatch`).
`frontend-pages` re-runs automatically after a successful `deploy-backend` on `main`, so `config.js` always
points at `vars.API_PUBLIC_URL`.

| Workflow | What it does |
|---|---|
| `deploy-ai.yml` | preflight → SSH (key from `SECRETKEY`, known_hosts via `ssh-keyscan` + optional fingerprint pin) → AI box **through the backend box (ProxyJump)** → bootstrap → rsync `infra/ai` → `/opt/vaani/ai.env` (`AI_BIND_IP`) → `deploy.sh deploy` → gate: `curl http://<AI_PRIVATE_IP>:9000/health` **from the backend box** must report `stt`, `tts`, `llm` all true → rollback on failure |
| `deploy-backend.yml` | preflight (STAFF_PIN present, URL format) → SSH → bootstrap → rsync `backend/` + `infra/backend` → `/opt/vaani/backend.env` (`STAFF_PIN`, `AI_BASE_URL`; umask 077, mode 600, never echoed) + `/opt/vaani/deploy.env` (`SITE_HOST`) → `deploy.sh deploy` (pre-deploy backup, tag `:previous`, build, `up --wait`, local HTTPS `/readyz`) → gate from the internet: `https://<host>/readyz` ready, `/api/config` production + `staff_pin: set`, staff API 401 without PIN, CORS for the Pages origin → AI `/health` via jump host (warning only) → rollback on failure |
| `frontend-pages.yml` | builds `_site` with `config.js` from `vars.API_PUBLIC_URL` (`https://…` → `wss://…`), deploys Pages from `main` |
| `infra-ci.yml` | gateway pytest; **real** gateway image build (pinned models) + Hindi TTS → STT round trip; shellcheck; prod compose `config`; `caddy validate`; no-IP / no-key grep |

Masking: `BACKEND_HOST`, `AI_PRIVATE_IP`, the site host and the backend's private IP are `::add-mask::`ed;
secrets are masked by GitHub. No step runs with `set -x`.

## Server layout (both boxes, owner = deploy user)

| Path | Content |
|---|---|
| `/opt/vaani/src/` | rsynced `backend/`, `infra/backend/` (backend box) or `infra/ai/` (AI box) |
| `/opt/vaani/backend.env` | **secrets**: `STAFF_PIN=…`, `AI_BASE_URL=http://<AI_PRIVATE_IP>:9000` — mode 600 |
| `/opt/vaani/deploy.env` | `SITE_HOST=<host of API_PUBLIC_URL>` (compose interpolation for Caddy) |
| `/opt/vaani/ai.env` | `AI_BIND_IP=<AI private IP>` (gateway publishes only on that interface) |
| `/opt/vaani/backups/` | `hospital-YYYYmmdd-HHMMSS.db` (online, integrity-checked; 28 kept = 7 days) |
| Docker volumes | `vaani_vaani-data` (SQLite WAL + audio), `vaani_caddy-data` (certificates), `vaani-ai_ollama-models` |

## Backend box (Caddy + FastAPI)

* Caddy `2.10.2-alpine` (digest-pinned) obtains a Let's Encrypt certificate for `SITE_HOST` (default
  `<elastic-ip-with-dashes>.sslip.io`) via HTTP-01 on :80 — the SG must allow 80 and 443 from anywhere.
* WebSockets are proxied transparently; `stream_close_delay 5m` keeps WS clients connected across Caddy reloads.
* Access log is JSON on stdout with `request>uri` regex-redacted (no `?query`, no `/api/track/<slug>`), and
  `X-Staff-Pin`, `Cookie`, `Authorization`, `Referer` headers deleted. The backend's own logs are redacted too.
* The backend is **not** published on the host; only Caddy (fixed IP 172.30.10.2 on the `edge` network) reaches it.
  `FORWARDED_ALLOW_IPS=172.30.10.0/24`, so client IPs (rate limits, PIN brute-force limit) come from Caddy's
  `X-Forwarded-For`. Containers: read-only root FS, `cap_drop: ALL`, `no-new-privileges`, memory limits,
  `restart: unless-stopped`, healthchecks (`/readyz`, Caddy admin).
* Fixed prod settings live in the compose `environment:` (reviewable): `APP_ENV=production`, `DEMO_MODE=false`,
  `ALLOWED_ORIGINS=https://rtyrockers.github.io`, `FRONTEND_BASE_URL=https://rtyrockers.github.io/Vaani-desk`,
  `ENABLE_DOCS=false`, `DEMO_OTP_VISIBLE=true`, `LLM_TIMEOUT_S=8`.

Backups: `vaani-backup.timer` every 6 h (`systemctl list-timers vaani-backup.timer`), plus one before every
deploy. Restore (on the box):
```bash
cd /opt/vaani/src/infra/backend && docker compose --env-file /opt/vaani/deploy.env stop backend
docker run --rm -v vaani_vaani-data:/data -v /opt/vaani/backups:/b alpine sh -c 'cp /b/<file>.db /data/hospital.db && rm -f /data/hospital.db-wal /data/hospital.db-shm && chown 10001:10001 /data/hospital.db'
docker compose --env-file /opt/vaani/deploy.env up -d --wait
```

## AI box (Ollama + ai-gateway)

* `ollama/ollama:0.40.18` (digest-pinned), published only on `127.0.0.1:11434`; `qwen2.5:3b` pulled by
  `deploy.sh` (idempotent; the model id is logged), kept resident (`OLLAMA_KEEP_ALIVE=24h`), warm-up call after deploy.
* `ai-gateway` (`gateway/`): faster-whisper `base` int8 on 2 CPU threads, Piper `hi_IN-pratham-medium`,
  Ollama pass-through (only the configured model; `stream` forced `false`). Engines load in the background, so
  `/health` answers at once (`"status":"degraded"` until all three are up). One STT and one TTS job at a time.
  Non-root (uid 10002), read-only FS, no capabilities. Request bodies (patient words / audio) are never logged.
* Model artefacts are baked into the image by `scripts/fetch_models.py` from `models.lock.json`: repo, revision,
  **exact byte size and sha256** per file (hashes recorded from the first `infra-ci` build). The build runs with
  `FETCH_STRICT=1`, so any upstream change fails the build. `scripts/selfcheck.py` (decode + resample + VAD) runs at
  build time to catch library API breaks (it caught PyAV 19).
* Verified in `infra-ci` (GitHub runner, real models): Piper "टोकन नंबर एक सौ सात, कमरा नंबर ग्यारह" → Whisper
  base "Token number 117, Kamara number 11", confidence 0.43, ~0.5 s. Note that `base` mishears numbers. The backend
  treats confidence < 0.72 as low and asks for a read-back. `WHISPER_MODEL=small` is the accuracy upgrade
  (add its files to the lock).
* Python deps fully pinned (`gateway/requirements.txt`, resolved in `python:3.12-slim`, `pip check` clean).
* Port 9000 is published **only on the private IP** (`AI_BIND_IP`). Docker-published ports bypass ufw, so the AWS
  security group (`9000/tcp` from `sg-vaani-backend`) is the real gate; ufw additionally allows 9000 only from the
  backend's private IP for non-Docker listeners.

## Bootstrap (`bootstrap/bootstrap.sh`, run by both deploy workflows every time)

Docker Engine + compose plugin from Docker's apt repo, json-file log rotation (10 MB × 3) + `live-restore`,
deploy user in the `docker` group, **2 GB `/swapfile`** (`vm.swappiness=10`), ufw (deny incoming; allow OpenSSH;
backend 80/443(+udp); AI 9000 from the backend's private IP), unattended security upgrades (no auto-reboot),
`/opt/vaani` layout. Re-runs are no-ops.
