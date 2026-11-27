# OPD Intake & Flow Hub — static frontend

Plain HTML + vanilla ES modules + self-hosted CSS. No bundler, no CDNs, no web fonts, relative asset paths
(GitHub Pages serves the site under `/Vaani-desk/`).

| Screen | File | Notes |
|---|---|---|
| `/` Control centre | `index.html` | pipeline SVG (`/ws/monitor`), stations + presence, QR join (`/api/qr`), split-frame iframes, ticker, demo toolbar, **Feature status** (`/api/config.features`) |
| `/kiosk` | `kiosk.html` | PWA (`manifest.json`, `sw.js`), consent + "Bina Recording Counter Jayein", push-to-talk → `/api/kiosk/transcribe`, closed questions from `/api/scripts`, read-back, ref number, red emergency screen |
| `/call` | `call.html` | phone UI, DTMF keypad, timer, opening 108 prompt, 8 kHz WAV via `OfflineAudioContext`, `/api/call/audio` + `/api/call/dtmf` with `call_token` |
| `/web` | `web.html` | < 100 KB, demo OTP banner ("no SMS sent"), 108 blocker (`tel:108`), success card with QR + tracker link, daily-limit error |
| `/counter` | `counter.html` | PIN login only when `features.staff_pin == "set"`, casualty strip + alarm + ack, 3 tabs, 1-tap confirm, flagged-only audio (fetched with `X-Staff-Pin` → blob URL), duplicate badge, family lookup, printable slip, paper backfill |
| `/doctor` | `doctor.html` | OPD selector, status toggle, 3-line brief + disclaimer, Call Next / Absent / Recall n/2 / Complete / Refer |
| `/display` | `display.html` | numbers + rooms only, Up Next, Enable Audio, serialized FIFO: chime → speak ×2 → 4 s gap (`/api/tts` WAV or 204 → Web Speech `hi-IN`) |
| `/track/<slug>` | `track.html?s=<slug>` | zero PII, "N patients ahead", doctor status, next stops, follows referrals, live via `/ws/track`; `404.html` redirects `/track/<slug>` |
| `/admin` | `admin.html` | `/api/admin/metrics`, override-rate note, retention monitor + run purge |

Shared: `js/config.js` (`API_BASE` / `WS_BASE`; default = same host, port 8000), `js/api.js` (fetch wrapper,
`X-Staff-Pin` from `sessionStorage` on staff endpoints, `{error:{code,message}}` → `ApiError`), `js/ws_client.js`
(auto-reconnect, status bar, "SERVER OFFLINE — USE PAPER TOKEN BOOK" banner on disconnect or `outage_toggle`),
`js/ui.js` (DOM helpers — untrusted text is only ever set with `textContent`), `js/audio.js`.

**Config at deploy:** `.github/workflows/frontend-pages.yml` overwrites `js/config.js` from the Actions variable
`API_PUBLIC_URL` (must be `https://…`; WS becomes `wss://…`). Nothing host-specific is committed.

**Local:** `docker compose up` from the repo root serves this folder with nginx on http://localhost:8080
(`infra/local/nginx.conf`, non-root, read-only). Smoke tests: `cd frontend/tests && npm ci && npx playwright test --trace off`
against the running stack (`BASE_URL`, `API_URL` override the defaults).

**Production E2E** (never on push): `playwright.prod.config.js` + `tests/prod/e2e.prod.js` run against GitHub Pages
and the live API from the dispatch-only `prod-verify` workflow (PIN from secrets). Locally against a production-mode
stack: `BASE_URL=… API_URL=… STAFF_PIN=… npx playwright test -c playwright.prod.config.js --trace off`.

**Audio notes (Session 4):** `js/audio.js` uses one shared `<audio>` element unlocked by the first tap (Dial, Consent,
Enable Audio), which iOS/Safari autoplay rules require, plus `stopSpeaking()` for barge-in. The call page accepts
mic and keypad input while the IVR is speaking and speaks Devanagari (`speak.text_hi`). `ws_client.js` waits 4 s
before showing the paper-token banner for a dropped socket and reconnects as soon as the tab is visible again.
