// /doctor — OPD selector, doctor status, 3-line brief (no audio), Call Next / Absent / Recall / Complete / Refer.
// Also includes inline Prescription panel: doctor writes medicines while patient is in the room.
import { api, loadConfig } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, $$, h, clear, toast, errText, debounce, modal, ensureStaff, OPD_COLORS, fmtPriority, kvChip } from "../ui.js";
import { svgIcon } from "../icons.js";

mountStatusBar("Doctor / Attendant");
let cfg = null, st = null;
const OPD_KEY = "opd.doctor.opd";
const opd = () => $("#opd").value;
const BUCKET = { PRIORITY: "Priority", WALKIN: "Walk-in", PREBOOKED: "Pre-booked", REFERRAL: "Referral" };

// ——————————————————————— Prescription panel helpers ———————————————————————

let rxState = null; // { token_id, order_id, doctor_name, status, items }

const field = (label, value = "", attrs = {}) =>
  h("label", { class: "ph-field" }, label, h("input", { value, ...attrs }));
const val = (root, name) => root.querySelector(`[name="${name}"]`)?.value?.trim() || "";

function rxMedicineRow(item) {
  const row = h("div", { class: "ph-item" },
    field("Medicine name", item?.medicine_name || "", { name: "medicine_name", required: true, disabled: !!item }),
    field("Dosage", item?.dosage || "", { name: "dosage", disabled: !!item }),
    field("Frequency", item?.frequency || "", { name: "frequency", disabled: !!item }),
    field("Duration", item?.duration || "", { name: "duration", disabled: !!item }),
    field("Qty", item?.prescribed_quantity || "", { name: "quantity", type: "number", min: 1, required: true, disabled: !!item }),
    field("Doctor notes", item?.doctor_notes || "", { name: "doctor_notes", disabled: !!item }));
  if (item) row.dataset.saved = "1";
  return row;
}

async function loadRx(tokenId) {
  try {
    rxState = await api(`/api/doctor/token/${tokenId}/prescription`);
  } catch (e) {
    rxState = null;
  }
  renderRxPanel(tokenId);
}

function renderRxPanel(tokenId) {
  const panel = $("#rx-panel");
  const content = clear($("#rx-content"));
  const badge = $("#rx-status-badge");

  if (!tokenId) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;

  const rx = rxState;
  const hasItems = rx && rx.items && rx.items.length > 0;
  const statusLocked = rx && rx.status && rx.status !== "PENDING" && rx.status !== "NONE";

  // Update badge
  if (badge) {
    badge.textContent = rx ? (rx.status === "NONE" || !hasItems ? "Not written" : rx.status.replaceAll("_", " ")) : "Not written";
    badge.className = `badge ${hasItems ? (statusLocked ? "ok" : "warn") : "grey"}`;
  }

  if (statusLocked) {
    // Order is already dispensed/out for delivery — show read-only view
    content.append(
      h("p", { class: "alert ok" }, `Prescription ${rx.status.replaceAll("_", " ")} · Doctor: ${rx.doctor_name}`),
      h("div", { class: "stack" },
        ...rx.items.map(it =>
          h("div", { class: "ph-item" },
            h("strong", {}, it.medicine_name),
            h("span", { class: "small muted" }, `${it.dosage} · ${it.frequency} · ${it.duration} · Qty ${it.prescribed_quantity}`),
            it.doctor_notes ? h("span", { class: "small" }, it.doctor_notes) : null)))
    );
    return;
  }

  // Editable prescription form
  const rxRows = h("div", { class: "stack" });
  if (hasItems) {
    rx.items.forEach(it => rxRows.append(rxMedicineRow(it)));
  } else {
    rxRows.append(rxMedicineRow(null)); // start with one blank row
  }

  const addBtn = h("button", { type: "button", class: "btn small ghost", style: { marginTop: "6px" } }, "+ Add medicine");
  addBtn.onclick = () => rxRows.append(rxMedicineRow(null));

  const doctorNameInput = h("input", {
    name: "doctor_name", value: rx?.doctor_name || "", placeholder: "Dr. Name",
    style: { marginBottom: "10px" }
  });

  const saveBtn = h("button", { type: "button", class: "btn primary", style: { marginTop: "12px" } },
    "Save prescription to pharmacy");

  saveBtn.onclick = async () => {
    const doctor_name = doctorNameInput.value.trim();
    if (!doctor_name) { toast("Enter doctor name", "bad"); return; }
    const items = [...rxRows.querySelectorAll(".ph-item")].map(r => ({
      medicine_name: val(r, "medicine_name"),
      dosage: val(r, "dosage"),
      frequency: val(r, "frequency"),
      duration: val(r, "duration"),
      quantity: Number(val(r, "quantity") || 1),
      doctor_notes: val(r, "doctor_notes"),
    })).filter(it => it.medicine_name);

    if (!items.length) { toast("Add at least one medicine", "bad"); return; }

    try {
      rxState = await api(`/api/doctor/token/${tokenId}/prescription`, {
        method: "PUT", json: { doctor_name, items }
      });
      toast("Prescription saved to pharmacy ✓", "ok");
      renderRxPanel(tokenId);
    } catch (e) { toast(errText(e), "bad"); }
  };

  content.append(
    h("label", { class: "ph-field", style: { marginBottom: "10px" } }, "Doctor name", doctorNameInput),
    rxRows,
    addBtn,
    saveBtn,
    hasItems ? h("p", { class: "small muted", style: { marginTop: "8px" } },
      `Last saved: ${rx.items.length} medicine(s) · Go to `,
      h("a", { href: "/pharmacy", target: "_blank" }, "pharmacy counter"),
      " to dispense.") : null
  );
}

// ——————————————————————— Main render ———————————————————————

const refresh = debounce(async () => {
  try { st = await api(`/api/doctor/${opd()}/state`); render(); }
  catch (e) { if (e.status !== 401) toast(errText(e), "bad"); }
}, 200);

async function refreshOpds() {
  try { if (cfg) cfg.opds = await api("/api/opds"); } catch { /* ignore */ }
}

function render() {
  if (!st) return;
  const col = (OPD_COLORS[st.opd.code] && OPD_COLORS[st.opd.code].color) || "#4ca3a8";
  const bg = (OPD_COLORS[st.opd.code] && OPD_COLORS[st.opd.code].bg) || "rgba(76, 163, 168, .14)";
  $("#doc-head").style.borderLeftColor = col;
  $$("#status button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.status === st.opd.doctor_status)));
  clear($("#done-count")).append(
    h("span", { class: "badge info" }, `Room ${st.opd.room_number}`),
    h("span", { class: "badge grey num" }, `${st.waiting.length} waiting`),
    h("span", { class: "badge ok num" }, `${st.completed_count} completed`),
  );
  $("#done-count").className = "doc-stats";
  $("#waiting-count").textContent = st.waiting.length;
  $("#absent-count").textContent = st.absent.length;

  const a = st.active, box = clear($("#active"));
  if (!a) {
    box.append(h("div", { class: "doc-empty" },
      h("p", { style: { fontSize: "1.15rem", fontWeight: 700, color: "var(--ink)" } },
        st.waiting.length ? "No active patient — press Call Next." : "No patients waiting in this OPD."),
      h("p", { class: "small muted" }, st.opd.doctor_status !== "IN_OPD"
        ? `Doctor status is ${st.opd.doctor_status.replace("_", " ")} — switch to In OPD to call the next patient.`
        : "Tokens follow 1:1 Priority and 2:1 Walk-in : Pre-booked fairness.")));
    // Hide prescription panel when no active patient
    $("#rx-panel").hidden = true;
    rxState = null;
  } else {
    const facts = Array.isArray(a.brief.facts) && a.brief.facts.length
      ? a.brief.facts
      : (a.brief.line2_facts ? a.brief.line2_facts.split(" · ").map((s) => {
        const idx = s.indexOf(":");
        return idx > 0 ? { label: s.slice(0, idx).trim(), value: s.slice(idx + 1).trim() } : { label: "Fact", value: s.trim() };
      }) : []);
    const quoteText = a.brief.raw_quote ? `"${a.brief.raw_quote}"` : "(No voice or text complaint captured)";
    const summaryText = a.brief.summary || a.brief.line3_brief || "Brief drafting…";
    const flags = Array.isArray(a.brief.flags) ? a.brief.flags : [];
    const llmBadge = a.brief.llm_status === "READY"
      ? h("span", { class: "badge ok" }, "AI Brief")
      : a.brief.llm_status === "PENDING"
        ? h("span", { class: "badge grey" }, "Drafting…")
        : h("span", { class: "badge warn" }, "Rule Summary");

    box.append(...[
      h("div", { class: "active-head" },
        h("div", { class: "tok", style: { background: bg, color: col }, "data-testid": "active-token" }, a.token_number),
        h("div", { class: "grow" },
          h("div", { style: { fontSize: "1.35rem", fontWeight: 800, marginBottom: "6px" } },
            `${a.patient_name || "(Name not given)"}${a.patient_age !== null ? `, ${a.patient_age} yrs` : ""}`),
          h("div", { class: "chips" },
            h("span", { class: `chip ${a.bucket === "PRIORITY" ? "prio" : a.bucket === "PREBOOKED" ? "book" : a.bucket === "REFERRAL" ? "ref" : ""}` }, BUCKET[a.bucket] || a.bucket),
            a.priority_reason && a.priority_reason !== "NONE" && h("span", { class: "chip prio" }, fmtPriority(a.priority_reason)),
            h("span", { class: "chip" }, a.recalls_label),
            h("span", { class: "chip" }, a.ref_code)))),
      h("p", { class: "disclaimer" }, a.brief.disclaimer),
      h("div", { class: "brief-lines", "data-testid": "brief" },
        h("div", { class: "brief-block quote" },
          h("div", { class: "sec-label" }, h("span", {}, h("span", { class: "bnum" }, "1"), "Patient said:")),
          h("p", { class: "quote-text" }, quoteText)),
        h("div", { class: "brief-block" },
          h("div", { class: "sec-label" }, h("span", {}, h("span", { class: "bnum" }, "2"), "Duration & Key Facts")),
          facts.length
            ? h("div", { class: "kv-grid" }, facts.map((f) => kvChip(f.label, f.value, f.label === "Priority" ? "warn" : f.label === "Referral Note" ? "info" : "")))
            : h("p", { class: "small muted" }, "No additional intake facts recorded.")),
        h("div", { class: "brief-block" },
          h("div", { class: "sec-label" }, h("span", {}, h("span", { class: "bnum" }, "3"), "Structured Brief"), llmBadge),
          h("p", { class: "summary-text" }, summaryText),
          flags.length ? h("div", { class: "chips", style: { marginTop: "8px" } }, flags.map((fl) => h("span", { class: "badge warn" }, fl))) : null)),
      a.next_stops.length ? h("div", { class: "chips", style: { marginTop: "10px" } }, a.next_stops.map((s) => h("span", { class: "badge ok" }, s))) : null,
    ].filter(Boolean));

    // Load prescription for the active token (async, non-blocking)
    loadRx(a.token_id);
  }
  $("#btn-absent").disabled = $("#btn-complete").disabled = $("#btn-refer").disabled = !a;
  $("#btn-next").disabled = st.opd.doctor_status !== "IN_OPD";

  const w = clear($("#waiting"));
  if (!st.waiting.length) w.append(h("span", { class: "muted small" }, "Queue empty"));
  const mark = { PRIORITY: " ★", PREBOOKED: " ⓑ", REFERRAL: " ↪" };
  const cls = { PRIORITY: "prio", PREBOOKED: "book", REFERRAL: "ref" };
  st.waiting.forEach((t) => w.append(h("span", { class: `chip ${cls[t.bucket] || ""}`, title: BUCKET[t.bucket] }, `${t.token_number}${mark[t.bucket] || ""}`)));

  const ab = clear($("#absent"));
  if (!st.absent.length) ab.append(h("span", { class: "muted small" }, "No absent tokens"));
  st.absent.forEach((t) => ab.append(h("div", { class: "absent-row" },
    h("strong", { class: "grow num" }, `Token ${t.token_number}`),
    h("span", { class: "small muted" }, t.recalls_label),
    h("button", {
      class: "btn small", disabled: !t.can_recall, "data-testid": `recall-${t.token_number}`,
      title: t.can_recall ? "Reinsert 3 positions behind the front" : "Max 2 recalls — patient must revisit the counter",
      onclick: () => act(t.token_id, "recall"),
    }, t.can_recall ? `Recall ${t.recall_count}/2` : "Revisit counter"))));
}

async function act(tokenId, action, body) {
  try { await api(`/api/doctor/token/${tokenId}/${action}`, { method: "POST", json: body || {} }); refresh(); }
  catch (e) { toast(errText(e), "bad"); }
}

async function callNext() {
  try {
    const r = await api(`/api/doctor/${opd()}/call-next`, { method: "POST" });
    toast(r.called ? `Calling Token ${r.called.token_number} → Room ${r.called.room_number}` : r.message, r.called ? "ok" : "");
    refresh();
  } catch (e) { toast(errText(e), "bad"); }
}

$("#btn-next").prepend(svgIcon("volume", { size: 22 }), " ");
$("#btn-complete").prepend(svgIcon("check", { size: 18 }), " ");
$("#btn-refer").prepend(svgIcon("arrow-right", { size: 18 }), " ");
$("#btn-next").onclick = callNext;
$("#btn-absent").onclick = () => st && st.active && act(st.active.token_id, "absent");
$("#btn-complete").onclick = () => st && st.active && act(st.active.token_id, "complete");
$$("#status button").forEach((b) => {
  b.onclick = async () => {
    try { await api(`/api/doctor/${opd()}/status`, { method: "POST", json: { status: b.dataset.status } }); refresh(); refreshOpds(); }
    catch (e) { toast(errText(e), "bad"); }
  };
});

document.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) || document.querySelector(".modal-back")) return;
  if (!$("#btn-next").disabled) callNext();
});

$("#btn-refer").onclick = async () => {
  const a = st && st.active; if (!a) return;
  await refreshOpds(); // ensure open/closed labels are fresh before opening modal
  const target = h("select", { name: "target", "data-testid": "refer-target" }, h("option", { value: "" }, "— no cross-OPD referral —"),
    cfg.opds.filter((o) => o.code !== opd()).map((o) =>
      h("option", { value: o.code }, `${o.code} — ${o.name_en}${o.is_open && o.doctor_status !== "CLOSED" ? "" : " (closed → next-day priority)"}`)));
  const note = h("input", { type: "text", maxlength: 200, placeholder: "1-line referral note (e.g. Knee X-ray review)" });
  const stops = Object.entries(st.next_stop_options).map(([code, label]) =>
    h("label", { class: "check" }, h("input", { type: "checkbox", value: code, "data-testid": `stop-${code}` }), label));
  const form = h("form", { class: "stack" },
    h("div", {}, h("label", {}, "Cross-OPD referral (linked token, zero re-registration)"), target),
    h("div", {}, h("label", {}, "1-line referral note"), note),
    h("div", { class: "stack" }, h("label", {}, "Lab / Pharmacy next stop (slip & tracker instruction only)"), ...stops),
    h("p", { class: "small muted" }, "Loop guard: max depth 2, never back to an OPD already in this patient's chain."),
    h("button", { class: "btn primary big", "data-testid": "refer-submit" }, "Save referral / next stop"));
  const m = modal(`Refer Token ${a.token_number}`, form);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const body = {
      target_opd: target.value || null, note: note.value.trim() || null,
      next_stops: stops.map((l) => l.querySelector("input")).filter((i) => i.checked).map((i) => i.value),
    };
    if (!body.target_opd && !body.next_stops.length) { toast("Choose an OPD or a next stop"); return; }
    try {
      const r = await api(`/api/doctor/token/${a.token_id}/refer`, { method: "POST", json: body });
      m.close();
      if (r.referral) {
        toast(r.referral.next_day ? `${r.referral.token.opd_code} closed — next-day priority booked`
          : `Linked token ${r.referral.token.token_number} in ${r.referral.token.opd_code}`, "ok");
      } else toast("Next stop added", "ok");
      refresh();
    } catch (e) { toast(errText(e), "bad"); }
  };
};

(async () => {
  try { cfg = await loadConfig(); await ensureStaff(cfg); }
  catch (e) { if (e.message !== "staff_locked") toast(`Server unreachable — ${errText(e)}`, "bad"); return; }
  const sel = $("#opd");
  cfg.opds.forEach((o) => sel.append(h("option", { value: o.code }, `${o.code} — ${o.name_en} · ${o.name_hi} (Rm ${o.room_number})`)));
  let saved = null;
  try { saved = localStorage.getItem(OPD_KEY); } catch { /* storage blocked */ }
  const q = new URLSearchParams(location.search).get("opd");
  sel.value = [q, saved].find((v) => v && cfg.opds.some((o) => o.code === v)) || "MED";
  sel.onchange = () => { try { localStorage.setItem(OPD_KEY, sel.value); } catch { /* ignore */ } refresh(); };
  refresh();
  connectWS("doctor", {
    onOpen: () => { refresh(); refreshOpds(); },
    onEvent: (e) => {
      const code = e.payload && e.payload.opd_code;
      if (e.type === "queue_update" && e.payload && e.payload.kind === "doctor_status") refreshOpds();
      if ((e.type === "queue_update" && (!code || code === opd())) || e.type === "llm_update") refresh();
    },
  });
})();
