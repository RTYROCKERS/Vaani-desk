# OPD Intake & Flow Hub — React + TypeScript + Tailwind CSS Frontend

React 19 + TypeScript + Tailwind CSS v4 frontend built with Vite. Source lives in `src/` + `public/`; `npm run build` writes the site to `dist/` (gitignored — build output is never committed): `index.html`, one HTML per route (`kiosk.html` and `kiosk/index.html`, …), `404.html` (SPA shell for deep links like `/track/<slug>`), `js/`, `css/app.css`, `icons/`, `manifest.json`, `sw.js`.

Who serves `dist/`: GitHub Pages (built in the `frontend-pages` workflow with `VITE_BASE=/<repo>/`), local nginx (`docker compose up` builds `frontend/Dockerfile`), or FastAPI single-server mode (`python run.py` serves `../frontend/dist` when it exists).

## Screens

| Route | Page Component | Notes |
|---|---|---|
| `/` | `ControlCentrePage.tsx` | Live SVG pipeline (`/ws/monitor`), connected stations + presence, QR join modal (`/api/qr`), split-frame iframe drawer, event ticker, demo toolbar, Feature status |
| `/kiosk` | `KioskPage.tsx` | **Voice-first**: one tap, then the kiosk speaks and listens hands-free (voice-activity detection). The complaint (`/api/kiosk/transcribe`, or typed → `/api/kiosk/understand`) pre-fills department + duration; only open questions are asked, answered by voice (`/api/kiosk/answer`) or by tapping; name/age by voice; spoken read-back “सही है?”; ticket shows the likely department + room. Taps/typing interrupt the voice loop; a newer prompt always cancels an older one. |
| `/call` | `CallPage.tsx` | Phone bezel UI, DTMF keypad + keyboard input, timer, opening 108 prompt, 8 kHz narrowband WAV (`/api/call/audio` + `/api/call/dtmf`), barge-in |
| `/web` | `WebBookingPage.tsx` | Family booking, demo OTP banner + auto-fill, 108 blocker (`tel:108`), success ticket with QR + live tracker link |
| `/counter` | `CounterPage.tsx` | STAFF + COUNTER desk, sticky casualty strip + alarm + ack, 3 queue tabs, editable intake cards, protected audio blob player (Bearer session), family phone lookup, printable slip, paper backfill |
| `/pharmacy` | `PharmacyPage.tsx` | STAFF + PHARMACY desk medicine counter: token lookup, prescription (paper entry too), availability/substitution, billing, counter pickup or home delivery (address from the patient's tracker request), receipt |
| `/doctor` | `DoctorPage.tsx` | Prescription editor for the active token (→ /pharmacy).  DOCTOR (own OPD; only an admin gets the OPD selector), status toggle, 3-block brief + disclaimer, Call Next (`N` shortcut) / Absent / Recall / Complete / Refer modal |
| `/display` | `DisplayPage.tsx` | Lobby TV (zero PII — tokens & rooms only), Enable Audio overlay, serialized FIFO announcements (chime → Hindi TTS ×2 → 4 s gap, `boot_id` dedupe) |
| `/track/:slug` | `TrackPage.tsx` | Zero-PII mobile queue tracker (`/track/:slug` or `/track?s=:slug`), live via `/ws/track`, follows referrals & next stops |
| `/admin` | `AdminPage.tsx` | ADMIN: People tab (accounts) + `/api/admin/metrics`, KPI cards, queue depth stacked bars, channel/red-flag breakdowns, override rate, retention monitor + purge |

## Development & Build

```bash
cd frontend
npm install

# Dev server on http://localhost:8080 (proxies /api & /ws to http://localhost:8000)
npm run dev

# Type-check + production build into dist/ (VITE_BASE=/Vaani-desk/ for a GitHub Pages project site)
npm run build
```

## Smoke Tests

```bash
cd frontend/tests && npm ci && npx playwright test --trace off
```
