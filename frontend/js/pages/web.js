// /web — relative booking: demo OTP (no SMS), 1/phone/OPD/day, raw-text 108 blocker, PRE_BOOKED + tracker QR.
import { api, loadConfig } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $ } from "../ui.js";

mountStatusBar("Family booking");
connectWS("web");
let features = {};
loadConfig().then((c) => { features = c.features || {}; }).catch(() => {});

const err = (msg) => { const e = $("#book-err"); e.textContent = msg; e.hidden = !msg; };

$("#f-phone").onsubmit = async (ev) => {
  ev.preventDefault();
  const btn = ev.submitter || $("#f-phone button"); btn.disabled = true;
  try {
    const r = await api("/api/web/otp/request", { method: "POST", json: { phone: $("#phone").value } });
    const b = $("#otp-banner");
    if (r.demo_otp) {
      b.textContent = `Demo simulation — no SMS sent (SMS key not set). Your OTP: ${r.demo_otp}`;
      b.hidden = false;
    } else if (features.sms_otp !== "live") {
      b.textContent = "Demo simulation — no SMS sent. Ask the hospital help-desk for the OTP."; b.hidden = false;
    }
    $("#f-book").hidden = false; $("#otp").focus();
  } catch (e) { alert(e.message); } finally { btn.disabled = false; }
};

$("#f-book").onsubmit = async (ev) => {
  ev.preventDefault(); err("");
  const btn = ev.submitter || $("#f-book button"); btn.disabled = true;
  const answers = {};
  if ($("#duration").value) answers.duration = $("#duration").value;
  try {
    const r = await api("/api/web/submit", { method: "POST", json: {
      phone: $("#phone").value, otp: $("#otp").value.trim(), patient_name: $("#name").value.trim(),
      patient_age: parseInt($("#age").value, 10), gender: $("#gender").value || null,
      complaint: $("#complaint").value.trim(), answers } });
    if (r.result === "108_BLOCK") { $("#block").hidden = false; $("#f-book").hidden = true; return; }
    $("#ok-ref").textContent = r.ref_code;
    $("#ok-opd").textContent = `${r.opd.name_en} (${r.opd.name_hi}) · Room ${r.opd.room_number} · ${r.opd.wayfinding_hi}`;
    $("#ok-cutoff").textContent = `Check in at the counter before ${String(r.checkin_cutoff_at).slice(11, 16)} today. ${r.checkin_note}`;
    $("#ok-qr").src = r.qr_svg;
    $("#ok-track").href = r.track_url;
    $("#f-book").hidden = true; $("#f-phone").hidden = true; $("#ok").hidden = false;
  } catch (e) {
    err(e.code === "daily_limit" ? "Daily limit reached: only 1 online booking per phone number per OPD per day."
      : e.code === "invalid_otp" ? `OTP problem: ${e.message}` : e.message);
  } finally { btn.disabled = false; }
};

$("#again").onclick = () => location.reload();
$("#block-close").onclick = () => { $("#block").hidden = true; $("#f-book").hidden = false; };
