// /ws/{role} client: auto-reconnect with backoff, keepalive ping, shared status bar + paper-token banner.
import { WS_BASE, getPin } from "./api.js";

const STAFF_ROLES = new Set(["counter", "doctor", "admin"]);
const BANNER_TEXT = "SERVER OFFLINE — USE PAPER TOKEN BOOK (MANUAL FALLBACK)";
const state = { online: false, outage: false };
const listeners = new Set();

function bar() { return document.getElementById("statusbar"); }

/** Insert the compact top status bar (+ hidden offline banner) at the top of <body>. */
export function mountStatusBar(title, { home = true } = {}) {
  if (bar()) return;
  const sb = document.createElement("div");
  sb.id = "statusbar"; sb.className = "statusbar no-print";
  sb.innerHTML = `<span class="title"></span><span class="spacer"></span>
    <span data-testid="server-status"><span class="dot"></span><span class="label">Connecting…</span></span>
    ${home ? '<a href="./index.html" title="Control centre">⌂ Control centre</a>' : ""}`;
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
    dot.className = "dot " + (state.online && !state.outage ? "on" : "off");
    label.textContent = state.outage ? "Simulated outage" : state.online ? "Server Online" : "Server Offline";
  }
  const b = document.getElementById("offline-banner");
  if (b) b.hidden = state.online && !state.outage;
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
      retry = 0; state.online = true; render();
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
      clearInterval(ping); state.online = false; render();
      onClose && onClose(e);
      if (e.code === 4401) window.dispatchEvent(new CustomEvent("opd:auth-required"));
      schedule();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  };
  const schedule = () => {
    if (closed) return;
    const delay = Math.min(10000, 1000 * 2 ** retry++) + Math.random() * 400;
    timer = setTimeout(open, delay);
  };
  open();
  return {
    close() { closed = true; clearTimeout(timer); clearInterval(ping); if (ws) ws.close(); },
    reconnect() { if (ws) ws.close(); },
  };
}
