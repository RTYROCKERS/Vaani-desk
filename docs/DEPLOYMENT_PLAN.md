# OPD Intake & Flow Hub — Deployment Plan & Session Roadmap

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

`sg-vaani-backend`
- 22/tcp — from GitHub Actions + your IP (see "Deploy access" below)
- 80/tcp, 443/tcp — 0.0.0.0/0 (Caddy, Let's Encrypt HTTP-01)

`sg-vaani-ai`
- 22/tcp — your IP only (+ GitHub Actions if AI deploys are automated)
- 11434/tcp, 9000/tcp — **source = sg-vaani-backend** (never 0.0.0.0/0)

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
| `API_PUBLIC_URL` | variable | `https://<elastic-ip-with-dashes>.sslip.io` (default) or own domain — to add in Session 3 |
| `STAFF_PIN` | secret | PIN for staff screens (written to backend `.env` at deploy) — to add in Session 3 |

(`EC2_SSH_KEY` / `AI_HOST` from the first draft are replaced by `SECRETKEY` + jump-host deploys.)

### Backend runtime env (written to `/opt/vaani/backend.env` on the backend box in Session 3)

`APP_ENV=production`, `STAFF_PIN` (secret), `AI_BASE_URL=http://<AI_PRIVATE_IP>:9000`, `DEMO_MODE=false`,
`ALLOWED_ORIGINS=https://rtyrockers.github.io`, `FRONTEND_BASE_URL=https://rtyrockers.github.io/Vaani-desk`,
`DATA_DIR=/data` (Docker volume), `WHISPER_MODEL=base`, `OLLAMA_MODEL=qwen2.5:3b`, `LLM_TIMEOUT_S=8`,
`ENABLE_DOCS=false` (optional), `DEMO_OTP_VISIBLE=true` (no SMS provider). Full list: `backend/.env.example`.

## 5. Session roadmap

| Session | Scope | Done when |
|---|---|---|
| **1 — Backend core** | FastAPI app per README §4–8: config, SQLite WAL, rules engine (dual-pass), question scripts, state machine (interleave, recall cap, referral loop guard, dedupe, anti-tout), event bus + `/ws/{role}`, all REST APIs, demo endpoints, `/healthz` + `/readyz`, CORS from env, staff PIN, AI adapters with DEMO/fallback, retention worker, pytest suite, backend `Dockerfile`, CI test workflow. | `pytest` green, `docker build` ok, app boots with zero keys. |
| **2 — Static frontend** | All 9 screens as static HTML/vanilla JS under `frontend/`, `config.js` with `API_BASE`/`WS_BASE`, `/track` via `track.html?s=<slug>` + `404.html` redirect, PWA manifest, `<100 KB` `/web`, outage banner, Pages workflow (`actions/deploy-pages`), local dev against backend. | Works against local backend; Pages workflow builds. |
| **3 — Infra & CD** | `infra/ai/` (Ollama + ai-gateway compose, GPU/CPU variants), `infra/backend/` (app + Caddy compose), bootstrap scripts, `deploy-backend.yml` and `deploy-ai.yml` (path-filtered, SSH via secret, health-check gate, masked secrets), frontend deploy wired to `API_PUBLIC_URL`. Owner provisions EC2 before this session. | Both boxes deployed by Actions; `https://<host>/healthz` 200. |
| **4 — Verify & document** | Live checks: Pages URL, health, CORS, WSS, DB, STT/LLM round-trip, Playwright E2E against prod, log review, fixes, `DEPLOYMENT.md` (architecture, URLs, secrets, redeploy, troubleshooting, env updates), backup/runbook. | All checks verified and recorded. |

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
- **ai-gateway** (Session 3 builds it on the AI box, port 9000, private only):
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
- **Container**: `backend/Dockerfile` → non-root uid 10001, port 8000, volume `/data`, `--proxy-headers`
  (`FORWARDED_ALLOW_IPS` defaults to `127.0.0.1`; set it to the Caddy container address/network in compose),
  single worker (in-process event bus).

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
