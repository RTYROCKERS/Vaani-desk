// "/" Server Control Centre: pipeline SVG, stations + presence, QR join, split frames, ticker, demo toolbar, features.
import { api, API_BASE, loadConfig } from "../api.js";
import { connectWS, mountStatusBar, setOutage } from "../ws_client.js";
import { $, h, clear, toast, errText, fmtTime, debounce, modal, featureRows, ensureStaff } from "../ui.js";

mountStatusBar("Control Centre", { home: false });

const STATIONS = [
  { role: "kiosk", path: "/kiosk.html", title: "/kiosk", unit: "Tablet", desc: "Assisted voice help-desk" },
  { role: "call", path: "/call.html", title: "/call", unit: "Caller", desc: "Browser phone IVR (8 kHz + DTMF)" },
  { role: "web", path: "/web.html", title: "/web", unit: "Browser", desc: "Relative booking (<100 KB)" },
  { role: "counter", path: "/counter.html", title: "/counter", unit: "Clerk PC", desc: "Registration gatekeeper" },
  { role: "doctor", path: "/doctor.html", title: "/doctor", unit: "Attendant", desc: "3-line brief + Call Next" },
  { role: "display", path: "/display.html", title: "/display", unit: "TV", desc: "Lobby board + Hindi TTS" },
  { role: "track", path: null, title: "/track", unit: "Tracker", desc: "Patient QR queue trackers" },
  { role: "admin", path: "/admin.html", title: "/admin", unit: "Dashboard", desc: "Superintendent pulse" },
];
const snapshots = {};
let presence = {};
let cfg = null;

// ------------------------------------------------------------------ stations
function renderStations() {
  const box = clear($("#stations"));
  for (const s of STATIONS) {
    const n = presence[s.role] || 0;
    const card = h("article", { class: `panel station ${n ? "online" : "offline"}`, "data-testid": `station-${s.role}` },
      h("h3", {}, h("span", { class: `dot ${n ? "on" : ""}` }), s.title),
      h("div", { class: "small muted" }, s.desc),
      h("div", { class: "small", "data-testid": `presence-${s.role}` }, `${n} ${s.unit}${n === 1 ? "" : "s"} online`),
      h("div", { class: "snap" }, snapshots[s.role] || ""),
      h("div", { class: "actions" },
        s.path && h("a", { class: "btn small", href: `.${s.path}`, target: "_blank", rel: "noopener" }, "Open"),
        s.path && h("button", { class: "btn small", onclick: () => showQr(s), "data-testid": `qr-${s.role}` }, "QR Join")));
    box.append(card);
  }
}

function showQr(s) {
  const img = h("img", { class: "qr-big", alt: `QR code to join ${s.title}`, src: `${API_BASE}/api/qr?path=${encodeURIComponent(s.path)}` });
  modal(`Scan to join ${s.title}`, h("div", { class: "stack center" }, img,
    h("p", { class: "small muted" }, "The QR points at FRONTEND_BASE_URL on the server. For phones on the same Wi-Fi, set FRONTEND_BASE_URL / ALLOWED_ORIGINS to this machine's LAN address in .env.")));
}

const refreshSnapshots = debounce(async () => {
  try {
    const d = await api("/api/display/state");
    const serving = d.boards.filter((b) => b.now_serving).map((b) => `Token ${b.now_serving} · Room ${b.room_number}`);
    snapshots.display = serving.length ? `Now Serving: ${serving.slice(0, 2).join(", ")}` : "No token called yet";
    snapshots.doctor = d.boards.map((b) => `${b.opd_code}: ${b.doctor_status.replace("_", " ")}`).join(" · ");
  } catch { /* offline */ }
  try {
    const q = await api("/api/counter/queue");
    snapshots.counter = `${q.drafts.length} Drafts · ${q.prebooked.length} Pre-booked · ${q.escalated.length} Escalated`
      + (q.emergencies.length ? ` · ${q.emergencies.length} CASUALTY` : "");
  } catch (e) { snapshots.counter = e.status === 401 ? "Staff PIN needed" : ""; }
  renderStations();
}, 400);

// ------------------------------------------------------------------ pipeline
const NODE_OF_CHANNEL = { KIOSK: "kiosk", PHONE: "call", WEB: "web" };
const timers = {};
function light(node, cls, label) {
  const g = document.getElementById(`n-${node}`); if (!g) return;
  g.classList.remove("pass", "async", "block", "pulse");
  void g.getBBox; // restart animation
  g.classList.add(cls, "pulse");
  if (label !== undefined) g.querySelector(".lat").textContent = label;
  clearTimeout(timers[node]);
  timers[node] = setTimeout(() => g.classList.remove("pass", "async", "block", "pulse"), cls === "block" ? 9000 : 5000);
}
const ms = (v) => (v === null || v === undefined ? "" : v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`);

function drivePipeline(e) {
  const input = NODE_OF_CHANNEL[e.channel];
  const emergency = e.severity === "EMERGENCY";
  if (input && ["pipeline_step", "emergency_alert", "event_log"].includes(e.type)) light(input, emergency ? "block" : "pass", "");
  if (e.type === "pipeline_step" && e.stage === "STT") light("stt", e.severity === "WARN" ? "async" : "pass", ms(e.latency_ms));
  if (e.type === "pipeline_step" && e.stage === "RULES") {
    light("rules", "pass", ms(e.latency_ms)); light("router", "pass", "Draft / Pre-booked");
    light("llm", "async", "Drafting…");
  }
  if (emergency && (e.type === "emergency_alert" || e.type === "event_log")) {
    light("rules", "block", ms(e.latency_ms)); light("router", "block", "Casualty / 108");
  }
  if (e.type === "pipeline_step" && e.stage === "COUNTER") {
    light("router", e.severity === "WARN" ? "async" : "pass", e.severity === "WARN" ? "Escalated" : "Token issued");
  }
  if (e.type === "llm_update") {
    const ok = e.payload && e.payload.llm_status === "READY";
    light("llm", ok ? "pass" : "async", ok ? `ready ${ms(e.latency_ms)}` : "template fallback");
  }
  if (e.type === "display_announce") light("tts", "pass", `Token ${e.payload.token_number}`);
}

// ------------------------------------------------------------------ ticker
const TICK_TYPES = new Set(["pipeline_step", "event_log", "emergency_alert", "display_announce", "llm_update", "outage_toggle", "mode_toggle"]);
function tick(e, prepend = true) {
  if (!TICK_TYPES.has(e.type) || !e.message) return;
  const list = $("#ticker");
  const li = h("li", { class: e.severity || "INFO" }, h("time", {}, fmtTime(e.ts) || new Date().toTimeString().slice(0, 8)),
    `· ${e.message}${e.latency_ms !== null && e.latency_ms !== undefined && !/ms\)|\(\d/.test(e.message) ? ` (${ms(e.latency_ms)})` : ""}`);
  prepend ? list.prepend(li) : list.append(li);
  while (list.children.length > 200) list.lastChild.remove();
}

// ------------------------------------------------------------------ features / mode
function renderFeatures() {
  const f = cfg.features || {};
  clear($("#features")).append(...featureRows(f),
    h("div", { class: "small muted", style: { marginTop: "6px" } }, `APP_ENV=${cfg.app_env || "?"} · DEMO_MODE=${cfg.demo_mode} · v${cfg.version}`));
  const b = $("#mode-badge");
  b.textContent = cfg.demo_mode ? "Fast demo mode (instant mocks)" : cfg.ai_configured ? "Live local AI" : "Demo mode off — AI not configured";
  b.className = `badge ${cfg.demo_mode ? "warn" : cfg.ai_configured ? "ok" : "warn"}`;
  setOutage(cfg.outage);
  $("#btn-outage").textContent = cfg.outage ? "End Simulated Outage" : "Simulate Server Outage";
}
async function reloadConfig() {
  try { cfg = await loadConfig(true); renderFeatures(); }
  catch (e) { clear($("#features")).append(h("p", { class: "alert bad" }, `Backend unreachable at ${API_BASE} — ${errText(e)}`)); }
}

// ------------------------------------------------------------------ toolbar
async function staffCall(fn) {
  try { await ensureStaff(cfg); await fn(); } catch (e) { if (e.message !== "staff_locked") toast(errText(e), "bad"); }
}
$("#btn-reset").onclick = () => staffCall(async () => {
  if (!confirm("Reset the demo database and seed fresh sample queues?")) return;
  const r = await api("/api/demo/reset", { method: "POST" });
  clear($("#ticker")); toast(`Demo DB reset · ${r.seeded_tokens ?? 0} sample tokens`, "ok"); refreshSnapshots();
});
$("#btn-inject").onclick = () => staffCall(async () => {
  const id = $("#scenario").value; if (!id) { toast("Choose a scenario first"); return; }
  const r = await api(`/api/demo/inject/${id}`, { method: "POST" });
  toast(`Injected: ${r.title}`, "ok");
});
$("#btn-outage").onclick = () => staffCall(async () => {
  const r = await api("/api/demo/outage", { method: "POST", json: { active: !(cfg && cfg.outage) } });
  cfg.outage = r.outage; renderFeatures();
});
$("#btn-mode").onclick = () => staffCall(async () => {
  const r = await api("/api/demo/mode", { method: "POST", json: {} });
  toast(`Demo mode ${r.demo_mode ? "ON" : "OFF"} — AI path: ${r.effective_ai}`); await reloadConfig();
});

async function loadScenarios() {
  try {
    const list = await api("/api/demo/scenarios");
    const sel = $("#scenario");
    list.forEach((s, i) => sel.append(h("option", { value: s.id }, `${i + 1}. ${s.title}`)));
  } catch (e) { if (e.status === 401) $("#scenario").append(h("option", { value: "" }, "(staff PIN needed)")); }
}

// ------------------------------------------------------------------ split frame
const FRAME_PAGES = STATIONS.filter((s) => s.path).map((s) => [s.path, s.title]);
function setupSplit() {
  const [l, r] = [$("#split-left"), $("#split-right")];
  for (const sel of [l, r]) FRAME_PAGES.forEach(([p, t]) => sel.append(h("option", { value: p }, t)));
  l.value = "/kiosk.html"; r.value = "/counter.html";
  const load = () => { $("#frame-left").src = `.${l.value}`; $("#frame-right").src = `.${r.value}`; };
  l.onchange = load; r.onchange = load;
  $("#btn-split").onclick = () => { $("#split").hidden = false; if (!$("#frame-left").src) load(); };
  $("#split-close").onclick = () => { $("#split").hidden = true; };
}

// ------------------------------------------------------------------ boot
async function seedTicker() {
  try { (await api("/api/events/recent?limit=60")).forEach((e) => tick(e)); } catch { /* offline */ }
}

renderStations();
setupSplit();
reloadConfig().then(() => { loadScenarios(); refreshSnapshots(); });
seedTicker();
connectWS("monitor", {
  onOpen: () => { reloadConfig(); refreshSnapshots(); },
  onEvent: (e) => {
    if (e.type === "hello" || e.type === "client_presence") { presence = e.payload.presence || presence; renderStations(); return; }
    if (e.type === "outage_toggle") { if (cfg) { cfg.outage = !!e.payload.outage; renderFeatures(); } }
    if (e.type === "mode_toggle") reloadConfig();
    if (e.type === "queue_update" || e.type === "llm_update" || e.type === "emergency_alert") refreshSnapshots();
    drivePipeline(e);
    tick(e);
  },
});
