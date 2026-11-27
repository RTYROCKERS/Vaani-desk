// /counter — registration gatekeeper: casualty strip, 3 tabs, 1-tap confirm, flagged-only audio, slip, backfill.
import { api, loadConfig, fetchBlobUrl } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, $$, h, clear, toast, errText, debounce, modal, ensureStaff, fmtTime } from "../ui.js";
import { alarm, audioCtx } from "../audio.js";

mountStatusBar("Counter");
let cfg = null, queue = null, tab = "drafts", soundOn = false, linked = null;
const edits = new Map(); // intake id -> {opd, prio, reason, name, age}
const PRIO = [["SENIOR_60_PLUS", "Senior 60+"], ["PREGNANT", "Pregnant"], ["DISABLED", "Disabled"]];
const SRC = { KIOSK: "Kiosk", PHONE: "Phone", WEB: "Web", MANUAL: "Paper" };

// ------------------------------------------------------------------ data
const refresh = debounce(async () => {
  try { queue = await api("/api/counter/queue"); render(); }
  catch (e) { if (e.status !== 401) toast(`Queue refresh failed: ${errText(e)}`, "bad"); }
}, 250);

function render() {
  if (!queue) return;
  for (const k of ["drafts", "prebooked", "escalated"]) $(`#c-${k}`).textContent = queue[k].length;
  renderEmergencies();
  if (document.activeElement && $("#list").contains(document.activeElement) && document.activeElement.tagName !== "BUTTON") {
    setTimeout(render, 1500); return; // don't yank inputs while the clerk is typing
  }
  const list = clear($("#list"));
  const items = queue[tab];
  if (!items.length) list.append(h("p", { class: "muted" }, "Nothing waiting here."));
  items.forEach((it) => list.append(card(it)));
}

// ------------------------------------------------------------------ emergency strip
let alarmTimer = null;
function renderEmergencies() {
  const strip = $("#emergencies");
  const em = queue.emergencies;
  strip.hidden = !em.length;
  clear(strip);
  em.forEach((it) => strip.append(h("div", { class: "emg flash-once", "data-testid": `emg-${it.ref_code}` },
    h("strong", {}, `🚨 CASUALTY ALERT ${it.ref_code}`),
    h("span", {}, `${SRC[it.source] || it.source} · ${it.red_flag_triggers.join(", ") || "red flag"} · ${fmtTime(it.created_at)}`),
    it.phone && h("span", {}, `Caller: ${it.phone}`),
    it.audio_available && h("button", { class: "btn small", onclick: (e) => playAudio(it.id, e.target.parentNode) }, "▶ Audio"),
    h("span", { class: "grow" }),
    h("button", { class: "btn", "data-testid": `ack-${it.ref_code}`, onclick: () => ack(it) }, "Acknowledge / Escorted to Casualty"))));
  clearInterval(alarmTimer);
  if (em.length) { strip.classList.add("flash"); alarmTimer = setInterval(() => soundOn && alarm(2), 8000); }
  else strip.classList.remove("flash");
}
async function ack(it) {
  try { await api(`/api/counter/emergency/${it.id}/ack`, { method: "POST", json: { note: "Escorted to casualty" } }); refresh(); }
  catch (e) { toast(errText(e), "bad"); }
}

// ------------------------------------------------------------------ cards
function card(it) {
  const ed = edits.get(it.id) || { opd: it.suggested_opd || "MED", prio: !!it.priority_suggestion,
    reason: it.priority_suggestion || "SENIOR_60_PLUS", name: it.patient_name || "", age: it.patient_age ?? "" };
  edits.set(it.id, ed);
  const flagged = it.audio_highlight || it.needs_review || it.is_red_flag;
  const opdSel = h("select", { "data-testid": `opd-${it.ref_code}`, "aria-label": "OPD",
    onchange: (e) => { ed.opd = e.target.value; } },
    (cfg.opds || []).map((o) => h("option", { value: o.code, selected: o.code === ed.opd }, `${o.code} — ${o.name_en} (Room ${o.room_number})${o.code === it.suggested_opd ? " ★" : ""}`)));
  const prioBox = h("input", { type: "checkbox", checked: ed.prio, "data-testid": `prio-${it.ref_code}`, onchange: (e) => { ed.prio = e.target.checked; } });
  const reasonSel = h("select", { "aria-label": "Priority reason", onchange: (e) => { ed.reason = e.target.value; } },
    PRIO.map(([v, l]) => h("option", { value: v, selected: v === ed.reason }, l)));
  const name = h("input", { type: "text", value: ed.name, maxlength: 80, "aria-label": "Name", oninput: (e) => { ed.name = e.target.value; } });
  const age = h("input", { type: "number", value: ed.age, min: 0, max: 120, "aria-label": "Age", oninput: (e) => { ed.age = e.target.value; } });
  const isPre = it.status === "PRE_BOOKED";
  return h("article", { class: `icard ${flagged ? "flag" : ""}`, "data-testid": `card-${it.ref_code}` },
    h("header", {},
      h("span", { class: "ref" }, it.ref_code),
      h("span", { class: "badge info" }, SRC[it.source] || it.source),
      it.duplicate_warning && h("span", { class: "badge bad", "data-testid": "dup-badge" }, "Possible duplicate today"),
      it.needs_review && h("span", { class: "badge warn" }, `Needs review${it.stt_confidence !== null ? ` · STT ${Math.round(it.stt_confidence * 100)}%` : ""}`),
      it.is_red_flag && h("span", { class: "badge bad" }, `Red flag (${it.red_flag_source})`),
      it.status === "ESCALATED" && h("span", { class: "badge warn" }, `Callback · retries ${it.retry_count}`),
      it.status === "ESCALATED" && it.phone && h("a", { class: "badge info", href: `tel:${it.phone}` }, `📞 ${it.phone}`),
      isPre && it.checkin_cutoff_at && h("span", { class: "badge grey" }, `Lapses ${fmtTime(it.checkin_cutoff_at).slice(0, 5)}`),
      h("span", { class: "grow" }),
      h("span", { class: "small muted" }, fmtTime(it.created_at))),
    h("div", { class: "said" }, it.brief.line1_patient_said),
    it.answers_text && h("div", { class: "small" }, `Answers: ${it.answers_text}`),
    h("div", { class: "brief" }, h("span", { class: `badge ${it.llm_status === "READY" ? "ok" : it.llm_status === "PENDING" ? "grey" : "warn"}` },
      it.llm_status === "READY" ? "Brief" : it.llm_status === "PENDING" ? "Drafting…" : "Template"), " ", it.brief.line3_brief),
    audioBox(it),
    h("div", { class: "controls" },
      h("div", {}, h("label", {}, "Name"), name),
      h("div", {}, h("label", {}, "Age"), age),
      h("div", {}, h("label", {}, "OPD"), opdSel),
      h("div", {}, h("label", { class: "check" }, prioBox, "Priority lane"), reasonSel)),
    h("div", { class: "actions" },
      h("button", { class: "btn ok big", "data-testid": `confirm-${it.ref_code}`, onclick: (e) => confirmIntake(it, ed, e.target) },
        isPre ? "✔ Check-In & Issue Token" : "✔ Confirm & Issue Token"),
      h("button", { class: "btn", "data-testid": `discard-${it.ref_code}`, onclick: () => discard(it) }, "Discard")));
}

function audioBox(it) {
  if (!it.audio_available) return null;
  const box = h("div", { class: `audio-box ${it.audio_highlight ? "hl" : ""}` });
  const btn = h("button", { class: "btn small", onclick: () => playAudio(it.id, box) }, "▶ Play patient audio");
  if (it.audio_highlight) { box.append(h("strong", {}, "Listen: flagged clip "), btn); return box; }
  return h("details", {}, h("summary", { class: "small muted" }, "Audio clip (routine — collapsed)"), box.appendChild(btn) && box);
}

async function playAudio(id, container) {
  try {
    const url = await fetchBlobUrl(`/api/counter/audio/${id}`); // PIN header, then blob URL (an <audio src> cannot send headers)
    const a = h("audio", { controls: true, src: url });
    container.querySelectorAll("audio").forEach((x) => x.remove());
    container.append(a); a.play().catch(() => {});
  } catch (e) { toast(errText(e), "bad"); }
}

async function confirmIntake(it, ed, btn) {
  btn.disabled = true;
  const age = parseInt(ed.age, 10);
  const body = { final_opd: ed.opd, priority_reason: ed.prio ? ed.reason : "NONE",
    patient_name: ed.name.trim() || null, patient_age: Number.isFinite(age) ? age : null };
  if (linked) body.patient_id = linked.patient_id;
  try {
    const r = await api(`/api/counter/confirm/${it.id}`, { method: "POST", json: body });
    edits.delete(it.id); setLinked(null);
    slip(r, it.ref_code); refresh();
  } catch (e) { toast(errText(e), "bad"); btn.disabled = false; }
}

async function discard(it) {
  if (!confirm(`Discard ${it.ref_code}? (accidental / abandoned draft)`)) return;
  try { await api(`/api/counter/discard/${it.id}`, { method: "POST", json: { note: "Discarded at counter" } }); edits.delete(it.id); refresh(); }
  catch (e) { toast(errText(e), "bad"); }
}

function slip(r, ref) {
  modal("Token slip", h("div", { class: "slip print-area stack", "data-testid": "slip" },
    h("div", { class: "small muted" }, `SRN Aspatal OPD · ${ref}`),
    h("div", { class: "tok", "data-testid": "slip-token" }, r.token_number),
    h("div", { style: { fontSize: "1.3rem", fontWeight: 800 } }, `${r.opd_name_hi} · ${r.opd_name_en}`),
    h("div", { style: { fontSize: "1.2rem" } }, `कमरा / Room ${r.room_number} — ${r.wayfinding_hi}`),
    r.priority_reason && r.priority_reason !== "NONE" && h("div", { class: "badge warn" }, `Priority: ${r.priority_reason}`),
    h("img", { src: r.qr_svg, alt: "Tracker QR" }),
    h("div", { class: "small mono", style: { wordBreak: "break-all" } }, r.track_url),
    h("div", { class: "small muted" }, `Issued in ${r.issue_latency_ms} ms · brief ${String(r.llm_status).toLowerCase()} · no time estimates`),
    h("div", { class: "row no-print", style: { justifyContent: "center" } },
      h("button", { class: "btn primary", onclick: () => window.print() }, "🖨 Print slip"))));
}

// ------------------------------------------------------------------ family lookup
function setLinked(m) {
  linked = m;
  const box = $("#linked");
  box.hidden = !m; clear(box);
  if (m) box.append(`Linked: ${m.name}${m.age !== null ? ` (${m.age})` : ""} — attaches to the next confirm. `,
    h("button", { class: "btn small", onclick: () => setLinked(null) }, "Unlink"));
}
$("#f-lookup").onsubmit = async (ev) => {
  ev.preventDefault();
  const res = clear($("#lookup-res"));
  try {
    const r = await api(`/api/counter/lookup?phone=${encodeURIComponent($("#lookup-phone").value)}`);
    if (!r.family.length) { res.append(h("p", { class: "muted" }, "No family members registered on this phone.")); return; }
    r.family.forEach((m) => {
      const visits = h("ul", { class: "small", hidden: true }, m.visits.length ? m.visits.map((v) => h("li", {}, `${v.date} · ${v.opd} · ${v.summary || ""}`)) : h("li", {}, "No past visits"));
      res.append(h("div", { class: "member" },
        h("div", { class: "row" }, h("strong", { class: "grow" }, `${m.name}${m.age !== null ? `, ${m.age}` : ""}${m.gender ? ` (${m.gender})` : ""}`),
          h("button", { class: "btn small", onclick: () => { visits.hidden = !visits.hidden; } }, "Visits"),
          h("button", { class: "btn small primary", onclick: () => setLinked(m) }, "Link")), visits));
    });
  } catch (e) { res.append(h("p", { class: "alert bad" }, errText(e))); }
};

// ------------------------------------------------------------------ paper backfill drawer
$("#btn-backfill").onclick = () => {
  const f = h("form", { class: "stack", "data-testid": "backfill-form" },
    h("p", { class: "small muted" }, "Enter paper tokens issued during a power/server outage (source = MANUAL)."),
    h("div", { class: "row" },
      h("div", { class: "grow" }, h("label", {}, "OPD"), h("select", { name: "opd_code" }, (cfg.opds || []).map((o) => h("option", { value: o.code }, `${o.code} — ${o.name_en}`)))),
      h("div", { class: "grow" }, h("label", {}, "Paper token #"), h("input", { name: "paper_token_number", type: "number", min: 1 }))),
    h("div", {}, h("label", {}, "Patient name"), h("input", { name: "patient_name", type: "text", required: true, maxlength: 80 })),
    h("div", { class: "row" },
      h("div", { class: "grow" }, h("label", {}, "Age"), h("input", { name: "patient_age", type: "number", min: 0, max: 120 })),
      h("div", { class: "grow" }, h("label", {}, "Phone"), h("input", { name: "phone", type: "tel" }))),
    h("div", {}, h("label", {}, "Complaint (as written on paper)"), h("textarea", { name: "complaint", maxlength: 1000 })),
    h("div", {}, h("label", {}, "Priority"), h("select", { name: "priority_reason" }, h("option", { value: "" }, "Auto (age ≥ 60)"), h("option", { value: "NONE" }, "None"), PRIO.map(([v, l]) => h("option", { value: v }, l)))),
    h("button", { class: "btn primary big" }, "Save backfill"));
  const m = modal("Manual paper backfill", f);
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    const body = { opd_code: d.opd_code, patient_name: d.patient_name, complaint: d.complaint || "" };
    if (d.paper_token_number) body.paper_token_number = parseInt(d.paper_token_number, 10);
    if (d.patient_age) body.patient_age = parseInt(d.patient_age, 10);
    if (d.phone) body.phone = d.phone;
    if (d.priority_reason) body.priority_reason = d.priority_reason;
    try {
      const r = await api("/api/counter/backfill", { method: "POST", json: body });
      m.close();
      if (r.emergency) toast(`🚨 ${r.message}`, "bad");
      else toast(`Backfilled ${r.ref_code} → Token ${r.token_number} (${r.opd_code})`, "ok");
      refresh();
    } catch (e) { toast(errText(e), "bad"); }
  };
};

// ------------------------------------------------------------------ tabs, sound, boot
$$(".tab").forEach((t) => { t.onclick = () => { tab = t.dataset.tab; $$(".tab").forEach((x) => x.setAttribute("aria-selected", String(x === t))); render(); }; });
$("#btn-sound").onclick = () => { audioCtx(); soundOn = true; alarm(1); $("#btn-sound").textContent = "🔔 Alarm sound on"; };

(async () => {
  try { cfg = await loadConfig(); await ensureStaff(cfg); }
  catch (e) { if (e.message === "staff_locked") return; toast(`Server unreachable — ${errText(e)}`, "bad"); cfg = cfg || { opds: [] }; }
  refresh();
  connectWS("counter", {
    onOpen: refresh,
    onEvent: (e) => {
      if (e.type === "emergency_alert") { if (soundOn) alarm(4); refresh(); }
      if (e.type === "queue_update" || e.type === "llm_update") refresh();
    },
  });
})();
