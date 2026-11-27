// /admin — superintendent analytics from /api/admin/metrics (staff PIN), live via /ws/admin + 15 s polling.
import { api, loadConfig } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, h, clear, toast, errText, debounce, ensureStaff } from "../ui.js";

mountStatusBar("Admin");

const kpi = (label, value, sub) => h("div", { class: "panel kpi" }, h("div", { class: "small muted" }, label), h("div", { class: "v" }, value), sub ? h("div", { class: "small muted" }, sub) : null);
const pct = (v) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);

function bars(obj) {
  const total = Object.values(obj).reduce((a, b) => a + b, 0) || 1;
  return h("table", { class: "t" }, Object.entries(obj).map(([k, v]) => h("tr", {},
    h("td", { style: { width: "110px" } }, k), h("td", {}, h("div", { class: "bar" }, h("span", { class: "w", style: { width: `${(v / total) * 100}%` } }))),
    h("td", { style: { width: "40px", textAlign: "right" } }, v))));
}

function render(m) {
  const depth = Object.values(m.queue_depth);
  const sum = (k) => depth.reduce((a, d) => a + d[k], 0);
  clear($("#kpis")).append(
    kpi("Waiting now", sum("waiting")), kpi("In consultation", sum("in_consult")), kpi("Completed today", sum("completed")),
    kpi("Red flags caught", m.red_flags.total), kpi("Override rate", pct(m.override.override_rate), `${m.override.overridden}/${m.override.confirmed} confirmed`));
  const max = Math.max(1, ...depth.map((d) => d.waiting + d.in_consult + d.absent + d.completed));
  clear($("#depth")).append(h("table", { class: "t" },
    h("tr", {}, ["OPD", "Waiting / In consult / Absent / Completed", "Avg wait (check-in → call)", "Doctor"].map((x) => h("th", {}, x))),
    Object.entries(m.queue_depth).map(([code, d]) => h("tr", { "data-testid": `depth-${code}` },
      h("td", {}, h("strong", {}, code)),
      h("td", {}, h("div", { class: "bar", title: `${d.waiting} waiting, ${d.in_consult} in consult, ${d.absent} absent, ${d.completed} completed` },
        h("span", { class: "w", style: { width: `${(d.waiting / max) * 100}%` } }), h("span", { class: "i", style: { width: `${(d.in_consult / max) * 100}%` } }),
        h("span", { class: "a", style: { width: `${(d.absent / max) * 100}%` } }), h("span", { class: "c", style: { width: `${(d.completed / max) * 100}%` } })),
        h("span", { class: "small muted" }, `${d.waiting} / ${d.in_consult} / ${d.absent} / ${d.completed}`)),
      h("td", {}, d.avg_wait_min === null ? "—" : `${d.avg_wait_min} min (${d.called_count} called)`),
      h("td", {}, d.doctor_status.replace("_", " "))))));
  $("#wait-note").textContent = m.wait_time_note;
  clear($("#channels")).append(bars(m.channel_split));
  clear($("#redflags")).append(h("p", {}, h("strong", {}, `${m.red_flags.total} caught today`)),
    h("h3", {}, "By channel"), bars(m.red_flags.by_channel), h("h3", {}, "By rule pass"), bars(m.red_flags.by_source));
  clear($("#override")).append(h("div", { class: "kpi" }, h("div", { class: "v" }, pct(m.override.override_rate))),
    h("p", {}, `${m.override.overridden} of ${m.override.confirmed} confirmed intakes had final OPD ≠ suggested OPD.`),
    h("p", { class: "alert warn small", "data-testid": "override-note" }, m.override.note));
  const r = m.retention;
  clear($("#retention")).append(h("table", { class: "t" },
    h("tr", {}, h("td", {}, "Stored audio clips"), h("td", { "data-testid": "clips" }, r.audio_clips)),
    h("tr", {}, h("td", {}, "Storage"), h("td", {}, `${(r.audio_bytes / 1024).toFixed(1)} KB`)),
    h("tr", {}, h("td", {}, "Oldest clip"), h("td", {}, r.oldest_clip_at || "—")),
    h("tr", {}, h("td", {}, "Auto-deletion policy"), h("td", {}, `${r.policy_days} days`)),
    h("tr", {}, h("td", {}, "AI path"), h("td", {}, m.ai.demo_mode ? "demo simulation" : m.ai.configured ? "live" : "not configured")),
    h("tr", {}, h("td", {}, "LLM briefs"), h("td", {}, Object.entries(m.llm_status).map(([k, v]) => `${k}: ${v}`).join(" · ") || "—"))));
  $("#updated").textContent = `Service date ${m.service_date} · updated ${new Date().toLocaleTimeString()}`;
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
