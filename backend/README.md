# OPD Intake & Flow Hub — Backend (FastAPI + SQLite WAL)

Implements README §4–8 as a JSON/WebSocket API for the static frontend (GitHub Pages).
Boots with **zero secrets**; with no AI box configured every AI step falls back to deterministic templates.

```bash
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
python run.py                      # 0.0.0.0:8000, DEMO_MODE=true, demo logins A0001 … C0001 / demo1234
python -m pytest
APP_ENV=production ADMIN_INITIAL_PASSWORD='change-me-8+' python run.py   # no demo logins; creates admin A0001
```

Docker: `docker build -t opd-backend backend && docker run -p 8000:8000 -v opd-data:/data -e ADMIN_INITIAL_PASSWORD=... opd-backend`
(non-root uid 10001, `uvicorn --host 0.0.0.0 --port 8000 --proxy-headers`, single worker — the event bus and
rate limiter are in-process).

## Layout

| Path | Role |
|---|---|
| `app/config.py` | All settings from env (see `.env.example`). |
| `app/database.py` | SQLite WAL schema (README §5 + `audio_clips`, `meta`), OPD seed. |
| `app/services/rules_engine.py` | Hinglish/Devanagari normaliser, proximity red-flag rules, 5-OPD router. |
| `app/services/question_scripts.py` | Fixed closed questions + Hindi prompts. |
| `app/state_machine.py` | Intake/token lifecycle, interleaving, recall, referrals, rollover/expiry, read models. |
| `app/flows.py` | Channel orchestration (kiosk / call / web / counter / doctor) shared by API and demo injection. |
| `app/event_bus.py`, `app/routers/ws.py` | `/ws/{role}` broadcast with per-role routing. |
| `app/services/ai_client.py` | HTTP adapter to the private AI box (contract below). |
| `app/services/{stt_service,tts_service,llm_worker}.py` | STT/TTS/LLM with DEMO_MODE + fallbacks. |
| `app/services/retention_worker.py` | 30-day audio purge, orphan clips, token expiry, log pruning. |
| `scripts/backup_db.py`, `scripts/seed_demo.py` | Online backup; reset + seed synthetic demo state. |

## Safety & privacy invariants (all covered by tests)

- Red-flag rules run synchronously on **raw text first** (+ normalised text, free-text answers, closed safety
  answers); pass 2 re-runs them on LLM output and upgrades/pulls tokens (`LLM_RULES`).
- `EMERGENCY` intakes can never be confirmed into an OPD queue; `/web` returns `108_BLOCK` (even with a bad OTP),
  `/call` returns `DIAL_108` and refuses DTMF `1`.
- Tokens are issued in <50 ms without waiting for the LLM (8 s hard timeout incl. queueing → template).
- LLM JSON is schema-validated and **grounded**: items whose specific words are not in the patient's words
  (e.g. invented allergies/conditions) are dropped.
- Family phone lookup is counter-only (PIN). `/web` responses contain no history. `/display` and `/track` are
  numbers/rooms only, no time estimates. Event messages never include names or phones (staff-only payloads
  carry the caller number).
- Track slugs: `secrets.token_urlsafe(9)` (72-bit). Audio auto-deleted after `RETENTION_DAYS` (30).

## Auth model

Personal accounts with role codes (`C0001` patient household, `D0001` doctor, `S0001` staff, `A0001` admin):
scrypt password hashes (per-user salt), opaque session tokens (`Authorization: Bearer …`; only the SHA-256 is
stored; 12 h for staff/doctor/admin, 30 days for patients; logout revokes). Login: 10 tries / 10 min per IP+login,
5 wrong passwords lock the account for 15 min. Role checks: counter → STAFF with the COUNTER desk, pharmacy →
PHARMACY desk, emergency desk → EMERGENCY desk, `/api/doctor/*` → DOCTOR (own department only), admin /
analytics / demo → ADMIN (ADMIN passes every check). 401 without a session, 403 for the wrong role. Staff
WebSockets (`counter`, `pharmacy`, `emergency`, `doctor`, `admin`, `monitor`) need `?token=` or a first message
`{"type":"auth","token":…}`. The first admin comes from `ADMIN_INITIAL_PASSWORD`; demo accounts only outside
production. (Replaces the old shared `STAFF_PIN`.) Public: kiosk/call/web intake (rate-limited),
display, track, config, scripts, TTS, health. WebSocket `Origin` must be in `ALLOWED_ORIGINS`.

## Endpoints

Everything in README §8, plus: `GET /healthz` (liveness), `GET /readyz[?strict=1]` (DB; AI reported, required only
with `strict`), `GET /api/config` (incl. `features`, below), `GET /api/opds`, `GET /api/scripts`, `/api/auth/*` (register, login, OTP login, forgot/reset, me, logout), `/api/me/family`,
`/api/me/visits`, `/api/admin/users`, `POST /api/tts`
(WAV or `204 X-TTS-Fallback: browser`), `GET /api/qr?path=/kiosk.html`, `GET /api/events/recent`,
`GET /api/display/announcements?after=<seq>`, `GET /api/demo/scenarios`, `POST /api/admin/retention/run`.
HTML routes from the spec are served by the static frontend instead (Session 2). Errors are always
`{"error": {"code", "message", "request_id", ...}}`. Interactive docs at `/docs` when `ENABLE_DOCS=true`.

Status additions to the spec: intake `IN_PROGRESS` (phone call awaiting DTMF); token `SCHEDULED`
(next-day priority referral to a closed OPD, activated at rollover at the front of the priority lane) and
`REMOVED_EMERGENCY` (pulled by LLM pass 2). Token numbers are per-OPD ranges (MED 101…, ORTHO 201…, ENT 301…,
GYN 401…, PAED 501…), reset daily.

## AI box contract (ai-gateway, Session 3)

`AI_BASE_URL=http://<AI_PRIVATE_IP>:9000`

| Call | Request | Response |
|---|---|---|
| `GET /health` | — | `{"status":"ok"\|"degraded","stt":bool,"tts":bool,"llm":bool,"models":{…}}` (implemented in `infra/ai/gateway`) |
| `POST /stt` | multipart `file`, `language=hi`, `model` | `{"text","confidence","language","duration_s"}` |
| `POST /tts` | JSON `{"text","lang":"hi"}` | `audio/wav` |
| `POST /llm/generate` | JSON `{"model","prompt","format":"json","stream":false,"options"}` | Ollama `/api/generate` body (`{"response": "<json>"}`) |

## `GET /api/config` → `features`

Drives the "key not set — demo simulation" badges. Values never contain hosts, URLs or secrets.

| Key | Values |
|---|---|
| `stt`, `tts`, `llm` | `live` (AI_BASE_URL set, DEMO_MODE off **and** the AI box's `/health` reports that engine up — probed at most every `AI_HEALTH_TTL_S`=30 s, `/readyz` always probes fresh) · `unavailable` (AI box configured but down / engine not loaded → template / browser fallbacks) · `demo_simulation` (DEMO_MODE on — the zero-config default; never probes) · `not_configured` (DEMO_MODE off, AI_BASE_URL empty → same fallbacks) |
| `sms_otp` | `live` (WhatsApp configured) · `demo_simulation` (OTP shown on screen, never in production) · `not_configured` (production without WhatsApp) |
| `accounts` | `demo_accounts` (demo logins seeded — never in production) · `ready` (an active admin exists) · `no_admin` (set `ADMIN_INITIAL_PASSWORD` and restart) |
| `telephony` | `browser_simulator` (no SIP trunk; `/call` page) |

Follows the runtime `POST /api/demo/mode` toggle. Covered by `tests/test_features.py`.

## Logging

JSON lines on stdout. A handler-level `RedactFilter` (`app/logging_setup.py`) strips query strings and
`/track/<slug>` from **every** record, including uvicorn's own `WebSocket /ws/counter?pin=… [accepted]` line
(`tests/test_log_redaction.py`). In production Caddy's access log is filtered the same way (`infra/backend/Caddyfile`).
