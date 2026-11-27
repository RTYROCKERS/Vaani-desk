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

Region: **ap-south-1 (Mumbai)**. Both instances in the **same VPC and same Availability Zone**.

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
| `EC2_SSH_KEY` | secret | private deploy key (ed25519) |
| `BACKEND_HOST` | variable | backend Elastic IP or hostname |
| `AI_HOST` | variable | AI box public IP (for deploy only) |
| `AI_PRIVATE_IP` | variable | AI box private IP (backend → AI traffic) |
| `EC2_USER` | variable | `ubuntu` |
| `API_PUBLIC_URL` | variable | `https://<backend hostname>` |
| `STAFF_PIN` | secret | PIN for staff screens (written to backend `.env` at deploy) |

## 5. Session roadmap

| Session | Scope | Done when |
|---|---|---|
| **1 — Backend core** | FastAPI app per README §4–8: config, SQLite WAL, rules engine (dual-pass), question scripts, state machine (interleave, recall cap, referral loop guard, dedupe, anti-tout), event bus + `/ws/{role}`, all REST APIs, demo endpoints, `/healthz` + `/readyz`, CORS from env, staff PIN, AI adapters with DEMO/fallback, retention worker, pytest suite, backend `Dockerfile`, CI test workflow. | `pytest` green, `docker build` ok, app boots with zero keys. |
| **2 — Static frontend** | All 9 screens as static HTML/vanilla JS under `frontend/`, `config.js` with `API_BASE`/`WS_BASE`, `/track` via `track.html?s=<slug>` + `404.html` redirect, PWA manifest, `<100 KB` `/web`, outage banner, Pages workflow (`actions/deploy-pages`), local dev against backend. | Works against local backend; Pages workflow builds. |
| **3 — Infra & CD** | `infra/ai/` (Ollama + ai-gateway compose, GPU/CPU variants), `infra/backend/` (app + Caddy compose), bootstrap scripts, `deploy-backend.yml` and `deploy-ai.yml` (path-filtered, SSH via secret, health-check gate, masked secrets), frontend deploy wired to `API_PUBLIC_URL`. Owner provisions EC2 before this session. | Both boxes deployed by Actions; `https://<host>/healthz` 200. |
| **4 — Verify & document** | Live checks: Pages URL, health, CORS, WSS, DB, STT/LLM round-trip, Playwright E2E against prod, log review, fixes, `DEPLOYMENT.md` (architecture, URLs, secrets, redeploy, troubleshooting, env updates), backup/runbook. | All checks verified and recorded. |

## 6. Decisions still open
1. GitHub Pages on private repo: upgrade plan, make public, or separate public frontend repo.
2. AI box: GPU (`g4dn.xlarge`) or CPU (`c7i.2xlarge`).
3. Hostname: own domain or sslip.io/DuckDNS.

## 7. Progress Log
- 2026-11-27 — Introduction session: audit, architecture, EC2 sizing, roadmap written.
