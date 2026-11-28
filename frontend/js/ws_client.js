// /ws/{role} client: auto-reconnect with backoff, keepalive ping, shared status bar + paper-token banner.
import { WS_BASE, getPin } from "./api.js";

const STAFF_ROLES = new Set(["counter", "doctor", "admin"]);
const BANNER_TEXT = "SERVER OFFLINE — USE PAPER TOKEN BOOK (MANUAL FALLBACK)";
const state = { online: false, outage: false, reconnecting: false };
// A dropped socket (phone screen lock, Wi-Fi blip, proxy reload, redeploy) usually reconnects within seconds:
// only show the full-screen paper-token banner when the server has been unreachable for OFFLINE_GRACE_MS.
// A *simulated* outage (outage_toggle) still shows it immediately.
const OFFLINE_GRACE_MS = 4000;
let graceTimer = null;
const listeners = new Set();

function bar() { return document.getElementById("statusbar"); }

/** Insert the compact top status bar (+ hidden offline banner) at the top of <body>. */
export function mountStatusBar(title, { home = true } = {}) {
  if (bar()) return;
  const sb = document.createElement("div");
  sb.id = "statusbar"; sb.className = "statusbar no-print";
  sb.innerHTML = `<span class="brand-mark"><svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#4ca3a8"/><path d="M27 14h10v13h13v10H37v13H27V37H14V27h13z" fill="#0c1719"/></svg><span class="title"></span></span>
    <span class="spacer"></span>
    <span class="conn-pill" data-testid="server-status"><span class="dot"></span><span class="label">Connecting…</span></span>
    ${home ? '<a class="sb-link" href="/" title="Control centre">Control centre</a>' : ""}`;
  sb.querySelector(".title").textContent = title;
  const banner = document.createElement("div");
  banner.id = "offline-banner"; banner.className = "offline-banner no-print"; banner.hidden = true;
  banner.setAttribute("role", "alert"); banner.setAttribute("data-testid", "offline-banner");
  banner.textContent = BANNER_TEXT;
  document.body.prepend(banner);
  document.body.prepend(sb);
  render();
}

function render() {
  const sb = bar();
  if (sb) {
    const dot = sb.querySelector(".dot"), label = sb.querySelector(".label");
    dot.className = "dot " + (state.online && !state.outage ? "on" : state.reconnecting && !state.outage ? "warn" : "off");
    label.textContent = state.outage ? "Simulated outage" : state.online ? "Server Online"
      : state.reconnecting ? "Reconnecting…" : "Server Offline";
  }
  const b = document.getElementById("offline-banner");
  if (b) b.hidden = !state.outage && (state.online || state.reconnecting);
  listeners.forEach((fn) => fn({ ...state }));
}

export function onConnectionChange(fn) { listeners.add(fn); fn({ ...state }); return () => listeners.delete(fn); }
export function connectionState() { return { ...state }; }
export function setOutage(v) { state.outage = !!v; render(); }

/**
 * connectWS("counter", { onEvent(evt), onOpen(), onClose() }) → { close() }
 * Staff roles send ?pin= (backend contract); the PIN lives only in sessionStorage.
 */
export function connectWS(role, { onEvent, onOpen, onClose } = {}) {
  let ws = null, retry = 0, closed = false, ping = null, timer = null;
  const open = () => {
    if (closed) return;
    let url = `${WS_BASE}/ws/${role}`;
    const pin = getPin();
    if (STAFF_ROLES.has(role) && pin) url += `?pin=${encodeURIComponent(pin)}`;
    try { ws = new WebSocket(url); } catch { schedule(); return; }
    ws.onopen = () => {
      retry = 0; clearTimeout(graceTimer); state.online = true; state.reconnecting = false; render();
      ping = setInterval(() => { try { ws.send("ping"); } catch { /* reconnect handles it */ } }, 30000);
      onOpen && onOpen();
    };
    ws.onmessage = (m) => {
      let evt; try { evt = JSON.parse(m.data); } catch { return; }
      if (evt.type === "pong") return;
      if (evt.type === "hello") { state.outage = !!(evt.payload && evt.payload.outage); render(); }
      if (evt.type === "outage_toggle") { state.outage = !!(evt.payload && evt.payload.outage); render(); }
      onEvent && onEvent(evt);
    };
    ws.onclose = (e) => {
      clearInterval(ping);
      if (state.online) { // just lost it: grace period before declaring the server offline
        state.online = false; state.reconnecting = true; clearTimeout(graceTimer);
        graceTimer = setTimeout(() => { state.reconnecting = false; render(); }, OFFLINE_GRACE_MS);
      }
      render();
      onClose && onClose(e);
      if (e.code === 4401) window.dispatchEvent(new CustomEvent("opd:auth-required"));
      schedule();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  };
  const schedule = () => {
    if (closed) return;
    const delay = Math.min(10000, 1000 * 2 ** retry++) + Math.random() * 400;
    clearTimeout(timer);
    timer = setTimeout(open, delay);
  };
  // Back in the foreground / network back: reconnect now instead of waiting out the backoff.
  const kick = () => {
    if (closed || document.visibilityState === "hidden") return;
    if (!ws || ws.readyState === WebSocket.CLOSED) { retry = 0; clearTimeout(timer); open(); }
  };
  document.addEventListener("visibilitychange", kick);
  window.addEventListener("online", kick);
  open();
  return {
    close() {
      closed = true; clearTimeout(timer); clearInterval(ping);
      document.removeEventListener("visibilitychange", kick); window.removeEventListener("online", kick);
      if (ws) ws.close();
    },
    reconnect() { if (ws) ws.close(); },
  };
}
