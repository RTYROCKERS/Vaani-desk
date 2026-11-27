// /doctor — OPD selector, doctor status, 3-line brief (no audio), Call Next / Absent / Recall / Complete / Refer.
import { api, loadConfig } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, $$, h, clear, toast, errText, debounce, modal, ensureStaff, OPD_ICONS } from "../ui.js";

mountStatusBar("Doctor / Attendant");
let cfg = null, st = null;
const OPD_KEY = "opd.doctor.opd";
const opd = () => $("#opd").value;
const BUCKET = { PRIORITY: "Priority", WALKIN: "Walk-in", PREBOOKED: "Pre-booked", REFERRAL: "Referral" };

const refresh = debounce(async () => {
  try { st = await api(`/api/doctor/${opd()}/state`); render(); }
  catch (e) { if (e.status !== 401) toast(errText(e), "bad"); }
}, 200);

function render() {
  $$("#status button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.status === st.opd.doctor_status)));
  $("#done-count").textContent = `${st.completed_count} completed today · Room ${st.opd.room_number}`;
  const a = st.active, box = clear($("#active"));
  if (!a) box.append(h("p", { class: "muted", style: { fontSize: "1.2rem" } }, st.waiting.length ? "No active patient — press Call Next." : "No patients waiting."));
  else {
    box.append(
      h("div", { class: "row" }, h("div", { class: "tok", "data-testid": "active-token" }, a.token_number),
        h("div", { class: "grow" },
          h("div", { style: { fontSize: "1.2rem", fontWeight: 800 } }, `${a.patient_name || "(name not given)"}${a.patient_age !== null ? `, ${a.patient_age}` : ""}`),
          h("div", { class: "chips" }, h("span", { class: "chip" }, BUCKET[a.bucket] || a.bucket),
            a.priority_reason && a.priority_reason !== "NONE" && h("span", { class: "chip" }, a.priority_reason),
            h("span", { class: "chip" }, a.recalls_label), h("span", { class: "chip" }, a.ref_code)))),
      h("p", { class: "disclaimer" }, a.brief.disclaimer),
      h("div", { class: "brief-lines", "data-testid": "brief" },
        h("p", {}, h("strong", {}, "1 · "), a.brief.line1_patient_said),
        h("p", {}, h("strong", {}, "2 · Duration & key facts: "), a.brief.line2_facts || "—"),
        h("p", {}, h("strong", {}, "3 · Brief: "), a.brief.line3_brief, " ",
          h("span", { class: `badge ${a.brief.llm_status === "READY" ? "ok" : "warn"}` },
            a.brief.llm_status === "READY" ? "LLM" : a.brief.llm_status === "PENDING" ? "drafting" : "template"))),
      a.next_stops.length ? h("div", { class: "chips" }, a.next_stops.map((s) => h("span", { class: "chip" }, s))) : null);
  }
  $("#btn-absent").disabled = $("#btn-complete").disabled = $("#btn-refer").disabled = !a;
  const w = clear($("#waiting"));
  if (!st.waiting.length) w.append(h("span", { class: "muted" }, "—"));
  const mark = { PRIORITY: " ★", PREBOOKED: " ⓑ", REFERRAL: " ↪" };
  st.waiting.forEach((t) => w.append(h("span", { class: "chip", title: BUCKET[t.bucket] }, `${t.token_number}${mark[t.bucket] || ""}`)));
  const ab = clear($("#absent"));
  if (!st.absent.length) ab.append(h("span", { class: "muted" }, "—"));
  st.absent.forEach((t) => ab.append(h("div", { class: "row", style: { padding: "4px 0" } },
    h("strong", { class: "grow" }, `Token ${t.token_number}`), h("span", { class: "small muted" }, t.recalls_label),
    h("button", { class: "btn small", disabled: !t.can_recall, "data-testid": `recall-${t.token_number}`,
      title: t.can_recall ? "Reinsert 3 positions behind the front" : "Max 2 recalls — patient must revisit the counter",
      onclick: () => act(t.token_id, "recall") }, t.can_recall ? `Recall ${t.recall_count}/2` : "Revisit counter"))));
}

async function act(tokenId, action, body) {
  try { await api(`/api/doctor/token/${tokenId}/${action}`, { method: "POST", json: body || {} }); refresh(); }
  catch (e) { toast(errText(e), "bad"); }
}

$("#btn-next").onclick = async () => {
  try {
    const r = await api(`/api/doctor/${opd()}/call-next`, { method: "POST" });
    toast(r.called ? `Calling Token ${r.called.token_number} → Room ${r.called.room_number}` : r.message, r.called ? "ok" : "");
    refresh();
  } catch (e) { toast(errText(e), "bad"); }
};
$("#btn-absent").onclick = () => st.active && act(st.active.token_id, "absent");
$("#btn-complete").onclick = () => st.active && act(st.active.token_id, "complete");
$$("#status button").forEach((b) => {
  b.onclick = async () => {
    try { await api(`/api/doctor/${opd()}/status`, { method: "POST", json: { status: b.dataset.status } }); refresh(); }
    catch (e) { toast(errText(e), "bad"); }
  };
});

$("#btn-refer").onclick = () => {
  const a = st.active; if (!a) return;
  const target = h("select", { name: "target", "data-testid": "refer-target" }, h("option", { value: "" }, "— no cross-OPD referral —"),
    cfg.opds.filter((o) => o.code !== opd()).map((o) =>
      h("option", { value: o.code }, `${o.code} — ${o.name_en}${o.is_open ? "" : " (closed → next-day priority)"}`)));
  const note = h("input", { type: "text", maxlength: 200, placeholder: "1-line referral note" });
  const stops = Object.entries(st.next_stop_options).map(([code, label]) =>
    h("label", { class: "check" }, h("input", { type: "checkbox", value: code, "data-testid": `stop-${code}` }), label));
  const form = h("form", { class: "stack" },
    h("div", {}, h("label", {}, "Cross-OPD referral (linked token, zero re-registration)"), target),
    h("div", {}, h("label", {}, "Note"), note),
    h("div", {}, h("label", {}, "Lab / Pharmacy next stop (slip & tracker instruction only)"), ...stops),
    h("p", { class: "small muted" }, "Loop guard: max depth 2, never back to an OPD already in this patient's chain."),
    h("button", { class: "btn primary big", "data-testid": "refer-submit" }, "Save"));
  const m = modal(`Refer Token ${a.token_number}`, form);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const body = { target_opd: target.value || null, note: note.value.trim() || null,
      next_stops: stops.map((l) => l.querySelector("input")).filter((i) => i.checked).map((i) => i.value) };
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
  cfg.opds.forEach((o) => sel.append(h("option", { value: o.code }, `${OPD_ICONS[o.code] || ""} ${o.code} — ${o.name_en} · ${o.name_hi}`)));
  let saved = null;
  try { saved = localStorage.getItem(OPD_KEY); } catch { /* storage blocked */ }
  const q = new URLSearchParams(location.search).get("opd");
  sel.value = [q, saved].find((v) => v && cfg.opds.some((o) => o.code === v)) || "MED";
  sel.onchange = () => { try { localStorage.setItem(OPD_KEY, sel.value); } catch { /* ignore */ } refresh(); };
  refresh();
  connectWS("doctor", {
    onOpen: refresh,
    onEvent: (e) => {
      const code = e.payload && e.payload.opd_code;
      if ((e.type === "queue_update" && (!code || code === opd())) || e.type === "llm_update") refresh();
    },
  });
})();
