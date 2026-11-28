# OPD Intake & Flow Hub — React + TypeScript + Tailwind CSS Frontend

React 19 + TypeScript + Tailwind CSS v4 frontend built with Vite. Configured so production builds sync directly into `frontend/` (`index.html` + route HTMLs, `js/`, `css/app.css`, `icons/`, `manifest.json`, `sw.js`, `404.html`) — compatible with FastAPI single-server mode (`:8000`), local Nginx (`docker compose up` on `:8080`), and GitHub Pages with **zero backend changes**.

## Screens

| Route | Page Component | Notes |
|---|---|---|
| `/` | `ControlCentrePage.tsx` | Live SVG pipeline (`/ws/monitor`), connected stations + presence, QR join modal (`/api/qr`), split-frame iframe drawer, event ticker, demo toolbar, Feature status |
| `/kiosk` | `KioskPage.tsx` | PWA (`manifest.json`, `sw.js`), consent + tap-only fallback, push-to-talk 16 kHz WAV (`/api/kiosk/transcribe`), closed questions (`/api/scripts`), read-back, ref ticket, red emergency takeover |
| `/call` | `CallPage.tsx` | Phone bezel UI, DTMF keypad + keyboard input, timer, opening 108 prompt, 8 kHz narrowband WAV (`/api/call/audio` + `/api/call/dtmf`), barge-in |
| `/web` | `WebBookingPage.tsx` | Family booking, demo OTP banner + auto-fill, 108 blocker (`tel:108`), success ticket with QR + live tracker link |
| `/counter` | `CounterPage.tsx` | Staff PIN gated, sticky casualty strip + alarm + ack, 3 queue tabs, editable intake cards, protected audio blob player (`X-Staff-Pin`), family phone lookup, printable slip, paper backfill |
| `/doctor` | `DoctorPage.tsx` | Staff PIN gated, OPD selector (`?opd=` / `localStorage`), status toggle, 3-block brief + disclaimer, Call Next (`N` shortcut) / Absent / Recall / Complete / Refer modal |
| `/display` | `DisplayPage.tsx` | Lobby TV (zero PII — tokens & rooms only), Enable Audio overlay, serialized FIFO announcements (chime → Hindi TTS ×2 → 4 s gap, `boot_id` dedupe) |
| `/track/:slug` | `TrackPage.tsx` | Zero-PII mobile queue tracker (`/track/:slug` or `/track?s=:slug`), live via `/ws/track`, follows referrals & next stops |
| `/admin` | `AdminPage.tsx` | Staff PIN gated, `/api/admin/metrics`, KPI cards, queue depth stacked bars, channel/red-flag breakdowns, override rate, retention monitor + purge |

## Development & Build

```bash
cd frontend
npm install

# Dev server on http://localhost:8080 (proxies /api & /ws to http://localhost:8000)
npm run dev

# Type-check + production build (syncs FastAPI/Nginx/Pages static files into frontend/)
npm run build
```

## Smoke Tests

```bash
cd frontend/tests && npm ci && npx playwright test --trace off
```
