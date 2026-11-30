# OPD Intake & Flow Hub: Deployment & Operations

The runbook for the production deployment (GitHub Pages + 2 × EC2) and for the two local modes.
Nothing here is needed for the judges' zero-key demo (`docker compose up`). The repository is public, so
**no IP addresses, hostnames that contain IPs, keys or PINs are ever committed**. They live only in GitHub Actions
secrets/variables and in `/opt/vaani/*.env` on the boxes.

Contents: [1 Architecture](#1-architecture) · [2 URLs](#2-urls) · [3 Secrets & variables](#3-secrets--variables) ·
[4 First-time setup](#4-first-time-setup) · [5 Redeploy](#5-redeploy-ai--backend--pages) · [6 Rollback](#6-rollback) ·
[7 Changing settings](#7-changing-settings) · [8 Backups & restore](#8-backups--restore) ·
[9 Verify & observe](#9-verify--observe) · [10 Troubleshooting](#10-troubleshooting) · [11 Cost](#11-cost) ·
[12 Run everything locally](#12-run-everything-locally) · [13 Team repo & access](#13-team-repo--access)

---

## 1. Architecture

```
 Patients / staff browsers                         GitHub
 ┌──────────────────────────────┐   static files   ┌──────────────────────────────┐
 │ kiosk · call · web · counter │ ◀─────────────── │ GitHub Pages /Vaani-desk/    │
 │ doctor · display · track …   │                  │ (frontend/, config.js from   │
 └──────────────┬───────────────┘                  │  vars.API_PUBLIC_URL)        │
     HTTPS REST │ WSS /ws/{role}                   └──────────────────────────────┘
                ▼
 ┌─────────────────────── Backend box (t3.small, Elastic IP, sg-vaani-backend) ──────────────────────┐
 │ Caddy 2.10 :80/:443  (Let's Encrypt for SITE_HOST, WS proxy, redacted access log)                 │
 │   └─▶ backend (FastAPI, 1 worker, SQLite WAL on volume vaani_vaani-data, not published)          │
 │ systemd vaani-backup.timer → /opt/vaani/backups every 6 h                                         │
 └──────────────────────────────────────────────┬────────────────────────────────────────────────────┘
                     private network, :9000 only│ (sg-vaani-ai allows 9000 + 22 from sg-vaani-backend)
 ┌──────────────────────────── AI box (CPU, 2 vCPU / 8 GB, sg-vaani-ai) ──────────────────────────────┐
 │ ai-gateway :9000 on the private IP → faster-whisper base (STT) · Piper hi_IN (TTS) · Ollama        │
 │ Ollama qwen2.5:3b on 127.0.0.1:11434 (LLM brief: 1 thread, cancelled when the backend gives up)    │
 └────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

* **The patient path never waits for AI.** Tokens are issued in milliseconds. The LLM brief runs in the
  background with an 8 s limit, then falls back to a template. If TTS fails, the browser speaks the text.
  If STT fails, the clerk listens to the clip.
* If the AI box is stopped, every screen keeps working. Feature badges show "AI box unavailable — fallback in use".
* Deploys run only from GitHub Actions over SSH (key `SECRETKEY`). The AI box is reached through the backend box
  as a jump host. Details of the files on each box: `infra/README.md`.

## 2. URLs

| What | Where |
|---|---|
| Frontend (all screens) | https://rtyrockers.github.io/Vaani-desk/ (control centre). Screens: `kiosk.html`, `call.html`, `web.html`, `counter.html` (PIN), `doctor.html` (PIN), `display.html`, `track.html?s=…`, `admin.html` (PIN) |
| API | `vars.API_PUBLIC_URL`, normally `https://<elastic-ip-with-dashes>.sslip.io` (visible only in Actions variables and in the deployed `js/config.js`) |
| Health | `<API>/healthz` (liveness) · `<API>/readyz` (DB + AI reachability) · `<API>/api/config` (feature badges) |
| AI gateway | `http://<AI_PRIVATE_IP>:9000/health`, private network only, never public |

## 3. Secrets & variables

Settings → Secrets and variables → Actions.

| Name | Kind | Used by | Value |
|---|---|---|---|
| `SECRETKEY` | secret | deploy-ai, deploy-backend, ops | Private key (.pem) of the AWS key pair on both boxes |
| `ADMIN_INITIAL_PASSWORD` | secret | deploy-backend (→ `/opt/vaani/backend.env`), ops (leak check only) | Creates admin `A0001` on startup **only when no admin exists**; ≥ 8 chars, no spaces/quotes/`$`/`\`. Optional `ADMIN_INITIAL_PHONE` (secret) sets A0001's phone number. |
| `VERIFY_PASSWORD` (+ variable `VERIFY_LOGIN`, default `A0001`) | secret | prod-verify | Password of an ADMIN account used by the live checks |
| `TEXTBEE_API_KEY` (+ optional `TEXTBEE_DEVICE_ID`) | secret | deploy-backend (→ `/opt/vaani/backend.env`) | TextBee SMS gateway key. Sends the 4-digit OTP (`/web` booking, registration, password reset) and booking / token / ambulance SMS. **Needed in production**: production never shows the OTP on screen, so without it nobody can register or book on `/web`. |
| `GROQ_API_KEY` | secret (optional) | deploy-backend (→ `/opt/vaani/backend.env`) | Groq Whisper API key. Set: speech-to-text tries Groq first (8 s timeout) and falls back to faster-whisper on the AI box. Unset: AI box only. Patient audio is sent to Groq when set. |
| `BACKEND_HOST` | variable | deploy-*, ops | Backend Elastic IP |
| `AI_PRIVATE_IP` | variable | deploy-*, ops | AI box **private** IP |
| `EC2_USER` | variable | deploy-*, ops | `ubuntu` |
| `API_PUBLIC_URL` | variable | deploy-backend, frontend-pages, prod-verify, ops | `https://<host>`, no path or port |
| `BACKEND_SSH_FINGERPRINT` | variable (recommended) | all SSH workflows | `SHA256:…` ed25519 host key, printed as a warning by the first deploy |
| `AI_SSH_FINGERPRINT` | variable (recommended) | deploy-ai, ops | Same for the AI box |

On the boxes (written by the workflows, never committed):

| File | Content | Mode |
|---|---|---|
| `/opt/vaani/backend.env` | `ADMIN_INITIAL_PASSWORD` (+ TextBee SMS key, optional phone, Groq key), `AI_BASE_URL=http://<AI_PRIVATE_IP>:9000` | 600 |
| `/opt/vaani/deploy.env` | `SITE_HOST=<host of API_PUBLIC_URL>` | 600 |
| `/opt/vaani/ai.env` | `AI_BIND_IP=<AI private IP>` | 600 |

All other production settings are fixed and reviewable in `infra/backend/docker-compose.yml` (`APP_ENV=production`,
`DEMO_MODE=false`, `ALLOWED_ORIGINS=https://rtyrockers.github.io`, `FRONTEND_BASE_URL=…/Vaani-desk`, `LLM_TIMEOUT_S=8`,
`ENABLE_DOCS=false`, `FORWARDED_ALLOW_IPS=172.30.10.0/24`) and `infra/ai/docker-compose.yml`.

## 4. First-time setup

1. **EC2.** Backend: Ubuntu 24.04, t3.small (2 GB), 20–30 GB gp3, **Elastic IP**. AI: Ubuntu 24.04, ≥ 2 vCPU / 8 GB
   (CPU), 40–60 GB gp3. Use the same key pair on both; put its private key in `SECRETKEY`.
2. **Security groups.**
   * `sg-vaani-backend`: 22/tcp from anywhere (key-only; GitHub runner IPs change), **80/tcp and 443/tcp (+443/udp)
     from 0.0.0.0/0** (Let's Encrypt HTTP-01 + users).
   * `sg-vaani-ai`: **22/tcp and 9000/tcp with source = `sg-vaani-backend`**. Never open 9000 or 11434 to the internet.
3. **Variables/secrets** from §3. `API_PUBLIC_URL` = `https://<elastic-ip-with-dashes>.sslip.io` (for example
   `203-0-113-7.sslip.io`, a documentation address) or your own domain with an A record pointing to the Elastic IP.
4. **Pages.** Settings → Pages → Source = **GitHub Actions**. The `github-pages` environment must allow `main`.
5. **Deploy** in order: Actions → `deploy-ai` → Run workflow; then `deploy-backend` (it publishes Pages at the end).
   The bootstrap step (Docker, 2 GB swap, ufw, unattended upgrades) runs automatically and is idempotent.
6. **Pin the host keys.** Copy the `SHA256:…` values from the first run's warnings into `BACKEND_SSH_FINGERPRINT`
   and `AI_SSH_FINGERPRINT`.
7. **Verify.** Run `prod-verify` (§9).

## 5. Redeploy (AI → backend → Pages)

| Change in … | Runs automatically on push to `main` | Manual |
|---|---|---|
| `infra/ai/**` | `deploy-ai` | Actions → deploy-ai → Run workflow |
| `backend/**`, `infra/backend/**` | `deploy-backend`, then its `pages` job | Actions → deploy-backend → Run workflow |
| `frontend/**` | `frontend-pages` | Actions → frontend-pages → Run workflow |
| `infra/bootstrap/**`, `.github/actions/vaani-ssh/**` | both deploys | — |

For a full rollout, run **deploy-ai first** (the backend health gate reports AI status), then **deploy-backend**.
deploy-backend re-publishes Pages itself, so `config.js` always matches `API_PUBLIC_URL`. Each deploy takes a DB
backup, keeps the old image as `:previous`, health-checks from the internet, and **rolls back automatically** if
that check fails.

## 6. Rollback

* **Automatic:** a failed health gate in deploy-backend/deploy-ai re-tags `:previous` and restarts it. The data
  volume is not touched.
* **To an older commit:** Actions → deploy-backend (or deploy-ai) → Run workflow → *Use workflow from* a branch or
  tag that points at the good commit (for example `git tag good-2026-11-27 <sha> && git push origin good-2026-11-27`).
* **Instant, by the owner over SSH** (Claude sessions cannot SSH):
  `ssh ubuntu@<backend> 'bash /opt/vaani/src/infra/backend/deploy.sh rollback'`.
  For the AI box, use `ssh -J ubuntu@<backend> ubuntu@<ai-private-ip> 'bash /opt/vaani/src/infra/ai/deploy.sh rollback'`.
  Only one level back is kept (`:previous`).
* **Frontend:** re-run frontend-pages from an older ref (same *Use workflow from* selector).

## 7. Changing settings

* **Secret or variable** (`ADMIN_INITIAL_PASSWORD`, `API_PUBLIC_URL`, IPs): edit it in Settings, then run **deploy-backend**. It
  rewrites `/opt/vaani/backend.env` and `deploy.env` and re-publishes Pages. Changing `API_PUBLIC_URL` to a new host
  makes Caddy request a new certificate on the next start.
* **New AI private IP** (box replaced, or stopped and started without a fixed IP): update `AI_PRIVATE_IP`, run
  deploy-ai, then deploy-backend.
* **Fixed settings** (timeouts, origins, models): edit `infra/backend/docker-compose.yml` or `infra/ai/docker-compose.yml`
  in a PR. Merging to `main` redeploys.
* **Whisper `small`** (more accurate, about 2–3× slower on CPU): add the `small` files with their size + sha256 to
  `infra/ai/gateway/models.lock.json` (`infra-ci` prints them), set `WHISPER_MODEL: small` in both
  `infra/ai/docker-compose.yml` and `infra/backend/docker-compose.yml`, then deploy AI → backend.
* **LLM threads**: `LLM_NUM_THREAD` (default 1 on the 2-vCPU box) can go in `/opt/vaani/ai.env`. Raising it makes
  briefs faster but slows STT/TTS while a brief is generating.

## 8. Backups & restore

* **Automatic:** `vaani-backup.timer` every 6 h, plus one before every backend deploy. Online SQLite backups with an
  integrity check go to `/opt/vaani/backups/hospital-YYYYmmdd-HHMMSS.db`, and the newest 28 are kept (7 days).
  Check them with the **ops** workflow (section "backup timer" / "latest backups").
* **Off-box copy (recommended before a demo):** `scp ubuntu@<backend>:/opt/vaani/backups/<newest>.db .`
* **Restore** (owner, on the backend box):

  ```bash
  cd /opt/vaani/src/infra/backend
  docker compose --env-file /opt/vaani/deploy.env stop backend
  docker run --rm -v vaani_vaani-data:/data -v /opt/vaani/backups:/b alpine sh -c \
    'cp /b/<file>.db /data/hospital.db && rm -f /data/hospital.db-wal /data/hospital.db-shm && chown 10001:10001 /data/hospital.db'
  docker compose --env-file /opt/vaani/deploy.env up -d --wait
  ```
  Then run prod-verify (or open `/readyz`). Audio clips live in the same volume and are not part of the DB backup.
  They expire after 30 days anyway.
* **Demo reset** (synthetic data only): control centre → *Reset Demo DB* (PIN).

## 9. Verify & observe

| Workflow | When | What |
|---|---|---|
| **prod-verify** (dispatch only) | After every deploy, and before a demo | `infra/verify/prod_verify.py`: healthz/readyz, features live, CORS from the Pages origin, staff 401, WSS monitor/counter?pin/bad PIN/foreign Origin, Hindi TTS→STT round trip, kiosk → counter → doctor → display, LLM brief latency, tracker, web booking + 108, simulated outage (switched off again), PIN brute-force limit per IP. Then Playwright E2E on the Pages site. Latencies appear in the run summary. Options: `reset_db`, `allow_ai_down`, `browser_e2e`, `pin_limit`. |
| **ops** (dispatch only, read-only) | When something looks wrong | compose ps, restarts/OOM kills, docker stats, last N log lines per service, memory/swap/disk, backup timer + latest backup, TLS expiry, gateway health, loaded model. Output is redacted, and a **leak check** fails the run if the raw logs contain the PIN, `?pin=`/`?s=` or `/track/<slug>`. |
| infra-ci / backend-ci / compose-smoke / compose-ai-smoke | On push | Unit tests, image builds, zero-key Playwright smoke, full local AI stack |

prod-verify writes synthetic records (names "Prod Verify…"/"Prod E2E…"). Its doctor step calls the ORTHO queue up
to its own token. Run it **before** a demo, or tick `reset_db`, which resets first and re-seeds the sample queues
afterwards.

## 10. Troubleshooting

| Symptom | Likely cause → fix |
|---|---|
| deploy-backend: "`/readyz` did not become ready" | DNS/sslip.io or certificate. sslip.io must resolve to the Elastic IP (the dashed name must match it exactly). SG must allow **80 and 443 from 0.0.0.0/0** (HTTP-01). Let's Encrypt limits duplicate certificates to 5 per week per host. The `vaani_caddy-data` volume keeps the certificate across deploys, so don't delete it. Look at the Caddy logs in **ops**. |
| deploy-ai: health from the backend times out | `sg-vaani-ai` lacks **9000/tcp from sg-vaani-backend**, or the AI box's private IP changed (update `AI_PRIVATE_IP`). |
| SSH step: "ssh-keyscan returned nothing" / fingerprint mismatch | Box stopped, port 22 closed, or the box was rebuilt (new host key: update `*_SSH_FINGERPRINT`). |
| Badges show "AI box unavailable — fallback in use" | AI box stopped or gateway still loading (`/health` → `degraded` for ~1 min after start). Start the box, wait, and re-run deploy-ai if needed. Everything keeps working on fallbacks. |
| Audio silent / robotic | (a) The display needs **Enable Audio** once per page load (browser autoplay rules). On iPhone/iPad, tap Dial / Consent first. (b) TTS fell back to browser speech because Piper was slow or down; the device needs a Hindi (hi-IN) voice. (c) Before Session 4, LLM generations kept both vCPUs busy for up to 120 s and starved Whisper/Piper. This is fixed: abandoned generations are cancelled and the LLM uses 1 thread. |
| Mic does not work | Pages is HTTPS, so mic access is allowed. The browser must have permission (lock icon → Microphone → Allow). In the control centre's split frames the iframes now allow the mic. If permission is denied, the call page sends demo audio and says so. |
| Call keypad "does nothing" | Fixed in Session 4: keys and mic now work while the IVR is still speaking (barge-in). Keys only act when 1/2/0 are highlighted, i.e. after you speak; otherwise the screen shows a hint. |
| Banner "SERVER OFFLINE — USE PAPER TOKEN BOOK" | (1) **Simulated outage left on**: control centre → toggle outage off (status bar says "Simulated outage"). (2) Real disconnect for > 4 s (deploy restart, Wi-Fi, phone screen lock). The client reconnects automatically and at once when the tab becomes visible. (3) Pages built without `API_PUBLIC_URL`: re-run frontend-pages. (4) Backend restarting: check restarts/OOM in **ops**. |
| HTTP 401 on staff screens | Not logged in, or the session expired (12 h for staff). Log in again with your own ID (`S0001`, `D0002` …). Nobody can log in on a fresh server until `ADMIN_INITIAL_PASSWORD` was set before its first start; the admin then creates staff under **Admin → People**. Forgotten password: `/forgot` (WhatsApp OTP to the account's phone) or the admin resets it. |
| HTTP 429 | **PIN**: 10 wrong PINs per client IP in 5 min locks that IP for 5 min (also for the right PIN). Wait, or restart the backend. **Intake**: kiosk STT 30/min, web booking 20 per 10 min per IP; devices behind one NAT share these. |
| WebSocket closes 4403 | The page's Origin is not in `ALLOWED_ORIGINS` (prod: only `https://rtyrockers.github.io`). Local tests from another origin are refused by design. 4401 = staff role without/with a wrong PIN. |
| CORS error in the console | Same Origin rule. `ALLOWED_ORIGINS` must contain the scheme + host, without a path. |
| Disk full | Docker build cache. Run `docker system prune -f` on the box (owner). ops shows `docker system df`. |

## 11. Cost

Rough on-demand (us-east-1): backend t3.small ≈ $0.02/h (~$15/month) + Elastic IP (free while attached to a running
instance, charged when the instance is stopped). AI box with 2 vCPU / 8 GB ≈ $0.08–0.10/h. **Stop the AI box when
you are not demoing**: the hub keeps working on fallbacks, and the badges say so. After starting it again, if the
private IP changed, update `AI_PRIVATE_IP` and run deploy-ai → deploy-backend. EBS volumes are billed while stopped
(≈ $0.08/GB-month). Set an AWS Budget alert.

## 12. Run everything locally

| Mode | Command | AI | Keys |
|---|---|---|---|
| **Zero-key demo** (judges) | `docker compose up --build` → http://localhost:8080 | Deterministic simulations, labelled | none |
| **Full local stack with real AI** | `docker compose -f docker-compose.yml -f docker-compose.ai.yml up --build` → http://localhost:8080 | Whisper + Piper + qwen2.5:3b on your machine | none |

The full stack needs ≈ 8 GB RAM and ≈ 8 GB disk. The first build downloads ≈ 0.4 GB of speech models (sha256-pinned),
and the first start pulls the ≈ 1.9 GB LLM (`ollama-pull` service). Badges turn "live" when all engines are loaded.
On a 2-core machine set `LLM_NUM_THREAD=1` in a root `.env`. Stop with the same command plus `down` (add `-v` to delete
the demo DB and the downloaded LLM). `compose-ai-smoke.yml` proves this mode on a clean GitHub runner.

## 13. Team repo & access

The deployment is **repo-agnostic**: deploy-backend derives the Pages origin from the repository it runs in
(`https://<owner>.github.io/<repo>`), so the same code works from a fork or a moved copy.

**Moving to a new repository** (the new repo's *owner* must do the starred steps; collaborators can't):
1. Push the full history: `git push <new-remote> <branch>`, then merge it to `main` via a PR.
2. ★ Settings → Secrets and variables → Actions: re-create `SECRETKEY`, `ADMIN_INITIAL_PASSWORD`, `VERIFY_PASSWORD` (secrets) and `BACKEND_HOST`,
   `AI_PRIVATE_IP`, `EC2_USER`, `API_PUBLIC_URL`, `BACKEND_SSH_FINGERPRINT`, `AI_SSH_FINGERPRINT` (variables).
   GitHub never shows secret values again, so copy them from your own safe store, never from a PDF or chat.
   Recommended: put the secrets in **Settings → Environments → `production`** with *Required reviewers* = the lead.
   Then no deploy/ops/prod-verify run can touch the EC2 boxes without approval.
3. ★ Settings → Pages → Source = GitHub Actions.
4. Run deploy-ai → deploy-backend from the new repo. The backend then allows the **new** Pages origin only, so the
   old Pages site stops working against the API. That's expected.
5. Run prod-verify, then disable the deploy workflows in the old repo (Actions → workflow → ⋯ → Disable) so two repos
   never deploy to the same boxes.

**Team access, least privilege:**
* Teammates don't need SSH or AWS console access to develop: run locally (§12), open PRs, and CI tests everything.
  Deploys and ops reports run through Actions, which use the secrets without revealing them.
* If someone needs SSH, they generate their own key (`ssh-keygen -t ed25519`), and the lead appends the public key
  to `~/.ssh/authorized_keys` on the box. Never share the `.pem`. Remove the key when they leave.
* If someone needs the AWS console, create an IAM user for them (for example with EC2 start/stop rights only). Never share
  root credentials.
* Write access to a repo with deploy secrets means being able to run a workflow that uses them. The
  `production` environment with required reviewers is what stops that from happening silently.
* Rollback anchor: the old repository (or a tag such as `pre-move-2026-11-27`) keeps the exact deployed code.
