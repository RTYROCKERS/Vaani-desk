// /admin — superintendent analytics from /api/admin/metrics (staff PIN), live via /ws/admin + 15 s polling.
import { api, loadConfig } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, h, clear, toast, errText, debounce, ensureStaff, opdDot, CHANNEL_LABELS, RULE_SOURCE_LABELS } from "../ui.js";

mountStatusBar("Admin");

const kpi = (label, value, sub, cls = "") => h("div", { class: `panel kpi ${cls}` },
  h("div", { class: "small muted", style: { fontWeight: 600 } }, label),
  h("div", { class: "v" }, value),
  sub ? h("div", { class: "small muted" }, sub) : null);
const pct = (v) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);
const LLM_LABELS = { READY: ["ok", "AI Ready"], FALLBACK: ["warn", "Template Fallback"], PENDING: ["grey", "Pending"], SKIPPED: ["grey", "Skipped"] };

function bars(obj, labelMap = {}) {
  const entries = Object.entries(obj);
  if (!entries.length) return h("p", { class: "small muted" }, "None recorded today.");
  const total = entries.reduce((a, [, v]) => a + v, 0) || 1;
  return h("table", { class: "t" }, entries.map(([k, v]) => h("tr", {},
    h("td", { style: { width: "165px", fontWeight: 700 } }, labelMap[k] || k),
    h("td", {}, h("div", { class: "bar" }, h("span", { class: "w", style: { width: `${(v / total) * 100}%` } }))),
    h("td", { style: { width: "78px", textAlign: "right" } }, `${v} (${Math.round((v / total) * 100)}%)`))));
}

const DOC_BADGE = { IN_OPD: ["ok", "In OPD"], ON_BREAK: ["warn", "On Break"], CLOSED: ["grey", "Closed"] };

function render(m) {
  const depth = Object.values(m.queue_depth);
  const sum = (k) => depth.reduce((a, d) => a + d[k], 0);
  clear($("#kpis")).append(
    kpi("Waiting now", sum("waiting"), "Active tokens in queues"),
    kpi("In consultation", sum("in_consult"), "Currently called"),
    kpi("Completed today", sum("completed"), "Consultations finished", "ok"),
    kpi("Red flags caught", m.red_flags.total, "Bypassed OPD queues", m.red_flags.total ? "bad" : "ok"),
    kpi("Override rate", pct(m.override.override_rate), `${m.override.overridden}/${m.override.confirmed} confirmed`, "warn"));

  const max = Math.max(1, ...depth.map((d) => d.waiting + d.in_consult + d.absent + d.completed));
  clear($("#depth")).append(h("table", { class: "t" },
    h("tr", {}, ["OPD", "Waiting / In consult / Absent / Completed", "Avg wait (check-in → call)", "Doctor"].map((x) => h("th", {}, x))),
    Object.entries(m.queue_depth).map(([code, d]) => {
      const [bcls, blabel] = DOC_BADGE[d.doctor_status] || ["grey", d.doctor_status];
      return h("tr", { "data-testid": `depth-${code}` },
        h("td", {}, h("span", { class: "row", style: { gap: "7px", flexWrap: "nowrap" } }, opdDot(code), h("strong", {}, code))),
        h("td", {}, h("div", { class: "bar", title: `${d.waiting} waiting, ${d.in_consult} in consult, ${d.absent} absent, ${d.completed} completed` },
          h("span", { class: "w", style: { width: `${(d.waiting / max) * 100}%` } }),
          h("span", { class: "i", style: { width: `${(d.in_consult / max) * 100}%` } }),
          h("span", { class: "a", style: { width: `${(d.absent / max) * 100}%` } }),
          h("span", { class: "c", style: { width: `${(d.completed / max) * 100}%` } })),
        h("div", { class: "depth-counts" },
          h("span", {}, h("b", {}, d.waiting), " waiting"),
          h("span", {}, h("b", {}, d.in_consult), " in consult"),
          h("span", {}, h("b", {}, d.absent), " absent"),
          h("span", {}, h("b", {}, d.completed), " done"))),
        h("td", {}, d.avg_wait_min === null ? "—" : `${d.avg_wait_min} min (${d.called_count} called)`),
        h("td", {}, h("span", { class: `badge ${bcls}` }, blabel)));
    })));
  $("#wait-note").textContent = m.wait_time_note;
  clear($("#channels")).append(bars(m.channel_split, CHANNEL_LABELS));
  clear($("#redflags")).append(
    h("p", { style: { marginBottom: "10px" } }, h("span", { class: `badge ${m.red_flags.total ? "bad" : "ok"}` }, `${m.red_flags.total} caught today`)),
    h("h3", { class: "small muted" }, "By channel"), bars(m.red_flags.by_channel, CHANNEL_LABELS),
    h("h3", { class: "small muted", style: { marginTop: "10px" } }, "By rule pass"), bars(m.red_flags.by_source, RULE_SOURCE_LABELS));
  clear($("#override")).append(
    h("div", { style: { fontSize: "2.2rem", fontWeight: 900, lineHeight: 1.15, marginBottom: "6px" }, class: "num" }, pct(m.override.override_rate)),
    h("p", { class: "small" }, `${m.override.overridden} of ${m.override.confirmed} confirmed intakes had final OPD ≠ suggested OPD.`),
    h("p", { class: "alert warn small", "data-testid": "override-note", style: { marginTop: "10px" } }, m.override.note));
  const r = m.retention;
  const llmPills = Object.entries(m.llm_status).map(([k, v]) => {
    const [cls, lbl] = LLM_LABELS[k] || ["grey", k];
    return h("span", { class: `badge ${cls}` }, `${lbl}: ${v}`);
  });
  clear($("#retention")).append(h("table", { class: "t" },
    h("tr", {}, h("td", {}, "Stored audio clips"), h("td", { "data-testid": "clips", style: { fontWeight: 700 } }, r.audio_clips)),
    h("tr", {}, h("td", {}, "Storage"), h("td", {}, `${(r.audio_bytes / 1024).toFixed(1)} KB`)),
    h("tr", {}, h("td", {}, "Oldest clip"), h("td", {}, r.oldest_clip_at || "—")),
    h("tr", {}, h("td", {}, "Auto-deletion policy"), h("td", {}, `${r.policy_days} days`)),
    h("tr", {}, h("td", {}, "AI path"), h("td", {}, m.ai.demo_mode ? "Demo simulation" : m.ai.configured ? "Live local AI" : "Not configured")),
    h("tr", {}, h("td", {}, "LLM briefs"), h("td", {}, llmPills.length ? h("div", { class: "chips" }, ...llmPills) : "—"))));
  $("#updated").textContent = `${m.service_date} · updated ${new Date().toLocaleTimeString()}`;
}

const refresh = debounce(async () => {
  try { render(await api("/api/admin/metrics")); } catch (e) { if (e.status !== 401) toast(errText(e), "bad"); }
}, 500);

$("#btn-purge").onclick = async () => {
  try {
    const r = await api("/api/admin/retention/run", { method: "POST" });
    toast(`Purge ran: ${r.audio_deleted} audio clips deleted`, "ok"); refresh();
  } catch (e) { toast(errText(e), "bad"); }
};

(async () => {
  try { await ensureStaff(await loadConfig()); }
  catch (e) { if (e.message !== "staff_locked") toast(`Server unreachable — ${errText(e)}`, "bad"); return; }
  refresh();
  setInterval(refresh, 15000);
  connectWS("admin", { onOpen: refresh, onEvent: (e) => { if (["queue_update", "emergency_alert", "llm_update"].includes(e.type)) refresh(); } });
})();
