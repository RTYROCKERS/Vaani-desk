# OPD Intake & Flow Hub

> **A channel-agnostic, local-first OPD registration, safety-escalation, and queue management hub for Indian government and district hospitals.**  
> **Zero recurring AI API fees · Starts with zero secret keys · Single on-site FastAPI + SQLite (WAL) server · Full human-in-the-loop control.**

---

## Quick start (judges): `docker compose up` → http://localhost:8080

```bash
git clone https://github.com/RTYROCKERS/Vaani-desk.git
cd Vaani-desk
docker compose up --build
```

Open **http://localhost:8080** — a simple welcome screen: a big red **Emergency** (call 108 / request an
ambulance, no login), **Log in** and **Register**. After logging in, everyone lands on **one screen for their role**
(table below). Public screens need no login: `/kiosk`, `/call`, `/web`, `/display`, `/track/<slug>`, `/emergency`.
The API runs on http://localhost:8000.

* **No `.env` file and no keys are needed** — none are committed. Speech-to-text, text-to-speech, the LLM brief
  and SMS OTP run as deterministic simulations (the OTP is shown on screen), each shown with a **"key not set — demo simulation"** badge in the
  control centre’s *Feature status* panel (`GET /api/config` → `features`).
* Everyone logs in to **one screen for their role** (see *Who uses what* below). The local demo seeds demo
  accounts — `A0001` admin, `D0001`/`D0002` doctors, `S0001` counter, `S0002` pharmacy, `S0003` emergency desk,
  `C0001` patient — all with password `demo1234` (shown on the login page; never created in production).
  Emergency help (`/`, `/emergency`) never needs a login.

> **Migration from `STAFF_PIN`:** the shared staff PIN is gone. Staff screens now need a personal account
> (`Authorization: Bearer <session>` from `POST /api/auth/login`; WebSockets take `?token=`). Remove `STAFF_PIN`
> from your `.env` / secrets and set **`ADMIN_INITIAL_PASSWORD`** (≥ 8 chars, optional `ADMIN_INITIAL_PHONE`)
> once: on startup, if no admin exists, `A0001` is created with it. The admin then creates doctors and staff under
> **Admin → People**. In `APP_ENV=production` there are no demo accounts.
* **Opening it from another device** (a phone or laptop on the same Wi-Fi): on the same computer nothing needs
  setting, but other devices need the computer's LAN IP allowed. Put a `.env` next to `docker-compose.yml`
  (replace `192.168.1.50` with that computer's IP), then run `docker compose up` again:
  ```bash
  FRONTEND_BASE_URL=http://192.168.1.50:8080
  ALLOWED_ORIGINS=http://192.168.1.50:8080,http://localhost:8080,http://127.0.0.1:8080
  ```
  Without it, the page from another device can't reach the API (its address isn't allowed), and QR codes and tracker
  links point to `localhost`. Give the computer a fixed IP so printed QR codes keep working. The production deploy
  (GitHub Pages) sets both values itself.
* Synthetic demo data only. Log in as `A0001` → control centre (`/control`): **Reset Demo DB** / **Inject scenario** drive the flow.
* **Demo traffic (for a demo video or a live judge session):** log in as an admin → Control Centre → **Start demo
  traffic**. Bot doctors (3 cabins per department), counter / pharmacy / emergency staff and a steady stream of bot
  patients keep every screen busy: job scheduling across cabins, queues, prescriptions, ambulance calls. Real users
  are never slowed down: real patients are always called before bot patients, bot patients only go to bot doctors,
  a real walk-in nobody confirms within 45 s is confirmed automatically, bots never touch real emergencies, and bot
  patients have no phone number so no SMS is ever sent for them. Bots can't log in, show a "demo bot" tag in
  Admin → People, keep running across restarts, and **Remove demo data** deletes all of it (real data stays).
* Stop with `docker compose down` (add `-v` to wipe the demo database volume).

### Who uses what

| Role | ID prefix | Lands on | What they do there | Say (🎤 voice, every action also has a button) |
|---|---|---|---|---|
| Patient household | `C0001` (one account per mobile; family members inside) | `/home` | Book a visit (for anyone in the family), My visits (live tracker), Emergency | “Book for Ravi, ear pain” · “Where is my turn?” · “Ambulance” · “Repeat” |
| Doctor | `D0001` (own department) | `/doctor` | Call next, absent, refer, prescription; red banner when an ambulance case is assigned to them (on-call doctors) | “Call next” · “Mark absent” · “Refer to ortho” · “Pause / resume” · “Note: …” (dictates into the prescription notes) |
| Staff — counter desk | `S0001` | `/counter` | Confirm intakes, issue tokens, paper backfill | “Confirm” · “Next” · “Priority senior / pregnant” · “Search 98765…” |
| Staff — pharmacy desk | `S0002` | `/pharmacy` | Look up a token, dispense, delivery | “Find token 105” · “Find paracetamol” · “Mark supplied” |
| Staff — emergency desk | `S0003` | `/emergency-board` | Ambulance requests: send ambulance + ETA, trip status, room, on-call doctor, resolve | “Send ambulance” · “On the way, 10 minutes” · “Arrived” · “Resolve” |
| Admin | `A0001` | `/control` (+ `/admin` → analytics and **People**) | Demo controls, analytics, create / edit accounts, desks, departments, on-call, password resets | “How many waiting in ortho?” · “Average wait today” · “Any emergencies?” (spoken answers only) |
| Anyone, no login | — | `/`, `/emergency`, `/emergency/case/<slug>` | Call 108, request an ambulance (prefilled from a red-flag screen; optional “use my location”), watch the ambulance live (spoken updates) | On `/emergency`: say the address |

A staff member can hold several desks; the top bar shows a screen switcher only when someone can open more than one
screen. Voice commands work in English, Hindi and Hinglish, with common words for the other ten languages; the
decision is a deterministic keyword match (no LLM decides actions), anything that changes data asks for
confirmation (button or “yes”), and two actions in one sentence or a negation (“don't call next”) do nothing.

**Demo accounts** (only outside production — `DEMO_MODE` / development / test; listed on the login page):
`A0001` admin · `D0001` Dr. Sharma (MED) · `D0002` Dr. Rao (ORTHO, on call) · `S0001` counter · `S0002` pharmacy ·
`S0003` emergency desk · `C0001` patient (phone 9876500001) — password **`demo1234`**.

**First admin in production:** set `ADMIN_INITIAL_PASSWORD` (≥ 8 characters; optionally `ADMIN_INITIAL_PHONE`) before
the first start. On startup, if no admin exists, `A0001` is created with it (later starts ignore it). Log in as
`A0001`, open **Admin → People** and create the doctors and staff (with their desks / department / on-call). With
`APP_ENV=production` there are never demo accounts. Doctors and staff can also register themselves on **Register → Doctor / Staff**:
they fill in their details and an admin approves on the spot by typing the admin's own ID and password (wrong
attempts count towards that admin's lockout: 5 wrong passwords lock it for 15 minutes). Admins can't self-register.

| Variable | Purpose |
|---|---|
| `ADMIN_INITIAL_PASSWORD`, `ADMIN_INITIAL_PHONE` | First admin `A0001` (only when no admin exists) |
| `TEXTBEE_API_KEY`, `TEXTBEE_DEVICE_ID` | TextBee SMS gateway (your Android SIM): 4-digit OTP for `/web` booking, registration and password reset, plus booking / token / ambulance SMS. Unset → OTP shown on screen (not in production — **set it in production**, or nobody can register or book on `/web`) |
| `APP_ENV`, `DEMO_MODE` | `production` = no demo logins / on-screen OTP |
| `SESSION_HOURS_STAFF` (12), `SESSION_DAYS_CLIENT` (30) | Session lifetimes |

**SMS OTP (TextBee).** Registration, password reset and `/web` booking verify the phone with a 4-digit OTP by SMS,
and bookings / tokens / ambulance requests get an SMS confirmation. Where the key lives:

| Where | What to set | What happens |
|---|---|---|
| Local / demo (`docker compose up`) | nothing | The OTP is shown on screen in a "demo simulation — no SMS sent" banner. No real SMS. |
| Local with real SMS | `TEXTBEE_API_KEY` (+ optional `TEXTBEE_DEVICE_ID`) in your `.env` | Real SMS through your TextBee Android phone. |
| Production (GitHub Actions deploy) | repository secrets `TEXTBEE_API_KEY` (+ optional `TEXTBEE_DEVICE_ID`) | Real SMS. **Required:** production never shows the OTP on screen, so without the key nobody can register, reset a password or book on `/web`. |

The TextBee Android phone must stay on, online and with SMS credit. If an SMS fails, the patient sees a message and can
retry; kiosk, phone (IVR), counter and emergency flows never wait for SMS.

Sessions are opaque Bearer tokens (only their SHA-256 is stored; logout revokes; a password reset signs out the other
sessions). Passwords use scrypt with a per-user salt. Login: 10 tries per 10 min per IP + ID, 5 wrong passwords
lock the account for 15 minutes.

**Full local stack with real AI (optional, still no keys):**
`docker compose -f docker-compose.yml -f docker-compose.ai.yml up --build`. It adds Ollama (qwen2.5:3b) and the
production ai-gateway (faster-whisper + Piper Hindi) on your machine. Needs ≈ 8 GB RAM / 8 GB disk. The badges turn
**live** once the models have loaded. See `docs/DEPLOYMENT.md` §12.

**Production (owner only):** GitHub Pages frontend + 2 × EC2 (backend + Caddy HTTPS, CPU AI box with Ollama +
faster-whisper + Piper), deployed by GitHub Actions from secrets/variables only. Runbook: **`docs/DEPLOYMENT.md`**
(setup, redeploy, rollback, backups, troubleshooting). Also `infra/README.md` and `docs/DEPLOYMENT_PLAN.md`. Nothing in this repo is needed or used for the local demo above.

---

## 1. Vision, Framing & Non-Negotiable Principles

Indian government and district hospital OPDs (such as **SRN Hospital, Prayagraj**) handle 1,000–3,000 patients daily across crowded, 80+ dB halls with patchy power, low-literacy elderly patients, shared family mobile phones, and overburdened clerks.

This system unifies **walk-in assisted kiosks**, **hospital phone bookings**, and **relative web bookings** into a **single shared patient journey record**—from initial symptom capture to counter confirmation, lobby TV calling, doctor consultation brief, and cross-OPD handoff.

### Regulatory & Clinical Framing
* **What this is:** A registration, structured intake, queue management, and safety-escalation hub.
* **What this is NOT:** A diagnostic or clinical triage medical device.
* **Accountability model:**
  * Clinicians own all clinical decisions.
  * A named hospital doctor signs off on the deterministic red-flag rule list.
  * Every clinical draft carries the explicit label: *"Draft from patient intake — not verified clinical history."*
  * **Humans confirm every routing and token decision.**

### Cost & Deployment Framing
* **Do NOT claim "100% free."** The software and AI models are free and open-source with **zero recurring per-call/per-token AI API fees**, running on low one-time local hardware (an ~₹8,000 Android tablet with a corded handset/push-to-talk mic, existing counter PCs, one on-site server/mini-PC + UPS, and an optional lobby TV stick). Telecom/SIP trunks, SMS/DLT (if added later), UPS power backup, and maintenance are explicit real-world operational line items.
* **ABDM Positioning (Pitch / Roadmap):** Complements NHA's **ABDM Scan & Register** (25 crore+ digital OPD registrations across ~30,800 facilities in 756 districts). *ABHA tells the hospital **WHO** the patient is; this hub captures **WHY** they are here and **WHICH OPD** they need.* Designed to accept ABHA demographic profiles via ABDM sandbox integration on the roadmap.
* **HMIS Positioning:** Built as a standalone hub for the hackathon; an **e-Hospital / NIC HMIS bridge** (eliminating double data entry) is the primary pilot-to-production milestone.

### Strict Architectural Invariants (Must Hold Across All Code)
1. **Safety Rules Run on Raw Text First:** Red-flag and OPD routing rules MUST execute on the **raw normalized patient transcript/text** AND on any LLM-extracted fields (flag if *either* matches). If a 3B LLM drops "chest heaviness" during summarization, the raw-text rule still catches it.
2. **Emergencies NEVER Enter an OPD Queue:** A detected red flag exits OPD flow immediately.
   * `/kiosk`: Red screen + spoken Hindi casualty instructions + loud flashing alert & chime at `/counter` (nurse/casualty banner).
   * `/web`: Blocks booking completely; shows full-screen **"Dial 108 / Go to Nearest Emergency Now"** with `tel:108`.
   * `/call`: Opening line always instructs calling 108 for emergencies; red flag interrupts immediately, instructs 108, logs an emergency alert with caller number & audio, and never books an OPD slot.
3. **Tokens NEVER Wait for the LLM:** Queue creation, draft routing, and token issuance execute synchronously via deterministic rules + raw text (<50 ms). Local Ollama summarization runs **asynchronously in the background** with a deterministic template fallback on timeout (>8 s) or unavailability.
4. **Grounded Drafts Only:** Always display the patient's exact raw words (`"Patient said: ..."`) alongside the structured summary. Validate LLM JSON strictly against a Pydantic schema; never hallucinate unmentioned conditions or allergies.
5. **Privacy by Design:**
   * Public phone-number history lookup is **forbidden** on `/web` and `/call` (Indian families share phones). History lookup is **counter-only** and lists family members (Name + Age) registered under that phone so staff select the right person.
   * Lobby TV (`/display`) displays **numeric tokens + room numbers only**—never patient names.
   * Patient tracker URLs (`/track/<slug>`) use **cryptographically random unguessable slugs** and show **zero medical data** and **zero time estimates** (only *"N patients ahead"* + live Doctor Status).
   * Spoken consent notice on voice channels; **refusing consent never blocks medical care** (direct fallback to normal counter); raw voice recordings are **auto-deleted after 30 days**.
6. **Zero Secret Keys & Offline Resilience:** Must boot and run completely offline with zero external API keys, zero paid cloud services, SQLite in WAL mode, a manual paper-token backfill workflow for server outages, and a built-in `DEMO_MODE` for instant testing/demos even without local GPU hardware.

---

## 2. System Architecture & Unified Pipeline

All 9 routes and WebSocket streams are served from **one FastAPI process** backed by **one SQLite (WAL mode) database**.

```text
+-----------------------+   +-----------------------+   +-----------------------+
| /kiosk (Voice)        |   | /call (8kHz Voice +   |   | /web (Text Only,      |
| Assisted Tablet +     |   | DTMF 0-9 Browser IVR) |   | <100 KB, Relatives)   |
| Corded Handset Mic    |   | [Prod: Asterisk ARI]  |   | OTP + Anti-Tout Cap   |
+-----------+-----------+   +-----------+-----------+   +-----------+-----------+
            |                           |                           |
            v                           v                           | (Skips STT/TTS)
     +------------------------------------------+                   |
     | faster-whisper (small/med) / IndicWhisper|                   |
     | [Saved .wav -> 30-day auto-purge]        |                   |
     +--------------------+---------------------+                   |
                          |                                         |
                          v                                         v
     +--------------------------------------------------------------------------+
     |                    UNIFIED CORE INTAKE ENGINE (FastAPI)                  |
     | 1. Normalize Hinglish/Hindi text + Synonym/Transliteration Map           |
     | 2. Deterministic Red-Flag Rule Engine (RAW TEXT FIRST) -> Casualty/108   |
     | 3. Fixed Closed Question Script Engine (No free-form LLM chat)           |
     | 4. Deterministic OPD Rule Router (5 OPDs) -> Suggested OPD               |
     | 5. SQLite WAL State Machine + Same-Day Duplicate Detector                |
     +-------------------+----------------------------------+-------------------+
                         |                                  |
         [Non-Blocking Async Worker]             [WebSocket Event Bus]
                         |                                  |
                         v                                  v
     +-------------------------------+   +--------------------------------------+
     | Local Ollama (Qwen/Llama 3-8B)|   | Live Real-Time Clients               |
     | Strict JSON Brief + Template  |   |  /         Main Server Control Center|
     | Fallback + Re-check Red Flags |   |  /counter  Registration Gatekeeper   |
     +-------------------------------+   |  /doctor   Attendant & 3-Line Brief  |
                                         |  /display  TV + Serialized Hindi TTS |
                                         |  /track    QR Patient Queue Tracker  |
                                         |  /admin    Superintendent Pulse      |
                                         +--------------------------------------+
```

### Supported OPDs (MVP Configuration)

| OPD Code | Department Name | Hindi Label | Room | Wayfinding Cue | Default Walk-in:Booked Ratio |
|---|---|---|---|---|---|
| `MED` | General Medicine | सामान्य चिकित्सा | Room 11 | Neeli Line (Blue Line) | `2:1` |
| `ORTHO` | Orthopaedics | हड्डी रोग | Room 12 | Hari Line (Green Line) | `2:1` |
| `ENT` | ENT | कान, नाक, गला | Room 14 | Peeli Line (Yellow Line) | `2:1` |
| `GYN` | Gynaecology | स्त्री रोग | Room 15 | Gulabi Line (Pink Line) | `2:1` |
| `PAED` | Paediatrics | बाल रोग | Room 16 | Narangi Line (Orange Line) | `2:1` |

*(Emergencies bypass all OPDs and route to **Casualty / Emergency Ward** or **108**.)*

---

## 3. Tech Stack & Zero-Key Strategy

* **Backend:** Python 3.11+, FastAPI, Uvicorn (`--host 0.0.0.0`), Pydantic v2, native FastAPI WebSockets.
* **Database:** SQLite3 in **WAL mode** (`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;`), with nightly/on-demand backup script (`scripts/backup_db.py`).
* **Speech-to-Text (STT):** `faster-whisper` (`small` or `medium`, configurable via `WHISPER_MODEL`), wrapped in `asyncio.to_thread()` with pluggable adapter for **AI4Bharat IndicWhisper**.
* **Text-to-Speech (TTS):** Local **Piper TTS** (Hindi voice model) or **AI4Bharat Indic TTS**, with an automatic browser Web Speech API (`hi-IN`) fallback so Hindi voice prompts and `/display` announcements work out of the box even if Piper binaries aren't installed yet.
* **Local LLM:** **Ollama** (`qwen2.5:3b` or `llama3.2:3b`) via local HTTP (`http://localhost:11434/api/generate`), strict JSON output, 8-second hard timeout, deterministic rule-template fallback if Ollama is offline or slow.
* **Frontend:** Lightweight **Jinja2 HTML templates + Vanilla ES6 JavaScript + self-hosted CSS** (no heavy SPA bundler required). Guarantees `/web` stays **under 100 KB** for 2G rural phones, installs cleanly as a PWA on the `/kiosk` tablet, and boots in one command with zero external CDNs.
* **QR Code Generation:** Local Python `qrcode` (SVG/PNG data URI) served directly by FastAPI—no third-party QR APIs.
* **Demo Mode (`DEMO_MODE=true`):** Enables instant deterministic mock STT/TTS/LLM fallback + one-click pre-recorded/simulated Hinglish audio sample injection so the system is 100% unbreakable on a CPU-only laptop or in a 90 dB hackathon hall.

---

## 4. Target Repository Structure

```text
opd-intake-hub/
├── README.md
├── requirements.txt
├── .env.example                    # Optional local settings only (ZERO secret API keys)
├── run.py                          # Starts Uvicorn on 0.0.0.0:8000, prints LAN IP + QR links
├── app/
│   ├── __init__.py
│   ├── main.py                     # FastAPI app, lifespan (DB init, workers, 30-day purge), routes
│   ├── config.py                   # Env config (DEMO_MODE, OLLAMA_URL, WHISPER_MODEL, RETENTION_DAYS=30)
│   ├── database.py                 # SQLite WAL connection helper, schema migration, seed OPDs
│   ├── models.py                   # Pydantic schemas for requests, responses, LLM JSON, WS events
│   ├── state_machine.py            # Intake & Token lifecycle, queue interleaving, recall, referrals
│   ├── event_bus.py                # In-memory WebSocket connection registry & broadcast emitter
│   ├── services/
│   │   ├── __init__.py
│   │   ├── rules_engine.py         # Text normalizer, Hinglish synonyms, red-flag detector, OPD router
│   │   ├── question_scripts.py     # Fixed closed Hindi/Hinglish follow-up trees (5 OPDs)
│   │   ├── stt_service.py          # faster-whisper / IndicWhisper wrapper + Demo Mode mock
│   │   ├── tts_service.py          # Piper / Indic TTS wrapper + serialized announcement queue
│   │   ├── llm_worker.py           # Async background Ollama JSON brief generator + template fallback
│   │   ├── retention_worker.py     # 30-day automatic audio deletion + EOD token expiry
│   │   └── qr_service.py           # Local SVG QR generator for /track/<slug> and / join codes
│   ├── routers/
│   │   ├── __init__.py
│   │   ├── pages.py                # Renders HTML for /, /kiosk, /call, /web, /counter, /doctor, /display, /track/{slug}, /admin
│   │   ├── intake_api.py           # /api/kiosk/*, /api/call/*, /api/web/*, /api/demo/*
│   │   ├── counter_api.py          # /api/counter/* (confirm, override, discard, lookup, backfill, audio)
│   │   ├── doctor_api.py           # /api/doctor/* (call-next, absent, recall, refer, next-stop, status)
│   │   ├── display_api.py          # /api/display/* (current board, serialized TTS announcement stream)
│   │   ├── admin_api.py            # /api/admin/* (queue depth, check-in wait time, override rate, retention)
│   │   └── ws.py                   # /ws/{role} (monitor, counter, doctor, display, track, kiosk, call, web)
│   ├── templates/
│   │   ├── base.html               # Shared layout + subtle live server connection / outage banner
│   │   ├── control_center.html     # /        Main Server Control Center
│   │   ├── kiosk.html              # /kiosk   Assisted Help-Desk Voice Tablet UI (PWA)
│   │   ├── call.html               # /call    Browser Phone IVR Dialer (8kHz + 0-9 DTMF)
│   │   ├── web.html                # /web     Lightweight (<100KB) Relative Text Booking Portal
│   │   ├── counter.html            # /counter Registration Desk Gatekeeper
│   │   ├── doctor.html             # /doctor  3-Line Brief + Attendant Call/Absent/Refer Console
│   │   ├── display.html            # /display Lobby TV Board + Serialized Hindi TTS Player
│   │   ├── track.html              # /track/{slug} Zero-App Patient Queue Tracker
│   │   └── admin.html              # /admin   Hospital Superintendent Analytics
│   └── static/
│       ├── css/
│       │   └── app.css             # Clean self-hosted responsive styles (zero CDN dependency)
│       ├── js/
│       │   ├── ws_client.js        # Auto-reconnecting WS client + outage fallback banner handler
│       │   ├── audio_capture.js    # Mic recorder + optional 8 kHz downsampler for /call
│       │   ├── control_center.js   # Pipeline animations, QR modals, iframe drawer, event ticker
│       │   ├── kiosk.js            # Push-to-talk script runner + spoken read-back
│       │   ├── call.js             # IVR dialer, DTMF 0-9 keypad, retry/escalation UI
│       │   ├── web.js              # Lightweight form, OTP helper, 108 blocker
│       │   ├── counter.js          # 1-tap confirm, flagged audio, dedupe alerts, family lookup
│       │   ├── doctor.js           # Attendant controls, OPD selector, referral modal
│       │   └── display.js          # Serialized 4-sec TTS chime + Hindi announcement queue
│       └── manifest.json           # PWA manifest for /kiosk tablet
├── data/
│   ├── hospital.db                 # SQLite WAL database (auto-created on startup)
│   ├── audio/                      # Saved .wav intake recordings (auto-purged after 30 days)
│   └── sample_scenarios.json       # Pre-baked Hinglish/Hindi scenarios for instant demo injection
├── scripts/
│   ├── backup_db.py                # Safe SQLite online backup utility
│   └── seed_demo.py                # Resets DB and seeds realistic OPD state for demos
└── tests/
    ├── test_rules_engine.py        # 50+ Hinglish/Hindi red-flag & OPD routing test cases
    ├── test_state_machine.py       # Queue interleaving, recall caps, referral loops, dedupe
    └── test_privacy_and_safety.py  # Emergency bypass, slug randomness, no web history leak
```

---

## 5. Complete SQLite Schema (WAL Mode)

Enable on every connection:
```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
```

### Core Tables

```sql
-- 1. OPD Configuration & Live Doctor Status
CREATE TABLE IF NOT EXISTS opd_config (
    code                TEXT PRIMARY KEY,          -- MED, ORTHO, ENT, GYN, PAED
    name_en             TEXT NOT NULL,
    name_hi             TEXT NOT NULL,
    room_number         TEXT NOT NULL,             -- e.g., "12"
    wayfinding_hi       TEXT NOT NULL,             -- e.g., "Hari Line pakad kar jayein"
    walkin_ratio        INTEGER NOT NULL DEFAULT 2,-- Walk-in slots per 1 pre-booked slot
    booked_ratio        INTEGER NOT NULL DEFAULT 1,
    is_open             INTEGER NOT NULL DEFAULT 1,-- 1=Open, 0=Closed (referrals -> tomorrow priority)
    doctor_status       TEXT NOT NULL DEFAULT 'IN_OPD', -- IN_OPD | ON_BREAK | CLOSED
    next_token_seq      INTEGER NOT NULL DEFAULT 101    -- Numeric tokens (101, 102, ...)
);

-- 2. Patients (Counter-only lookup; supports shared family phone numbers)
CREATE TABLE IF NOT EXISTS patients (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    phone               TEXT,                      -- Indexed; multiple family members may share one phone
    name                TEXT NOT NULL,
    age                 INTEGER,
    gender              TEXT,                      -- M | F | O | UNKNOWN
    abha_id             TEXT,                      -- Optional roadmap placeholder
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_patients_phone ON patients(phone);

-- 3. Unified Intakes (Every channel writes here first)
CREATE TABLE IF NOT EXISTS intakes (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    ref_code            TEXT UNIQUE NOT NULL,      -- e.g., "#14", "CALL-14", "WEB-14", "MAN-14"
    source              TEXT NOT NULL,             -- KIOSK | PHONE | WEB | MANUAL
    status              TEXT NOT NULL,             -- DRAFT | PRE_BOOKED | ESCALATED | CONFIRMED | EMERGENCY | DISCARDED | EXPIRED
    patient_id          INTEGER REFERENCES patients(id),
    phone               TEXT,
    patient_name        TEXT,
    patient_age         INTEGER,
    gender              TEXT,

    -- Raw + Structured Clinical Capture
    raw_transcript      TEXT NOT NULL,             -- Exact patient words (STT or typed text)
    normalized_text     TEXT NOT NULL,             -- Lowercased + transliteration-normalized text
    answers_json        TEXT NOT NULL DEFAULT '{}',-- Fixed script Q&A responses
    stt_confidence      REAL,                      -- 0.0-1.0 (low < 0.72 highlights audio at counter)
    stt_latency_ms      INTEGER,
    audio_path          TEXT,                      -- Relative path in data/audio/ (purged at 30 days)
    audio_expires_at    TEXT,                      -- datetime('now', '+30 days')

    -- Safety & Routing (Deterministic Rules FIRST)
    is_red_flag         INTEGER NOT NULL DEFAULT 0,
    red_flag_source     TEXT,                      -- RAW_RULES | LLM_RULES | BOTH
    red_flag_triggers   TEXT DEFAULT '[]',         -- JSON list of matched phrases
    suggested_opd       TEXT REFERENCES opd_config(code),
    final_opd           TEXT REFERENCES opd_config(code), -- Set by counter clerk (tracks override rate)
    opd_overridden      INTEGER NOT NULL DEFAULT 0,-- 1 if final_opd != suggested_opd

    -- Async Ollama Brief (Never blocks token issuance)
    llm_status          TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | READY | FALLBACK | SKIPPED
    llm_summary_json    TEXT,                      -- {"chief_complaint": "...", "duration": "...", "flags": [...]}
    llm_latency_ms      INTEGER,

    -- IVR / Governance / Audit
    retry_count         INTEGER NOT NULL DEFAULT 0,-- Phone IVR press-2 retries (max 2 -> ESCALATED)
    consent_given       INTEGER NOT NULL DEFAULT 1,-- 0 = refused (still gets care at counter)
    duplicate_warning   INTEGER NOT NULL DEFAULT 0,-- 1 if same-day phone+name+age match found
    clerk_note          TEXT,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    confirmed_at        TEXT,                      -- Check-in timestamp (wait time starts HERE)
    checkin_cutoff_at   TEXT                       -- Pre-booked expiry cutoff
);

-- 4. Active OPD Queue Tokens (Created ONLY after counter confirmation or valid cross-OPD referral)
CREATE TABLE IF NOT EXISTS tokens (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    token_number        INTEGER NOT NULL,          -- Numeric only for display/TTS (e.g., 107)
    track_slug          TEXT UNIQUE NOT NULL,      -- 12-char cryptographic random token (secrets.token_urlsafe(9))
    intake_id           INTEGER NOT NULL REFERENCES intakes(id),
    patient_id          INTEGER REFERENCES patients(id),
    opd_code            TEXT NOT NULL REFERENCES opd_config(code),
    room_number         TEXT NOT NULL,

    -- Queue Ordering & Priority
    queue_bucket        TEXT NOT NULL DEFAULT 'WALKIN', -- PRIORITY | WALKIN | PREBOOKED | REFERRAL
    priority_reason     TEXT,                      -- SENIOR_60_PLUS | PREGNANT | DISABLED | NONE
    queue_position      REAL NOT NULL,             -- Allows clean insertion (+3 spots on recall)
    status              TEXT NOT NULL DEFAULT 'WAITING', -- WAITING | CALLING | IN_CONSULT | ABSENT | COMPLETED | EXPIRED

    -- Recall & Referral Guards
    recall_count        INTEGER NOT NULL DEFAULT 0,-- Max 2 recalls -> must revisit counter
    referral_depth      INTEGER NOT NULL DEFAULT 0,-- Max 2 hops; prevents Ortho->Med->Ortho loops
    parent_token_id     INTEGER REFERENCES tokens(id),
    referral_note       TEXT,                      -- 1-line doctor note on cross-OPD referral
    next_stop_markers   TEXT NOT NULL DEFAULT '[]',-- JSON: ["Lab — Counter 4", "Pharmacy — Ground Floor"]
    is_next_day_priority INTEGER NOT NULL DEFAULT 0,-- Set if referred OPD was closed

    -- Timestamps (Wait time = called_at - checked_in_at)
    checked_in_at       TEXT NOT NULL DEFAULT (datetime('now')),
    called_at           TEXT,
    completed_at        TEXT,
    expires_at          TEXT NOT NULL              -- End of service day
);

-- 5. Demo OTP & Anti-Tout Rate Limiter (Local, zero SMS cost)
CREATE TABLE IF NOT EXISTS web_otps (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    phone               TEXT NOT NULL,
    otp_code            TEXT NOT NULL,
    verified            INTEGER NOT NULL DEFAULT 0,
    expires_at          TEXT NOT NULL,
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 6. System Event Log (Feeds / Control Center ticker + audit trail)
CREATE TABLE IF NOT EXISTS system_events (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    channel             TEXT NOT NULL,             -- KIOSK | PHONE | WEB | COUNTER | DOCTOR | DISPLAY | SYSTEM
    stage               TEXT NOT NULL,             -- INTAKE | STT | RULES | LLM | COUNTER | QUEUE | DISPLAY | ALERT
    severity            TEXT NOT NULL DEFAULT 'INFO', -- INFO | WARN | EMERGENCY
    message             TEXT NOT NULL,
    latency_ms          INTEGER,
    meta_json           TEXT DEFAULT '{}',
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
```

---

## 6. Deterministic Rules Engine, Fixed Scripts & Queue Logic

### 6.1 Text Normalization & Transliteration (`rules_engine.py`)
Before matching keywords, normalize text by lowercasing, stripping punctuation, mapping Devanagari to Romanized equivalents (or checking both Hindi Unicode + Romanized Hinglish lists), and collapsing spelling variants:
* Breathing: `saans`, `sans`, `shwas`, `dum ghut`, `saans phool`, `breathless`, `सांस फूल`, `सांस लेने में दिक्कत`
* Chest pain: `seene mein dard`, `sine me dard`, `chhaati`, `chhati`, `chest pain`, `chest me bhaari`, `heart attack`, `सीने में दर्द`, `छाती में दर्द`
* Stroke / neuro: `behosh`, `faint`, `gir gaye`, `lakwa`, `chehra tedha`, `bol nahi pa`, `daura`, `seizure`, `बेहोश`, `लकवा`
* Severe bleeding / trauma: `bahut khoon`, `heavy bleeding`, `khoon nahi ruk`, `accident`, `sar mein chot`, `खून बह रहा`
* Pregnancy emergency: `pet mein tez dard pregnant`, `garbhvati khoon`, `pregnancy bleeding`
* Paediatric emergency: `baccha behosh`, `neela pad`, `chamki`, `tezi se saans baccha`

### 6.2 Red-Flag Execution Rule (Dual-Pass Safety)
1. **Pass 1 (Synchronous — Blocks OPD Booking):** Run `detect_red_flags(raw_transcript, normalized_text, answers_json)`. If triggered → immediately mark `is_red_flag = 1`, `red_flag_source = "RAW_RULES"`, `status = "EMERGENCY"`, emit WebSocket alert, and exit OPD queue creation.
2. **Pass 2 (Asynchronous — After Ollama Finishes):** Re-run `detect_red_flags(llm_summary_text)`. If Pass 1 missed it but Pass 2 catches it → upgrade record to `EMERGENCY` (`red_flag_source = "LLM_RULES"`), remove from OPD queue if already queued, and fire immediate alert on `/counter`.

### 6.3 Fixed Closed Question Scripts (`question_scripts.py`)
Never use an open-ended LLM chatbot for patient follow-ups. Ask **2–3 short closed questions** in Hindi/Hinglish (target total kiosk time < 60–90 seconds):
1. **Chief Complaint Category (Prompted with icons/audio):** *"Aapko takleef kahan hai? Pet, chhaati, ghutna/haddi, kaan-naak-gala, mahila rog, ya bacche ke liye?"*
2. **Duration:** *"Yeh takleef kab se hai? Aaj se, 2–3 din se, ya ek hafte se zyada?"*
3. **Safety Screening Question (Closed Yes/No):** *"Kya aapko seene mein dard, saans phoolna, tez khoon behna, ya chakkar/behoshi ho rahi hai?"*
4. **Demographics (if not yet captured):** Name, approximate Age (auto-flags `SENIOR_60_PLUS` if age >= 60), Phone number (optional for walk-ins).

### 6.4 OPD Routing Rules (5 OPDs)
Deterministic keyword scoring across raw text + closed category:
* `PAED`: patient age <= 14 OR keywords (`baccha`, `child`, `shishu`, `teeka`, `vaccination`).
* `GYN`: keywords (`pregnant`, `garbhvati`, `mahavari`, `periods`, `delivery`, `stri rog`, `pet dard mahila`).
* `ORTHO`: keywords (`ghutna`, `knee`, `haddi`, `fracture`, `kamar dard`, `back pain`, `jodon mein dard`, `moch`, `sprain`, `chot pair`).
* `ENT`: keywords (`kaan`, `ear`, `naak`, `nose`, `gala`, `throat`, `aawaz baith`, `sinus`, `tonsils`, `sunai kam`).
* `MED` (Default fallback): `bukhar`, `fever`, `khansi`, `cough`, `pet dard`, `ulti`, `vomiting`, `dast`, `bp`, `sugar`, `kamzori`, `sar dard`, or ambiguous complaints.
* If confidence is low or keywords conflict, route to `MED` and set `stt_confidence < 0.72` / `needs_review = true` so `/counter` highlights the audio clip for the clerk.

### 6.5 Async Ollama Summary Worker (`llm_worker.py`)
* Triggered via `asyncio.create_task(generate_summary(intake_id))` immediately after an intake is saved.
* **Prompt Contract:** Instructs local Ollama (`format="json"`) to extract ONLY facts explicitly present in `raw_transcript` and `answers_json`:
  ```json
  {
    "chief_complaint": "Knee pain (3 days)",
    "duration": "3 days",
    "key_details": ["Difficulty climbing stairs", "Age 62"],
    "flags": ["Senior citizen (60+)"]
  }
  ```
* **Timeout / Offline Fallback:** If Ollama fails, times out (>8 s), or `DEMO_MODE=true`, populate `llm_summary_json` immediately using a clean deterministic template from `answers_json` + `raw_transcript` and set `llm_status = "FALLBACK"`. Emit WS update to `/counter`, `/doctor`, and `/` so the UI updates seamlessly.

### 6.6 Queue Interleaving, Recall & Referral Rules (`state_machine.py`)
* **Pre-Booked Patients Do NOT Hold Queue Positions Before Arrival:** `/web` and `/call` bookings remain `PRE_BOOKED` until the clerk clicks **Check-In & Issue Token** at `/counter`.
* **Call Next Interleaving Order per OPD:**
  1. Check `PRIORITY` bucket (`SENIOR_60_PLUS`, `PREGNANT`, `DISABLED`) — serve 1 priority patient for every 1 regular patient (or first if waiting > 2 turns) so priority lane moves fast without starving standard queues.
  2. Alternate between `WALKIN` (+ `REFERRAL`) and `PREBOOKED` using the OPD's configurable ratio (default **2 Walk-in : 1 Pre-Booked**).
* **Mark Absent & Recall:**
  * Clicking **Mark Absent** sets token status to `ABSENT` and frees the doctor to call the next patient.
  * Clicking **Recall** increments `recall_count`. If `recall_count <= 2`, reinserts the token **3 positions behind** the current front of the waiting queue (`status = WAITING`).
  * If `recall_count > 2`, token cannot be recalled; patient must revisit `/counter`.
  * All uncompleted tokens auto-expire at end of day (`23:59`).
* **Cross-OPD Referrals vs. Lab/Pharmacy:**
  * **Cross-OPD Referral:** Allowed only if `referral_depth < 2` and target OPD is not already in the token's ancestor chain (prevents `MED → ORTHO → MED` loops).
    * If target OPD `is_open == 1`: issues a linked token in target OPD (`queue_bucket = 'REFERRAL'`, preserves `track_slug` link, carries 1-line `referral_note`)—**zero re-registration**.
    * If target OPD `is_open == 0`: marks `is_next_day_priority = 1` for tomorrow's priority queue and informs patient.
  * **Lab / Pharmacy:** Appended strictly to `next_stop_markers` (e.g., `"Next: X-Ray / Lab — Counter 4"`, `"Next: Pharmacy — Ground Floor"`). Never creates fake billing queues.

---

## 7. Complete Screen-by-Screen Specification (All 9 Routes)

Every client screen shares a compact top status bar showing `Server Online` (green dot) or switching immediately to a high-contrast **"SERVER OFFLINE — USE PAPER TOKEN BOOK (MANUAL FALLBACK)"** banner whenever the WebSocket disconnects or the Demo Outage switch is toggled.

### 1. `/` — Main Server Control Center (Live Demo & Architecture Visualizer)
*Distinct from `/admin`. Designed for the projector/big screen at a live hackathon table and as a self-contained hub for solo online judges.*
* **Panel A — Live Pipeline Visualizer (Center):**
  * Visual node graph: `[Kiosk Voice] [Call 8kHz IVR] [Web Text]` → `[faster-whisper STT]` → `[Raw-Text Red-Flag & Routing Rules]` → `[Token / Casualty Router]` → `[Async Ollama Brief]` + `[Serialized Hindi TTS Queue]`.
  * Each node lights up in real time (green = pass, amber = async/escalated, red = emergency blocked) with live latency badges (`4ms`, `1.1s`, `Drafting...`) driven by `/ws/monitor`.
* **Panel B — Connected Clients & Live Station Cards:**
  * Cards for `/kiosk`, `/call`, `/web`, `/counter`, `/doctor`, `/display`, `/admin` showing live WebSocket connection status, active device count (`1 Tablet Online`), and a live 1-line state snapshot (`Now Serving: Token 107 · Room 12` / `2 Drafts Waiting`).
  * **QR Code Join Button:** Opens a large scannable QR code pointing to `http://<LAN_IP>:8000/<route>` so judges can scan with their own phone and become a live patient, caller, or doctor.
  * **"Peek / Open Split Frame" Toggle:** Slides open an interactive `<iframe>` of any two chosen routes side-by-side right on `/` (e.g., `/kiosk` on left, `/counter` on right) for remote single-screen judges.
* **Panel C — Live Human-Readable Event Ticker & Demo Toolbar:**
  * Real-time formatted log:
    * `10:14:02 · [/web] Red flag "chest me bhaari pan" caught by RAW_RULES (4ms) → Booking blocked, 108 screen sent`
    * `10:14:19 · [/kiosk] Whisper transcribed Hindi audio (1.1s) → Draft #14 pushed to /counter`
    * `10:14:24 · [/counter] Clerk confirmed #14 → Issued Token 107 (MED, Room 11) → Queued Ollama summary`
  * **Demo Toolbar Buttons:**
    * `Reset Demo DB` (clean state + fresh sample queues)
    * `Inject Scenario`: dropdown with 1-click triggers *(1. Web Hinglish Chest Pain Red Flag, 2. Kiosk Elderly Knee Pain, 3. Noisy Phone Call → Press 2 Twice → Escalation)* for 90 dB hall safety
    * `Simulate Server Outage` (tests graceful offline paper-token banner across all clients)
    * `Toggle Fast Demo Mode` (switches between live Whisper/Ollama and instant mock fallbacks)

### 2. `/kiosk` — Assisted Help-Desk Voice Tablet UI (PWA)
* Designed for an **~₹8,000 Android tablet mounted at a help desk with a corded handset / push-to-talk mic**, operated by a volunteer/health assistant alongside elderly or low-literacy patients.
* **UI:** Giant push-to-talk mic button, minimal text, large clear icons for body parts/departments, live transcription latency badge (`Transcribed in 0.9s`), and spoken Hindi prompts on every screen.
* **Consent Step:** Plays short spoken notice (*"Aapki awaaz aur jaankari sirf ilaaj ke liye rakhi jaayegi, 30 din mein delete"*). Includes a clear **"Bina Recording Counter Jayein"** (Proceed to Counter without recording) button so refusing consent never blocks care.
* **Flow:** Captures symptom audio + 2–3 closed scripted follow-ups → TTS repeats back what it heard (*"Aapne kaha ghutne mein teen din se dard hai..."*) → submits `DRAFT` → displays huge **Reference Number (`#14`)** and speaks *"Aapki jankari counter par bhej di gayi hai. Counter 1 par jakar number 14 batayein."*
* **Emergency Override:** If red flag fires, screen turns full red, speaks *"Yeh emergency ho sakti hai. Kripya turant Emergency Ward jaiye, yahan ke staff aapki madad karenge,"* and simultaneously triggers an audible flashing alert on `/counter`.

### 3. `/call` — Browser Phone IVR Simulator (Asterisk-Ready)
* Styled like a mobile phone call screen with a working `0–9` **DTMF keypad**, call duration timer, mic button, and **client-side 8 kHz narrowband downsampling** (via Web Audio API `OfflineAudioContext`) so the demo honestly reflects real phone audio quality.
* **Mandatory Opening Prompt:** *"Namaste, SRN Aspatal OPD seva mein swagat hai. Agar yeh emergency hai toh kripya abhi 108 dial karein."*
* **Minimal Voice + DTMF Confirmation Loop:**
  1. Collects complaint + age via voice (runs red-flag check immediately; emergency interrupts with 108 instructions and logs alert—never books OPD).
  2. TTS reads back captured summary: *"Aapki umar 62 saal aur samasya ghutne mein dard hai. Sahi hone par 1 dabayein. Galat hone par 2 dabayein. Staff callback ke liye 0 dabayein."*
  3. **Press `1`:** Saves `PRE_BOOKED` (`CALL-14`), announces reference number **twice** in Hindi, reminds caller to check in at the counter before cutoff.
  4. **Press `2` (Attempt 1):** Prompts once to re-record (`retry_count = 1`).
  5. **Press `2` (Attempt 2) or Press `0`:** Triggers **Manual Escalation** (`ESCALATED`)—adds caller to the counter's **Callback / Staff Review List** with attached audio clip (no infinite AI loop, no fake live transfer when unstaffed).

### 4. `/web` — Lightweight Relative Booking Portal (<100 KB)
* Built for literate relatives booking for parents/elders on slow mobile data. Strictly text-based (skips STT/TTS completely).
* **Anti-Tout Safeguards:**
  * Phone number verified with a 4-digit SMS OTP (TextBee); without an SMS key the OTP is shown in a labelled demo banner (never in production). Logged-in patients skip the OTP (phone verified at registration).
  * No daily cap on online bookings — a family can book several visits from one phone.
  * The booking QR + live tracker link are shown on screen and, with SMS set up, sent by SMS.
  * Displays check-in cutoff time after which unchecked-in bookings lapse.
* **Red-Flag Blocker:** Submitting chest pain, stroke signs, severe bleeding, or breathing distress **never creates a booking**. Replaces screen with a high-contrast red **"Emergency Detected — Dial 108 / Go to Nearest Hospital Emergency Now"** card with a `<a href="tel:108">` call button.
* **Privacy Rule:** Zero medical history is ever displayed on `/web`.
* **Success State:** Issues `PRE_BOOKED` reference (`WEB-14`), check-in instructions, and a scannable QR / link to `/track/<random_slug>`.

### 5. `/counter` — Registration Desk Gatekeeper (Clerk PC)
* Optimized for **10-second throughput** during peak 60-patient queues.
* **Top Pinned Alert Strip (Nurse / Casualty Escalation):** Flashing red banner + audio chime for `EMERGENCY` alerts from `/kiosk` or `/call` with 1-click audio clip and "Acknowledge / Escorted to Casualty" button (visually separated from clerical tasks).
* **Three Clean Tabs / Columns:**
  1. `Kiosk Drafts` (`DRAFT`)
  2. `Web & Phone Check-In` (`PRE_BOOKED`)
  3. `Escalated Callbacks` (`ESCALATED`)
* **Fast Default Card:** Shows patient name/age, **raw patient words**, async Ollama 3-line draft (if ready), editable **OPD Dropdown** (pre-selected with `suggested_opd`), **Priority Lane checkbox** (`Senior 60+` / `Pregnant` / `Disabled`), and two big buttons: **1-Tap Confirm & Issue Token** and **Discard** (clears accidental/child kiosk taps).
* **Flagged-Only Audio Rule:** Audio player is collapsed by default for clean routine drafts; it auto-expands and highlights amber ONLY when `stt_confidence < 0.72`, `status == ESCALATED`, or `is_red_flag == 1`.
* **Duplicate Warning Badge:** Highlights if the same `phone + name + age` already has an active record today.
* **Counter-Only Family Phone Lookup:** Search box by phone number returning a list of all family members (`Name, Age`) linked to that shared phone; clicking a member opens their past visit summaries (counter-only).
* **Confirm Action Output:** Issues official numeric token (e.g., `107`, Room `12`), displays printable slip modal with the random `/track/<slug>` QR code and Hindi floor wayfinding cue.
* **Manual Paper Backfill Drawer:** Quick form to backfill paper tokens issued during a power/server outage (`source = 'MANUAL'`).

### 6. `/doctor` — OPD Consultation Brief & Door Attendant Console
* Designed to operate smoothly on a **door attendant's cheap tablet/phone** or the doctor's browser.
* **OPD Selector Header:** Choose OPD (`MED`, `ORTHO`, `ENT`, `GYN`, `PAED`) + live **Doctor Status Toggle** (`In OPD` / `On Break` / `Closed`).
* **Active Patient Card (3 Lines Max — Zero Audio Clutter):**
  * **Disclaimer Banner:** *"Draft from patient intake — not verified clinical history."*
  * **Line 1:** **Patient said:** exact raw Hindi/Hinglish words (`raw_transcript`).
  * **Line 2:** **Duration & Key Facts:** from structured brief / closed answers + Age/Priority badge + any Cross-OPD Referral Note.
  * **Line 3:** **Flags / Structured Brief:** concise Ollama summary (or fallback template).
  * *(No audio player on the main doctor card—doctors seeing 150 patients/day have 2–3 minutes per patient.)*
* **Large Attendant Controls:**
  * **Call Next** (pulls next patient via Priority + 2:1 Walk-in:Booked interleaving; triggers `/display` Hindi announcement).
  * **Mark Absent** (moves active token to Absent list; lists Absent patients with a **Recall** button showing `Recalls: 1/2`).
  * **Refer / Next Stop Modal:**
    * *Cross-OPD Referral:* Select another OPD + 1-line note → creates linked token immediately (enforces loop cap + closed-OPD next-day priority).
    * *Lab / Pharmacy Next Stop:* 1-tap checkboxes (`Lab — Counter 4`, `X-Ray — Room 05`, `Pharmacy — Ground Floor`) added as slip/tracker instructions only.
  * **Mark Completed.**

### 7. `/display` — Waiting Hall Lobby TV & Serialized Hindi TTS
* Full-screen, high-contrast dark/light TV layout readable from 20 feet away; auto-reloads cleanly on connection recovery.
* **Strict Privacy:** Shows **ONLY Numeric Token + Room Number** (e.g., `107 → Room 12`, plus a compact "Up Next" strip per OPD). Never displays patient names or symptoms.
* **Serialized Announcement Queue:**
  * Maintains a FIFO client/server announcement queue so simultaneous calls across 5 OPDs **never overlap**.
  * Plays a soft hospital chime → speaks twice in Hindi: *"Token ek sau saat, kamra baarah. Token ek sau saat, kamra baarah."* → enforces a **4-second gap** before the next announcement.
  * Includes a 1-time "Enable Audio" button at launch (to satisfy browser autoplay policies).

### 8. `/track/<random_slug>` — Zero-App Patient Queue Tracker
* Accessed by scanning the printed slip QR or opening the link from `/web`.
* Displays **zero medical details and zero personal identifiers**.
* Shows:
  * Large Numeric Token (`Token 107`) & Room (`Room 12 — Hari Line`)
  * Live count: **"4 patients ahead of you"** (NEVER displays estimated minutes)
  * Live **Doctor Status Badge:** `Doctor in OPD` (green) or `Doctor on Break` (amber)
  * Linked Cross-OPD Referral or Next Stop instructions (`Next: Pharmacy — Ground Floor`) updated in real time via WebSocket.

### 9. `/admin` — Hospital Superintendent Analytics Dashboard
* Live SQLite aggregations refreshed via WebSocket/polling:
  * **Live Queue Depth per OPD** (bar breakdown showing Waiting / Absent / Completed)
  * **Average Wait Time per OPD** — strictly calculated as `called_at - checked_in_at` (from counter check-in, NOT from online booking time)
  * **Channel Split:** Kiosk vs. Phone vs. Web vs. Manual Backfill
  * **Red-Flag Casualty Alerts:** Total caught + breakdown by channel (`RAW_RULES` vs `LLM_RULES`)
  * **Clerk Override Rate:** `% of confirmed intakes where final_opd != suggested_opd` — explicitly labeled **Override Rate** (with note: *not true clinical accuracy; periodic doctor sample audit required*)
  * **Data Retention Monitor:** Count of stored `.wav` clips, auto-deletion policy (`30 days`), and a demo button to run the purge job.

---

## 8. Complete API & WebSocket Specification

### REST Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/`, `/kiosk`, `/call`, `/web`, `/counter`, `/doctor`, `/display`, `/track/{slug}`, `/admin` | Render HTML views |
| `POST` | `/api/kiosk/transcribe` | Upload `.wav` audio → `faster-whisper` STT → returns transcript, confidence, latency |
| `POST` | `/api/kiosk/submit` | Submit kiosk intake + answers → runs raw-text red-flag/OPD rules → creates `DRAFT` or `EMERGENCY`, triggers async Ollama |
| `POST` | `/api/call/audio` | Upload 8 kHz phone audio → STT + red-flag check → returns Hindi TTS read-back text/audio |
| `POST` | `/api/call/dtmf` | Handle keypad `1` (confirm `PRE_BOOKED`), `2` (retry up to 2x → `ESCALATED`), `0` (immediate `ESCALATED`) |
| `POST` | `/api/web/otp/request` | Send a 4-digit OTP by SMS (demo OTP on screen without an SMS key, never in production) |
| `POST` | `/api/web/submit` | Verify OTP + run raw-text red-flag blocker (108 even with a wrong OTP) → `PRE_BOOKED` or `108_BLOCK` |
| `GET` | `/api/counter/queue` | List `EMERGENCY`, `DRAFT`, `PRE_BOOKED`, and `ESCALATED` intakes |
| `GET` | `/api/counter/lookup?phone=...` | **Counter-only** family lookup returning matching patients & prior summaries |
| `POST` | `/api/counter/confirm/{intake_id}` | Clerk confirms/overrides OPD + priority → issues numeric `Token` + `track_slug` QR |
| `POST` | `/api/counter/discard/{intake_id}` | Marks junk/abandoned draft as `DISCARDED` |
| `POST` | `/api/counter/emergency/{intake_id}/ack` | Marks casualty alert as acknowledged/escorted |
| `POST` | `/api/counter/backfill` | Manual paper-token entry for outage recovery |
| `GET` | `/api/counter/audio/{intake_id}` | Streams saved `.wav` file for flagged/escalated playback |
| `GET` | `/api/doctor/{opd_code}/state` | Current active token, waiting queue, absent list, doctor status |
| `POST` | `/api/doctor/{opd_code}/call-next` | Runs Priority + 2:1 Walk-in:Booked interleaving → updates `/display` + triggers serialized Hindi TTS |
| `POST` | `/api/doctor/token/{token_id}/absent` | Marks active token `ABSENT` |
| `POST` | `/api/doctor/token/{token_id}/recall` | Recalls absent token (+3 positions back; enforces max 2 recalls) |
| `POST` | `/api/doctor/token/{token_id}/complete` | Marks consultation `COMPLETED` |
| `POST` | `/api/doctor/token/{token_id}/refer` | Cross-OPD linked token (with loop/closed checks) or Lab/Pharmacy `next_stop_markers` |
| `POST` | `/api/doctor/{opd_code}/status` | Updates `doctor_status` (`IN_OPD` / `ON_BREAK` / `CLOSED`) |
| `GET` | `/api/display/state` | Current "Now Serving" + "Up Next" tokens per OPD (numeric + room only) |
| `GET` | `/api/track/{slug}` | Public zero-PII queue position ("N ahead") + doctor status + next stops |
| `GET` | `/api/admin/metrics` | Live OPD depth, check-in wait times, channel split, override rate, retention stats |
| `POST` | `/api/demo/reset` | Resets DB and re-seeds clean OPD configuration |
| `POST` | `/api/demo/inject/{scenario_id}` | Runs a realistic pre-built scenario (`web_chest_pain`, `kiosk_knee_pain`, `call_escalation`) through the real pipeline |
| `POST` | `/api/demo/outage` | Toggles simulated outage flag across all connected WebSocket clients |
| `POST` | `/api/demo/mode` | Toggles `DEMO_MODE` (fast mock vs. live local Whisper/Ollama) |

### WebSocket Event Bus (`/ws/{role}`)
* Roles: `monitor` (`/`), `counter`, `doctor`, `display`, `track`, `kiosk`, `call`, `web`.
* Tracks live connected client counts per role and broadcasts `client_presence` updates to `/ws/monitor`.
* Standard Event Envelope:
  ```json
  {
    "type": "pipeline_step | queue_update | emergency_alert | display_announce | client_presence | outage_toggle | event_log",
    "channel": "KIOSK | PHONE | WEB | COUNTER | DOCTOR | DISPLAY | SYSTEM",
    "stage": "INTAKE | STT | RULES | LLM | COUNTER | QUEUE | DISPLAY | ALERT",
    "severity": "INFO | WARN | EMERGENCY",
    "latency_ms": 4,
    "message": "Red flag 'chest me bhaari pan' caught by RAW_RULES -> Booking blocked",
    "payload": {}
  }
  ```

---

## 9. Local Setup & Running (Zero Secret Keys)

### Quick Start (Instant Demo Mode — Runs on Any Laptop)
```bash
git clone <repo-url>
cd opd-intake-hub
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# Starts cleanly with zero API keys; falls back gracefully if Ollama/Whisper aren't installed yet
DEMO_MODE=true python run.py
```

### Full Local Open-Source AI Mode (Offline ML Models)
1. **Install Ollama & pull a 3B model:**
   ```bash
   ollama pull qwen2.5:3b
   ```
2. **Install `faster-whisper` (downloads `small` model locally on first run) & optional Piper Hindi TTS:**
   ```bash
   pip install faster-whisper piper-tts
   ```
3. **Run the unified server on LAN:**
   ```bash
   DEMO_MODE=false WHISPER_MODEL=small OLLAMA_MODEL=qwen2.5:3b python run.py
   ```
   `run.py` binds to `0.0.0.0:8000` and prints the laptop's local Wi-Fi IP (`http://192.168.x.x:8000`) so tablets and phones on the same hotspot connect immediately via QR codes on `/`.

---

## 10. Multi-Device & Single-Screen Demo Choreography (3 Minutes)

### Hardware Layout (Multi-Device Hotspot Mode)
* **Projector / Main Screen:** `/` (Main Server Control Center)
* **₹8,000 Android Tablet + Wired Handset/Headset:** `/kiosk`
* **Smartphone 1:** `/web` & `/call`
* **Desk Laptop:** `/counter` & `/doctor` (or a second phone for the door attendant)
* **Second Monitor / TV (with speakers):** `/display`

*(For online/solo judges clicking a live URL, `/` provides embedded split-screen `<iframe>` previews for every endpoint—no second device required.)*

### Exact 3-Minute Demo Script
* **0:00–0:20 (Problem):** Show real Indian OPD queue footage + 1-line problem: registration clerks are the bottleneck, wrong-OPD routing forces patients to wait twice, and emergencies hide in general queues.
* **0:20–0:55 (Safety First — `/web` Red Flag Blocker):** A relative types Hinglish *"chest me bhaari pan, saans phool rahi"* on `/web`. On `/`, judges watch `RAW_RULES` fire in **<10 ms** before the LLM even runs—booking is **blocked**, `/web` flashes **Dial 108 / Go to Emergency**, and no OPD slot is wasted.
* **0:55–1:40 (Human-in-the-Loop — `/kiosk` → `/counter`):** At the assisted `/kiosk` tablet, an elderly Hinglish speaker describes knee pain via corded mic. Whisper transcribes locally, TTS reads back, and Draft `#14` pops onto `/counter`. Clerk verifies in **1 tap**, toggles **Senior 60+ Priority**, and issues **Token 107 (Room 11)** + printable QR tracker while Ollama finishes the 3-line summary asynchronously in the background.
* **1:40–2:10 (Phone Escalation — `/call` → `/counter`):** On `/call` (8 kHz audio), a caller's dialect triggers a mishearing; caller presses `2` twice → automatic **Manual Escalation** pins an amber callback card + audio clip onto `/counter` instead of trapping the caller in an AI loop.
* **2:10–2:45 (Hospital Flow — `/doctor` → `/display` → Cross-OPD Referral):** On `/doctor`, the attendant sees the clean 3-line brief + raw words + disclaimer and clicks **Call Next**. `/display` lights up `Token 107 → Room 11` and announces twice in serialized Hindi TTS. Doctor clicks **Refer → Ortho** → linked Ortho token spawns automatically with zero re-registration; `/track/<slug>` updates live on a phone.
* **2:45–3:00 (Close & Cost):** Flash `/admin` (live wait times from check-in + clerk override rate) and close: *"One on-site FastAPI server, open-source local models, zero recurring AI API fees, humans confirm every decision."*

---

## 11. 3-Person Team Split & Build Order

| Track | Responsibilities |
|---|---|
| **1. Voice & Local AI Pipeline** | `stt_service.py` (`faster-whisper` / IndicWhisper), `tts_service.py` (Piper / Indic TTS + serialized `/display` audio queue), `llm_worker.py` (async Ollama JSON + template fallback), 8 kHz audio downsampling, testing with 20+ noisy elderly Hindi/Hinglish recordings. |
| **2. Core Logic, Safety & Backend** | `database.py` (SQLite WAL + backup), `rules_engine.py` (Hinglish synonyms, raw-text red-flag detector, 5-OPD router), `question_scripts.py`, `state_machine.py` (interleaving, recall caps, referral loop guard, dedupe, 30-day retention), `event_bus.py` (WebSockets), all REST routes. |
| **3. Frontend Screens, Control Center & Pitch** | All 9 lightweight HTML/JS views (reusing one shared patient-card pattern across `/counter` & `/doctor`), `/` Main Server Control Center (live pipeline SVG, QR join modals, `<iframe>` drawer, demo toolbar), PWA manifest, 3-minute demo video, and pitch deck. |

### Order of Execution
1. **End-to-End Skeleton First:** SQLite WAL + FastAPI + raw-text rules + `/kiosk` → `/counter` → `/doctor` → `/display` working cleanly in `DEMO_MODE`.
2. **Add Channels & Safety Guards:** Wire `/web` (OTP + 108 blocker), `/call` (8 kHz + DTMF + escalation), `/track/<slug>`, `/admin`, and `/` Control Center.
3. **Swap In Live Models & Stress-Test:** Connect real `faster-whisper`, Piper TTS, and Ollama; test with 20+ family/elderly Hinglish recordings and verify fallback timeouts + outage mode.
4. **Polish, Deploy & Record:** Tune UI contrast/icons for tablets and TVs, record the 3-minute demo video using real multi-device screens, and finalize slides.

---

## 12. Real-World Pilot Plan & Production Roadmap

### 1-Month Pilot Target: SRN Hospital, Prayagraj
* **Scope:** Single busy OPD (General Medicine) + 1 assisted help-desk kiosk (handset mic + volunteer) + existing counter PC + 1 waiting-hall TV + UPS backup + printed paper-token fallback book + 1-page runbook with named technical owner.
* **Signed-Off Clinical Safety:** Hospital medical officer reviews and signs off on the red-flag rule list prior to go-live.
* **Metrics Measured:**
  * Counter registration time per patient (seconds)
  * Wrong-OPD redirections per day
  * Clerk override rate + periodic 50-case doctor audit for true routing accuracy
  * Kiosk intake duration (must stay < 90 seconds so the kiosk never becomes a bottleneck)

### Production Roadmap (Explicitly Scoped Post-Hackathon)
1. **HMIS Bridge (Priority #1):** Sync tokens and demographic fields directly with **e-Hospital / NIC** or state HMIS so clerks never perform double data entry.
2. **ABDM Scan & Register Sandbox Integration:** Ingest ABHA QR demographic payloads automatically so patients skip spelling name/age.
3. **Production Telephony via Asterisk PBX:** Swap the browser `/call` simulator for an on-premise **Asterisk** server (open-source PBX) connected to the hospital's SIP trunk / PRI / GSM gateway using **Asterisk ARI + AudioSocket** streaming directly into the exact same FastAPI `/api/call/*` engine.
4. **Regional Dialect Expansion:** Fine-tune/evaluate **AI4Bharat IndicWhisper** & **Indic TTS** on local Awadhi, Bhojpuri, and regional accents.

---

## 13. Implementation Notes for Claude Code

When generating this repository from this README:
1. Build **every file in Section 4** completely—no placeholder `TODO` stubs for core flows.
2. Guarantee **`python run.py` works out of the box** on any machine with Python 3.11+ even when Ollama, `faster-whisper`, and Piper binaries are NOT installed (automatically detect availability at startup and fall back cleanly to `DEMO_MODE` deterministic mocks + browser `hi-IN` Web Speech API TTS, while supporting full live local Whisper/Ollama/Piper whenever installed).
3. Enforce **every invariant in Section 1 and Section 6** with automated `pytest` tests in `tests/` covering:
   * Raw-text red-flag detection even if LLM drops the symptom.
   * `/web` and `/call` blocking emergency OPD booking and directing to `108`.
   * Non-blocking token issuance when Ollama is slow/offline.
   * Priority + 2:1 Walk-in:Pre-Booked queue interleaving.
   * Recall cap (max 2) and Cross-OPD referral loop prevention.
   * Same-day duplicate detection and anti-tout 1-booking/phone/OPD/day enforcement.
   * Random unguessable `/track/<slug>` and zero medical history exposure on `/web`.
4. Ensure `/` (Main Server Control Center) has a live animated SVG/HTML pipeline, live WebSocket client badges, locally generated QR join modals, an embedded split-screen `<iframe>` viewer, a human-readable live event ticker, and working Demo Toolbar controls (`Reset DB`, `Inject Scenario`, `Simulate Outage`, `Toggle Demo Mode`).

> **Deployment note:** the production deployment adapts this spec — the frontend becomes static files on GitHub Pages and the backend/AI run on two EC2 instances. See [`docs/DEPLOYMENT_PLAN.md`](docs/DEPLOYMENT_PLAN.md).
