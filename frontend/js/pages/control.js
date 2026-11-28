// "/" Server Control Centre: pipeline SVG, stations + presence, QR join, split frames, ticker, demo toolbar, features.
import { api, API_BASE, loadConfig } from "../api.js";
import { connectWS, mountStatusBar, setOutage } from "../ws_client.js";
import { $, $$, h, clear, toast, errText, fmtTime, debounce, modal, featureRows, ensureStaff } from "../ui.js";
import { svgIcon } from "../icons.js";

mountStatusBar("Control Centre", { home: false });

const STATIONS = [
  { role: "kiosk", path: "/kiosk", title: "/kiosk", unit: "Tablet", desc: "Assisted voice help-desk (PWA)" },
  { role: "call", path: "/call", title: "/call", unit: "Caller", desc: "Browser phone IVR (8 kHz + DTMF)" },
  { role: "web", path: "/web", title: "/web", unit: "Browser", desc: "Relative booking (<100 KB)" },
  { role: "counter", path: "/counter", title: "/counter", unit: "Clerk PC", desc: "Registration gatekeeper" },
  { role: "doctor", path: "/doctor", title: "/doctor", unit: "Attendant", desc: "3-line brief + Call Next" },
  { role: "display", path: "/display", title: "/display", unit: "TV", desc: "Lobby board + Hindi TTS" },
  { role: "track", path: null, title: "/track", unit: "Tracker", desc: "Patient QR queue trackers" },
  { role: "admin", path: "/admin", title: "/admin", unit: "Dashboard", desc: "Superintendent pulse" },
];
const snapshots = {};
let presence = {};
let cfg = null;
let tickFilter = "ALL";
let scenariosLoaded = false;

// ------------------------------------------------------------------ stations
function renderStations() {
  const box = clear($("#stations"));
  for (const s of STATIONS) {
    const n = presence[s.role] || 0;
    const snapItems = snapshots[s.role] || [];
    const card = h("article", { class: `panel station ${n ? "online" : "offline"}`, "data-testid": `station-${s.role}` },
      h("h3", {}, h("span", { class: `dot ${n ? "on" : ""}` }), s.title),
      h("div", { class: "small muted" }, s.desc),
      h("div", { class: "small num", style: { fontWeight: 600 }, "data-testid": `presence-${s.role}` }, `${n} ${s.unit}${n === 1 ? "" : "s"} online`),
      h("div", { class: "snap" }, ...snapItems),
      h("div", { class: "actions" },
        s.path && h("a", { class: "btn small primary", href: s.path, target: "_blank", rel: "noopener" }, "Open"),
        s.path && h("button", { class: "btn small", onclick: () => showQr(s), "data-testid": `qr-${s.role}` }, svgIcon("qr", { size: 15 }), "QR Join")));
    box.append(card);
  }
}

function showQr(s) {
  const img = h("img", { class: "qr-big", alt: `QR code to join ${s.title}`, src: `${API_BASE}/api/qr?path=${encodeURIComponent(s.path)}` });
  modal(`Scan to join ${s.title}`, h("div", { class: "stack center" }, img,
    h("p", { class: "small muted" }, "The QR points at FRONTEND_BASE_URL on the server. For phones on the same Wi-Fi, set FRONTEND_BASE_URL / ALLOWED_ORIGINS to this machine's LAN address in .env.")));
}

const DOC_DOT = { IN_OPD: "on", ON_BREAK: "warn", CLOSED: "off" };
const DOC_CLS = { IN_OPD: "ok", ON_BREAK: "warn", CLOSED: "" };
const refreshSnapshots = debounce(async () => {
  try {
    const d = await api("/api/display/state");
    const serving = d.boards.filter((b) => b.now_serving);
    snapshots.display = serving.length
      ? serving.map((b) => h("span", { class: "snap-pill ok" }, `Token ${b.now_serving} · Rm ${b.room_number}`))
      : [h("span", { class: "snap-pill" }, "Waiting for first call")];
    snapshots.doctor = d.boards.map((b) => h("span", {
      class: `snap-pill ${DOC_CLS[b.doctor_status] || ""}`,
      title: `${b.name_en}: ${b.doctor_status.replace("_", " ")}`,
    }, h("span", { class: `dot ${DOC_DOT[b.doctor_status] || ""}`, style: { width: "7px", height: "7px" } }), b.opd_code));
  } catch { /* offline */ }
  try {
    const q = await api("/api/counter/queue");
    snapshots.counter = [
      h("span", { class: "snap-pill" }, `${q.drafts.length} Drafts`),
      h("span", { class: "snap-pill" }, `${q.prebooked.length} Pre-booked`),
      q.escalated.length ? h("span", { class: "snap-pill warn" }, `${q.escalated.length} Escalated`) : null,
      q.emergencies.length ? h("span", { class: "snap-pill bad" }, `${q.emergencies.length} Casualty`) : null,
    ].filter(Boolean);
  } catch (e) { snapshots.counter = e.status === 401 ? [h("span", { class: "snap-pill warn" }, "Staff PIN needed")] : []; }
  renderStations();
}, 400);

// ------------------------------------------------------------------ pipeline
const NODE_OF_CHANNEL = { KIOSK: "kiosk", PHONE: "call", WEB: "web" };
const timers = {};
function light(node, cls, label) {
  const g = document.getElementById(`n-${node}`); if (!g) return;
  g.classList.remove("pass", "async", "block", "pulse");
  g.getBoundingClientRect(); // force reflow so pulse restarts cleanly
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
    const discarded = /discard/i.test(e.message || "");
    light("router", e.severity === "WARN" || discarded ? "async" : "pass",
      e.severity === "WARN" ? "Escalated" : discarded ? "Discarded" : "Token issued");
  }
  if (e.type === "llm_update") {
    const ok = e.payload && e.payload.llm_status === "READY";
    light("llm", ok ? "pass" : "async", ok ? `ready ${ms(e.latency_ms)}` : "template fallback");
  }
  if (e.type === "display_announce") light("tts", "pass", `Token ${e.payload.token_number}`);
}

// ------------------------------------------------------------------ ticker
const TICK_TYPES = new Set(["pipeline_step", "event_log", "emergency_alert", "display_announce", "llm_update", "outage_toggle", "mode_toggle"]);
function catOf(e) {
  if (e.severity === "EMERGENCY" || e.stage === "ALERT" || e.type === "outage_toggle") return "ALERT";
  if (e.stage === "STT" || e.stage === "LLM" || e.type === "llm_update" || e.type === "display_announce") return "AI";
  return "QUEUE";
}
function applyTickFilter() {
  $$("#ticker li").forEach((li) => { li.hidden = tickFilter !== "ALL" && li.dataset.cat !== tickFilter; });
}
function tick(e, prepend = true) {
  if (!TICK_TYPES.has(e.type) || !e.message) return;
  const list = $("#ticker");
  const cat = catOf(e);
  const ch = (e.channel || "SYSTEM").toUpperCase();
  const cleanMsg = String(e.message).replace(/^\[\/[a-z]+\]\s*/i, "");
  const latPill = e.latency_ms !== null && e.latency_ms !== undefined && !/ms\)|\(\d/.test(cleanMsg)
    ? h("span", { class: "badge grey num", style: { marginLeft: "6px" } }, ms(e.latency_ms))
    : null;
  const li = h("li", { class: e.severity || "INFO", dataset: { cat }, hidden: tickFilter !== "ALL" && cat !== tickFilter },
    h("time", {}, fmtTime(e.ts) || new Date().toTimeString().slice(0, 8)),
    h("span", { class: `badge ${e.severity === "EMERGENCY" ? "bad" : e.severity === "WARN" ? "warn" : "info"} t-ch` }, ch),
    h("span", { class: "t-body" }, cleanMsg, latPill));
  prepend ? list.prepend(li) : list.append(li);
  while (list.children.length > 200) list.lastChild.remove();
}
$$("#tick-filters button").forEach((b) => {
  b.onclick = () => {
    tickFilter = b.dataset.tf;
    $$("#tick-filters button").forEach((x) => x.classList.toggle("active", x === b));
    applyTickFilter();
  };
});

// ------------------------------------------------------------------ features / mode
function renderFeatures() {
  const f = cfg.features || {};
  clear($("#features")).append(...featureRows(f),
    h("div", { class: "row", style: { marginTop: "10px", gap: "6px" } },
      h("span", { class: "badge grey" }, `Environment: ${(cfg.app_env || "dev").replace(/^\w/, (c) => c.toUpperCase())}`),
      h("span", { class: "badge grey" }, cfg.demo_mode ? "Mode: Demo Simulation" : "Mode: Live"),
      h("span", { class: "badge grey num" }, `v${cfg.version}`)));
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
  try {
    await ensureStaff(cfg);
    if (!scenariosLoaded) { await loadScenarios(); refreshSnapshots(); }
    await fn();
  } catch (e) { if (e.message !== "staff_locked") toast(errText(e), "bad"); }
}
$("#btn-reset").onclick = () => staffCall(async () => {
  if (!confirm("Reset the demo database and seed fresh sample queues?")) return;
  const r = await api("/api/demo/reset", { method: "POST" });
  const count = Array.isArray(r.seeded_tokens) ? r.seeded_tokens.length : (r.seeded_tokens ?? 0);
  clear($("#ticker")); toast(`Demo DB reset · ${count} sample tokens`, "ok"); refreshSnapshots();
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
  const sel = $("#scenario");
  try {
    const list = await api("/api/demo/scenarios");
    clear(sel).append(h("option", { value: "" }, "Inject scenario…"));
    list.forEach((s, i) => sel.append(h("option", { value: s.id }, `${i + 1}. ${s.title}`)));
    scenariosLoaded = true;
  } catch (e) {
    if (e.status === 401) {
      clear(sel).append(h("option", { value: "" }, "(staff PIN needed — click Inject to unlock)"));
    }
  }
}

// ------------------------------------------------------------------ split frame
const FRAME_PAGES = STATIONS.filter((s) => s.path).map((s) => [s.path, s.title]);
function setupSplit() {
  const [l, r] = [$("#split-left"), $("#split-right")];
  for (const sel of [l, r]) FRAME_PAGES.forEach(([p, t]) => sel.append(h("option", { value: p }, t)));
  l.value = "/kiosk"; r.value = "/counter";
  const load = () => { $("#frame-left").src = l.value; $("#frame-right").src = r.value; };
  l.onchange = load; r.onchange = load;
  $$("[data-preset]").forEach((b) => {
    b.onclick = () => {
      const [lp, rp] = b.dataset.preset.split("|");
      l.value = lp; r.value = rp; load();
    };
  });
  $("#btn-split").prepend(svgIcon("split", { size: 15 }), " ");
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
