# OPD Intake & Flow Hub — Deployment Plan & Session Roadmap

> **Superseded auth:** this plan describes the original shared `STAFF_PIN`. It was replaced by personal accounts
> (roles, sessions, `ADMIN_INITIAL_PASSWORD` for the first admin) — see the README section *Who uses what* and
> `docs/DEPLOYMENT.md`. The rest of the plan is unchanged history.

This file is the single source of truth carried between development sessions.
Each session must read it first and update the **Progress Log** at the end.

## 1. Audit findings (introduction session, 2026-11-27)

| Item | Finding | Consequence |
|---|---|---|
| Repo contents | `RTYROCKERS/Vaani-desk` is **empty** (no commits, no `main`). | The app in the README spec must be built, not just deployed. |
| Visibility | **Private**. | GitHub Pages on a private repo needs a paid plan (Pro / Team / Enterprise). Otherwise: make repo public (owner's decision) or use a separate public repo for the built frontend only. |
| Spec frontend | Jinja2 templates served by FastAPI. | GitHub Pages is static-only → frontend becomes static HTML + vanilla JS that calls the backend via a configurable `API_BASE` / `WS_BASE`. |
| HTTPS | Pages is served over HTTPS. | Backend must be HTTPS/WSS (mixed content is blocked). Kiosk/call mic also needs a secure context. → Caddy + Let's Encrypt on the backend box, with a hostname. |
| Hosting target | Original brief said Hugging Face Spaces; owner later chose **2 × EC2** (AI box + backend box) + GitHub Pages. | HF Spaces dropped. |
| Outbound SSH from Claude cloud sessions | Port 22 is blocked from the session container. | Claude cannot SSH to EC2 directly. All deploys run from **GitHub Actions** (SSH key stored as a repo secret) or are commands the owner runs. Private keys never go in chat. |
| Staff screens | `/counter`, `/doctor`, `/admin`, `/` and demo endpoints have no auth in the spec. | On the public internet they must be gated (staff PIN/token). Use synthetic demo data only — no real patient data (DPDP Act). |
| Ollama | Has no authentication. | Port 11434 must never be public; reachable only from the backend security group. |

## 2. Target architecture

```
Browser (judge / phone / tablet)
   │  https://rtyrockers.github.io/Vaani-desk/   (static frontend, GitHub Pages)
   │
   │  HTTPS + WSS  (CORS allow-list = Pages origin)
   ▼
EC2 #1 "backend"  (Elastic IP, Caddy :443 → FastAPI :8000, SQLite WAL on EBS)
   │  private VPC traffic only (security-group to security-group)
   ▼
EC2 #2 "ai"       (Ollama :11434, ai-gateway :9000 = faster-whisper STT + Piper TTS)
```

The backend keeps every invariant from the README: rules on raw text first, tokens never wait
for the LLM (8 s timeout → template fallback), and it still boots with the AI box switched off.

## 3. EC2 configuration (owner provisions these in the AWS console)

> **As provisioned (verified 2026-11-27, supersedes the sizing table below):** region **us-east-1**, default VPC.
> Backend box: t3.small-class, 2 GB RAM, 19 GB disk, Elastic IP, Ubuntu, user `ubuntu`.
> AI box: **CPU-only**, 2 vCPU, 8 GB RAM, 48 GB disk, non-elastic public IP; backend reaches it on its **private IP**.
> AI defaults for this box: `WHISPER_MODEL=base` (int8; `small` optional), `OLLAMA_MODEL=qwen2.5:3b` — LLM briefs
> will usually hit the 8 s timeout → template fallback (expected, tokens never wait).
> Neither box has swap → Session 3 bootstrap adds a **2 GB swapfile** on both.
> Same AWS key pair on both boxes; its private key is the GitHub secret `SECRETKEY`. Deploys to the AI box go
> **through the backend box as SSH jump host**. No IPs are ever committed (public repo) — they live in Actions variables.

Original planning notes (region ap-south-1 was the initial suggestion):

| | Backend box | AI box — GPU (recommended for live demo) | AI box — CPU (cheaper) |
|---|---|---|---|
| Name tag | `vaani-backend` | `vaani-ai` | `vaani-ai` |
| Type | `t3.small` (2 vCPU, 2 GB) — `t3.medium` if budget allows | `g4dn.xlarge` (4 vCPU, 16 GB, NVIDIA T4 16 GB) | `c7i.2xlarge` (8 vCPU, 16 GB) |
| AMI | Ubuntu Server 24.04 LTS (x86_64) | AWS "Deep Learning Base OSS Nvidia Driver GPU AMI (Ubuntu 22.04)" | Ubuntu Server 24.04 LTS (x86_64) |
| Disk | 30 GB gp3 | 80 GB gp3 | 60 GB gp3 |
| Public IP | **Elastic IP** (stable hostname/CORS) | Not required after setup (can stay auto-assigned) | same |
| Expected perf | — | Whisper `medium` ~1 s, qwen2.5:3b brief ~1–2 s | Whisper `small` int8 ~2–4 s, LLM brief often >8 s → template fallback |

Rough on-demand cost (verify on the AWS pricing page for your region): t3.small ≈ $0.02/h,
g4dn.xlarge ≈ $0.55/h, c7i.2xlarge ≈ $0.37/h. **Stop the AI box when not demoing.**
New accounts have a **G-instance vCPU quota of 0** → request "Running On-Demand G and VT instances" ≥ 4
in Service Quotas (can take hours/days). Set an AWS Budget alert before launching.

### Security groups

> **As used by the Session 3 workflows** (AI box reached through the backend as SSH jump host):

`sg-vaani-backend` (backend box, Elastic IP)
- 22/tcp — from GitHub Actions runners + your IP. GitHub-hosted runner IPs are not stable, so in practice this is
  `0.0.0.0/0` with **key-only** auth (Ubuntu AMI default); tighten later with a self-hosted runner or SSM.
- 80/tcp, 443/tcp (+ 443/udp for HTTP/3) — `0.0.0.0/0` (Caddy, Let's Encrypt HTTP-01)

`sg-vaani-ai` (AI box)
- 22/tcp — **source = sg-vaani-backend** (jump host) (+ your IP if you SSH directly)
- 9000/tcp — **source = sg-vaani-backend** (ai-gateway). **Never** 0.0.0.0/0.
- 11434 — **no rule** (Ollama listens on 127.0.0.1 only)

### Deploy access
Create a **dedicated deploy key pair** (not your personal `.pem`):
`ssh-keygen -t ed25519 -f vaani_deploy -C vaani-deploy` → append `vaani_deploy.pub` to
`~/.ssh/authorized_keys` of `ubuntu` on both boxes → put the **private** key into the GitHub
secret `EC2_SSH_KEY`. Port 22 is key-only (password auth is off by default on Ubuntu AMIs).
Stricter option (later): GitHub OIDC → IAM role → AWS SSM Run Command, port 22 closed.

### Hostname for HTTPS
Either a domain you own (A record → Elastic IP, e.g. `api.example.in`) or a free
`<elastic-ip-with-dashes>.sslip.io` / DuckDNS name. Caddy obtains the certificate automatically.

## 4. GitHub secrets & variables (set in Settings → Secrets and variables → Actions)

| Name | Kind | Value |
|---|---|---|
| `SECRETKEY` | secret | **(in use)** AWS key-pair private key (.pem), same pair on both boxes |
| `BACKEND_HOST` | variable | **(in use)** backend Elastic IP |
| `AI_PRIVATE_IP` | variable | **(in use)** AI box private IP (backend → AI traffic, and SSH via jump host) |
| `EC2_USER` | variable | **(in use)** `ubuntu` |
| `API_PUBLIC_URL` | variable | **(add)** `https://<elastic-ip-with-dashes>.sslip.io` (default) or own domain — host only, no path/port |
| `STAFF_PIN` | secret | **(add)** PIN for staff screens (≥ 4 chars, no whitespace/quotes/`$`/`\`), written to `/opt/vaani/backend.env` at deploy |
| `BACKEND_SSH_FINGERPRINT` | variable | optional, recommended: `SHA256:…` ed25519 host key of the backend box (the first deploy prints it as a warning) |
| `AI_SSH_FINGERPRINT` | variable | optional, recommended: same for the AI box (scanned from the backend box) |

(`EC2_SSH_KEY` / `AI_HOST` from the first draft are replaced by `SECRETKEY` + jump-host deploys.)

### Backend runtime env (Session 3: secrets in `/opt/vaani/backend.env`, the rest in `infra/backend/docker-compose.yml`)

`APP_ENV=production`, `STAFF_PIN` (secret), `AI_BASE_URL=http://<AI_PRIVATE_IP>:9000`, `DEMO_MODE=false`,
`ALLOWED_ORIGINS=https://rtyrockers.github.io`, `FRONTEND_BASE_URL=https://rtyrockers.github.io/Vaani-desk`,
`DATA_DIR=/data` (Docker volume), `WHISPER_MODEL=base`, `OLLAMA_MODEL=qwen2.5:3b`, `LLM_TIMEOUT_S=8`,
`ENABLE_DOCS=false` (optional), `DEMO_OTP_VISIBLE=true` (no SMS provider). Full list: `backend/.env.example`.
As built: `/opt/vaani/backend.env` holds only `STAFF_PIN` and `AI_BASE_URL` (mode 600); the non-secret values above
are fixed in the prod compose `environment:` (plus `FORWARDED_ALLOW_IPS=172.30.10.0/24`). Details: `infra/README.md`.

## 5. Session roadmap

| Session | Scope | Done when |
|---|---|---|
| **1 — Backend core** | FastAPI app per README §4–8: config, SQLite WAL, rules engine (dual-pass), question scripts, state machine (interleave, recall cap, referral loop guard, dedupe, anti-tout), event bus + `/ws/{role}`, all REST APIs, demo endpoints, `/healthz` + `/readyz`, CORS from env, staff PIN, AI adapters with DEMO/fallback, retention worker, pytest suite, backend `Dockerfile`, CI test workflow. | `pytest` green, `docker build` ok, app boots with zero keys. |
| **2 — Static frontend** | All 9 screens as static HTML/vanilla JS under `frontend/`, `config.js` with `API_BASE`/`WS_BASE`, `/track` via `track.html?s=<slug>` + `404.html` redirect, PWA manifest, `<100 KB` `/web`, outage banner, Pages workflow (`actions/deploy-pages`), local dev against backend. | Works against local backend; Pages workflow builds. |
| **3 — Infra & CD** | `infra/ai/` (Ollama + ai-gateway compose, GPU/CPU variants), `infra/backend/` (app + Caddy compose), bootstrap scripts, `deploy-backend.yml` and `deploy-ai.yml` (path-filtered, SSH via secret, health-check gate, masked secrets), frontend deploy wired to `API_PUBLIC_URL`. Owner provisions EC2 before this session. | Both boxes deployed by Actions; `https://<host>/healthz` 200. |
| **4 — Verify & document** ✅ (see Progress Log) | Live checks: Pages URL, health, CORS, WSS, DB, STT/LLM round-trip, Playwright E2E against prod, log review, fixes, `DEPLOYMENT.md` (architecture, URLs, secrets, redeploy, troubleshooting, env updates), backup/runbook. | All checks verified and recorded. |

## 6. Decisions
1. ~~GitHub Pages on private repo~~ → repo goes **public**; Pages is free. (Hence: no IPs/secrets in the repo.)
2. ~~AI box GPU or CPU~~ → **CPU-only** box as provisioned (see §3).
3. Hostname: default **`<elastic-ip-with-dashes>.sslip.io`** (kept in `API_PUBLIC_URL`) unless the owner supplies a domain.

## 6a. Contracts fixed in Session 1 (later sessions must honour them)

- **Backend API**: see `backend/README.md` (README §8 + extras). Errors: `{"error":{"code","message","request_id"}}`.
- **Staff auth**: header `X-Staff-Pin` on counter/doctor/admin/demo REST; `?pin=` on `/ws/counter|doctor|admin`.
  Frontend consequences (Session 2): `/api/counter/audio/{id}` must be fetched with the header and played from a
  blob URL (an `<audio src>` cannot send headers); store the PIN in `sessionStorage` only.
  Infra consequence (Session 3): **Caddy access logs must not record query strings** (WS PIN, track slugs) —
  log `uri` path only or disable access logs.
- **WebSockets**: `/ws/{role}` for monitor, counter, doctor, display, track, kiosk, call, web, admin. `Origin` must be in
  `ALLOWED_ORIGINS`. First message `hello` (carries outage/demo flags + presence). Clients re-fetch REST on
  `queue_update`; `display_announce` carries `seq`, `text_hi`, `text_hinglish`, `repeat:2`, `gap_ms:4000`.
- **Tracker**: frontend URL `FRONTEND_BASE_URL/track.html?s=<slug>`; API `GET /api/track/{slug}` (follows referrals).
- **TTS**: `POST /api/tts` → WAV, or `204` + `X-TTS-Fallback: browser` → use Web Speech API `hi-IN`.
- **Simulated outage**: `POST /api/demo/outage` → patient intake endpoints return `503 simulated_outage` and all WS
  clients get `outage_toggle`; counter backfill keeps working.
- **ai-gateway** (built in Session 3: `infra/ai/gateway`, port 9000, private only):
  `GET /health`, `POST /stt` (multipart `file`, `language`, `model` → `{text, confidence}`),
  `POST /tts` (`{text, lang}` → `audio/wav`, Piper Hindi voice),
  `POST /llm/generate` (Ollama `/api/generate` passthrough, `stream:false`). Ollama `:11434` stays bound to localhost
  on the AI box; only `:9000` is exposed to `sg` of the backend.
- **Feature status** (Session 2): `GET /api/config` → `features` = `{stt, tts, llm, sms_otp, staff_pin, telephony}`
  (values in `backend/README.md`). Frontends render it as badges; zero-config ⇒ all `demo_simulation` /
  `not_set_open_demo` / `browser_simulator`. `APP_ENV` stays `development` by default (open demo without PIN);
  production without `STAFF_PIN` reports `not_set_locked` and fails closed.
- **Frontend config** (Session 2): `frontend/js/config.js` defaults to same host, port 8000; the Pages workflow
  overwrites it from `vars.API_PUBLIC_URL` (`https://…` → `wss://…` for WS). Pages source must be **GitHub Actions**
  (Settings → Pages). Tracker links are `FRONTEND_BASE_URL/track.html?s=<slug>`; `404.html` redirects `/track/<slug>`.
- **Zero-key compose** (Session 2): root `docker-compose.yml` = `backend` (build ./backend, :8000, volume `opd-data`)
  + `frontend` (`nginx:1.28.0-alpine`, uid 101, read-only, :8080, `infra/local/nginx.conf`). All env inline with
  `${VAR:-default}`; root `.env` optional (`env_file` `required: false`). CI `compose-smoke.yml` proves it on every
  change (no .env → health → features all simulated → Playwright `frontend/tests`).
- **Feature status in prod** (Session 3): with `DEMO_MODE=false` and `AI_BASE_URL` set, `stt`/`tts`/`llm` are
  `live` only while the AI box's `/health` reports that engine true (cached `AI_HEALTH_TTL_S`=30 s; `/readyz` probes
  fresh), else **`unavailable`** (fallbacks in use; frontend badge "AI box unavailable — fallback in use").
  `/readyz.effective_ai` is `live` only when the AI box answered. `/readyz` stays 200 without the AI box.
- **ai-gateway as built** (Session 3, `infra/ai/gateway`): `GET /health` → `{status: "ok"|"degraded", stt, tts, llm,
  models: {stt, tts, llm}}` (HTTP 200 even when degraded); `POST /stt` languages `hi`/`en`, max 5 MB, 413/422/503
  errors, `model` other than the loaded one is served by the loaded one; `POST /tts` `lang` must be `hi`, ≤ 500 chars,
  WAV (Piper `hi_IN-pratham-medium`); `POST /llm/generate` only the configured model (`qwen2.5:3b`), keys limited to
  prompt/system/format/options/keep_alive/template/raw, `stream` forced false, Ollama errors → 502/504. Error envelope
  `{"error": {"code", "message"}}`. Bound to the AI box's private IP only.
- **Prod logging** (Session 3): backend `RedactFilter` removes query strings + track slugs from every log line
  (uvicorn's WS accept line included); Caddy access log redacts `uri` and deletes PIN/cookie/auth/referer headers.
- **Prod layout** (Session 3): `/opt/vaani/{backend.env,deploy.env,ai.env,src/,backups/}`; images
  `vaani-backend:{current,previous}`, `vaani-ai-gateway:{current,previous}` (rollback = re-tag previous);
  compose projects `vaani` (backend box) and `vaani-ai` (AI box); backup timer `vaani-backup.timer` (6 h, keep 28).
- **Container**: `backend/Dockerfile` → non-root uid 10001, port 8000, volume `/data`, `--proxy-headers`
  (`FORWARDED_ALLOW_IPS` defaults to `127.0.0.1`; set it to the Caddy container address/network in compose),
  single worker (in-process event bus).

- **Session 4 additions**:
  - Call prompts: every `speak` object from `/api/call/*` carries `text_hi` (Devanagari, spoken) next to
    `text_hinglish` (shown); `/api/config` adds `call_opening_hi`. Frontends speak `text_hi || text_hinglish`.
  - ai-gateway `/llm/generate`: `LLM_NUM_THREAD` / `LLM_MAX_PREDICT` caps are applied to `options`; a client disconnect
    cancels the Ollama call (HTTP 499 `client_closed`). Prod: 1 thread, 256 tokens, `LLM_TIMEOUT_S=30`.
  - Pages origin is **derived from the deploying repository** (`https://<owner>.github.io/<repo>`, override
    `vars.PAGES_BASE_URL`) and written to `/opt/vaani/deploy.env` as `ALLOWED_ORIGINS` + `FRONTEND_BASE_URL`;
    the prod compose requires both.
  - `deploy-backend` → `frontend-pages` via `workflow_call` (job `pages`); `workflow_run` removed.
  - Dispatch-only `prod-verify.yml` and `ops.yml`; `docker-compose.ai.yml` (full local stack) + `compose-ai-smoke.yml`.
  - Frontend WS: 4 s grace before the offline banner on a dropped socket (simulated outage stays immediate).

## 7. Progress Log
- 2026-11-27 — Introduction session: audit, architecture, EC2 sizing, roadmap written.
- 2026-11-27 — **Session 1 (Backend core) done.** `main` created from `claude/opd-hub-deployment-plan-35g4i0`.
  Built `backend/` (FastAPI + SQLite WAL): env config, schema + seed, raw-text-first dual-pass red-flag engine
  (Hinglish + Devanagari, proximity rules), 5-OPD router, closed question scripts, state machine (priority 1:1 +
  2:1 walk-in:booked interleave, recall cap 2 / +3 positions, referral depth 2 + loop guard, closed-OPD next-day
  priority, day rollover/expiry, same-day dedupe, 1 web booking/phone/OPD/day, OTP), event bus + `/ws/{role}`,
  every §8 endpoint + demo endpoints + 6 injectable scenarios, `/healthz` + `/readyz`, CORS from env, staff PIN
  (fail-closed in production, brute-force limit), STT/TTS/LLM HTTP adapters with DEMO_MODE + 8 s template fallback
  and LLM grounding, retention worker, JSON logs + error envelope, backup/seed scripts.
  **189 pytest tests green on Python 3.11, 3.12 and 3.13**; `docker build` + container `/readyz` verified
  locally (non-root). CI: `.github/workflows/backend-ci.yml` (path-filtered, pinned deps, pytest on 3.11 + 3.12,
  zero-config boot smoke test, docker build + health check).
  Next: Session 2 (static frontend).
- 2026-11-27 — **Session 2 (Static frontend + zero-key Docker Compose) done** on `claude/pensive-archimedes-w0zohd`
  (built on the Session 1 branch `claude/eloquent-ramanujan-8mo3ol`, fast-forwarded; neither merged to `main` yet).
  Backend: `GET /api/config` gained `features` + `app_env` (`tests/test_features.py`, 7 tests; **196 pytest green**).
  No other backend behaviour changed. Frontend (`frontend/`): all 9 screens as static HTML + vanilla ES modules +
  self-hosted CSS (control centre with live pipeline SVG / stations + presence / QR join / split-frame iframes /
  ticker / demo toolbar / Feature-status panel; PWA kiosk with consent, push-to-talk, closed questions, read-back,
  red emergency screen; phone IVR with DTMF + 8 kHz WAV; <100 KB web booking (~28 KB uncompressed, ~14 KB on the
  wire) with demo-OTP banner + 108 blocker; counter with PIN gate, casualty strip, 3 tabs, flagged-only blob-URL
  audio, slip, lookup, backfill; doctor; display with serialized FIFO TTS; zero-PII tracker; admin), shared
  `config.js` / `api.js` / `ws_client.js` (offline + outage banner) / `ui.js` / `audio.js`, `404.html` redirect,
  manifest + service worker. Root `docker-compose.yml` + `infra/local/nginx.conf` + `.env.example` (no secrets);
  README "Quick start". CI: `frontend-pages.yml` (path-filtered, config.js from `vars.API_PUBLIC_URL`, page-weight
  check, `upload-pages-artifact` + `deploy-pages` on `main`) and `compose-smoke.yml` (no .env → `compose up --wait` →
  curl main screen + features → **7 Playwright smoke tests**, all green locally against the compose stack; also
  verified PIN mode, call IVR flow with demo audio, Pages-style `/Vaani-desk/` subpath, zero console errors on all 9
  screens). Local note: the sandbox needed its proxy CA to build the backend image — not needed on GitHub runners.
  Owner actions before Session 3: set **Settings → Pages → Source = GitHub Actions**; add variable `API_PUBLIC_URL`
  (`https://<elastic-ip-with-dashes>.sslip.io`) and secret `STAFF_PIN` when deploying.
  Next: Session 3 (infra & CD).
- 2026-11-27 — **Session 3 (Infra & CD) built** on `claude/gifted-bardeen-ygytcs` (fast-forwarded from the Session 2
  branch `claude/pensive-archimedes-w0zohd`; not merged to `main`). **Not yet deployed** — Claude cannot SSH; the
  owner runs the workflows (see "Owner actions" below).
  `infra/ai/`: Ollama `0.40.18` (digest-pinned, 127.0.0.1:11434) + `ai-gateway` (FastAPI, :9000 on the private IP
  only, faster-whisper base int8, Piper `hi_IN-pratham-medium`, Ollama pass-through; fully pinned deps; models baked
  from `models.lock.json` with size + sha256 checks (strict);
  non-root, read-only, healthcheck; **16 pytest tests** with mocked engines; image built + run in the sandbox
  without models (degraded health, 503s, non-root) — the real-model TTS→STT round trip runs in `infra-ci`).
  `infra/backend/`: prod compose (backend + Caddy `2.10.2-alpine` digest-pinned, auto-HTTPS for `SITE_HOST`, WS proxy,
  redacted access logs, `env_file` /opt/vaani/backend.env required, `vaani-data` volume, `/backups` bind mount,
  fixed Caddy network + `FORWARDED_ALLOW_IPS`, hardening, healthchecks, restart policies), `deploy.sh`
  (pre-deploy backup, `:previous` rollback, local HTTPS check), systemd backup timer. Verified locally with the real
  backend image behind Caddy: `/readyz`, production features (`unavailable` with no AI → `live` with a stub AI),
  PIN 401/200, CORS, WSS-equivalent WS through Caddy (PIN ok / bad PIN 403 / foreign Origin 403), backup into the
  host dir, **no PIN or slug in Caddy or backend logs**, and the failed-health → rollback path of `deploy.sh`.
  `infra/bootstrap/bootstrap.sh` (Docker, log rotation, 2 GB swap, ufw, unattended-upgrades; idempotent).
  Workflows: `deploy-ai.yml`, `deploy-backend.yml` (path-filtered on `main` + dispatch, shared composite action
  `.github/actions/vaani-ssh` with known_hosts pinning + optional fingerprint check + ProxyJump, env files written
  with umask 077, health gates, rollback, masking), `frontend-pages.yml` now also runs after a successful
  `deploy-backend` on `main` (publishes the deployed SHA), new `infra-ci.yml`. actionlint + shellcheck clean.
  Backend (small, tested): truthful prod `features` (`unavailable` state, cached AI health), `/readyz.effective_ai`
  fix, log redaction filter (found during the Caddy test: uvicorn logged `?pin=` on WS accept). **203 backend pytest
  green.** Frontend: badge for `unavailable` only. Root zero-key `docker compose up` re-verified: features all
  simulated + **7/7 Playwright smoke tests green**.
  Owner actions: add secret `STAFF_PIN`, variable `API_PUBLIC_URL`; set the security groups above (AI SG: 22 + 9000
  from `sg-vaani-backend`); confirm the Elastic IP; Settings → Pages → Source = GitHub Actions; merge to `main` (or
  dispatch on the branch) and run `deploy-ai` → `deploy-backend` → `frontend-pages`; then pin the printed host key
  fingerprints as `BACKEND_SSH_FINGERPRINT` / `AI_SSH_FINGERPRINT`.
  Next: Session 4 (verify live & document).
  Follow-up (same session): first `infra-ci` run on GitHub showed the pinned models download and both engines load
  (Piper produced a 140 KB Hindi WAV) but `/stt` → 422: **PyAV 19 removed `av.open(metadata_errors=…)`**, which
  faster-whisper 1.2.1 passes. Pinned `av==18.1.1`; the image build now runs `scripts/selfcheck.py` (decode + resample
  + VAD) so a library break fails the build; STT failures log the exception type; CI prints the `/stt` body.
  Re-run green: real Hindi TTS → STT round trip ("Token number 117, Kamara number 11", conf 0.43 — base mishears
  numbers; read-back covers it). Model sha256 values recorded in `models.lock.json`; builds are now `FETCH_STRICT=1`.
- 2026-11-27 — **First real deploy attempt** (merge of RTYROCKERS/Vaani-desk#1 to `main`). Verified on the boxes: SSH with
  `SECRETKEY`, host-key pinning (TOFU), ProxyJump to the AI box, and bootstrap on both boxes (Docker 29.10.1 installed,
  2 GB swap, ufw active). Both deploys then failed at rsync: it creates only the last path component, and
  `/opt/vaani/src/infra` did not exist. Fix: `mkdir -p` over SSH before each rsync, and bootstrap creates
  `/opt/vaani/src/infra`. frontend-pages: build ok, but the deploy job was rejected before it got a runner. Pages
  settings need checking (Settings → Pages → Source = GitHub Actions; `github-pages` environment must allow `main`).
- 2026-11-27 — **Deployed (Session 3 complete).** After RTYROCKERS/Vaani-desk#2:
  - `deploy-backend` green. Internet gate: Let's Encrypt HTTPS via sslip.io, `/readyz` ready, `app_env=production`,
    `staff_pin=set`, staff API 401 without PIN, CORS for the Pages origin. Backup timer installed.
  - `deploy-ai`: the first attempt timed out backend → AI :9000 (the security group lacked 9000 from the backend; the
    owner added it). Re-run green: gateway `/health` from the backend box =
    `{"status":"ok","stt":true,"tts":true,"llm":true}`; qwen2.5:3b warm-up 3.3 s.
  - `frontend-pages`: green after the owner fixed the Pages settings and re-ran it (config.js from `API_PUBLIC_URL`).
  - Open: the `workflow_run` chain (deploy-backend → frontend-pages) did not fire. Until Session 4 investigates, run
    `frontend-pages` manually after backend URL changes (frontend changes on `main` publish via their own push trigger).
    Pin the host-key fingerprints printed in the deploy logs as `BACKEND_SSH_FINGERPRINT` / `AI_SSH_FINGERPRINT`.
- 2026-11-27 — **Session 4 (Verify & document)** on `claude/vigilant-einstein-2y85a4` (fast-forwarded from
  `claude/gifted-bardeen-ygytcs`, whose Sessions 1–3 were merged to `main` by RTYROCKERS/Vaani-desk#1 and #2; only the
  docs commit "record first successful 2×EC2 deploy" was not on `main`).
  **CI state at start:** latest `main` runs of deploy-ai, deploy-backend, frontend-pages, infra-ci, backend-ci,
  compose-smoke all **green**. The open `workflow_run` issue is confirmed: no frontend-pages run was ever created by
  deploy-backend. The cause can't be determined from the logs. Replaced with a direct `workflow_call` job.
  **Owner-reported problems, diagnosed and fixed (tested):**
  - *"Audio doesn't work in many modes" / slow STT*: the backend abandons the LLM brief after 8 s, but the gateway
    waited up to **120 s** and Ollama kept generating on both vCPUs, starving Whisper and Piper on the 2-vCPU box
    (TTS > 8 s → browser fallback, STT slow). Fix: cancel on client disconnect (pure-ASGI access log so
    `is_disconnected()` works), LLM 1 thread / ≤ 256 tokens. Also: iOS/Safari autoplay (shared audio element unlocked
    on the first tap); kiosk stops its prompt before recording; split-frame iframes get `allow="microphone; autoplay"`;
    **call prompts were romanised Hindi sent to Hindi voices** → now Devanagari `text_hi`.
  - *"Call keypad and mic don't work"*: reproduced in Chromium. Key presses while the IVR spoke were silently
    dropped (`busy`), and the mic stayed disabled until both greetings finished (≈ 15–30 s with slow TTS or browser
    speech). Fix: barge-in for mic and keys, hints instead of silence, timeouts no longer reported as "Server offline".
    New Playwright test with a 10 s fake voice **fails on the old page, passes on the new one**.
  - *"Server keeps going offline"*: any dropped socket (phone lock, Wi-Fi blip, deploy restart) showed the full
    paper-token banner at once, with reconnect backoff up to 10 s. A simulated outage left switched on shows the same
    banner. Fix: 4 s grace + immediate reconnect on visibility/online. Real restarts/OOM kills can now be checked with
    the ops workflow (not yet run, see below).
  **Built:** `infra/verify/prod_verify.py` (34 checks + latencies; `--local`, `--allow-ai-down`, `--reset-db`;
  negative-PIN probes last so a run never locks itself out), `prod-verify.yml` (dispatch only; api + Playwright
  `playwright.prod.config.js` + PIN-limit jobs on two runners), `ops.yml` + `infra/ops/{report,redact}.sh`
  (read-only; redacted; leak check counts PIN / `?pin=` / `/track/<slug>` in the raw text and fails if any),
  `docker-compose.ai.yml` + `compose-ai-smoke.yml`, `docs/DEPLOYMENT.md` (runbook). Repo-agnostic Pages origin
  (for the move to the team repo).
  **Verified here:** backend **205** pytest, gateway **18** pytest, zero-key compose Playwright **8/8**, prod
  E2E **5/5** and verifier **34/34** against a local production-mode stack (APP_ENV=production, PIN, Pages-style
  `/Vaani-desk/` subpath, stub AI) and **31/31 with the AI down** (`--allow-ai-down`: fallbacks reported as WARN),
  `--local` 29/29, redaction filter on sample lines, actionlint + shellcheck, prod compose interpolation. On GitHub:
  backend-ci, infra-ci, compose-smoke, frontend-pages green for the branch. compose-ai-smoke's first run built the
  real gateway, loaded all engines and pulled qwen2.5:3b (1.9 GB), then failed only because `up --wait` treats the
  one-shot pull container's exit as an error. Fixed; **re-run green**: full local stack with real Whisper + Piper +
  qwen2.5:3b, features live, verifier `--local` and browser smoke pass on a clean runner. Deploy jobs that reach the
  boxes (deploy-ai/backend, ops, prod-verify) now declare `environment: production` so the owner can add required
  reviewers. The team stays on RTYROCKERS/Vaani-desk.
  **NOT verified (stated plainly):** no live check reached production in this session. This sandbox can't reach
  `*.github.io` or the API host (egress proxy), Claude can't SSH, and `prod-verify` / `ops` can only be dispatched
  once the workflow files are on the default branch. So `/healthz`, `/readyz`, live features, CORS, WSS with the
  real PIN, real STT/TTS/LLM latencies on the CPU box, cert expiry, backup timer and production log leak checks are
  **pending the owner's first prod-verify + ops runs after merge**. Record their summaries here.
