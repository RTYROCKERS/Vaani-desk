// /track/<slug> (or /track?s=<slug>) — zero-PII tracker: token, room, "N patients ahead", doctor status, next stops, referrals.
// Also shows pharmacy status and allows patient to request home delivery.
import { api } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, h, clear, debounce, OPD_COLORS, opdDot } from "../ui.js";

mountStatusBar("Queue tracker", { home: false });
const pathMatch = location.pathname.match(/\/track\/([A-Za-z0-9_-]{8,32})\/?$/);
const slug = ((pathMatch && pathMatch[1]) || new URLSearchParams(location.search).get("s") || "").trim();
const STATUS = {
  IN_OPD: ["ok", "Doctor in OPD · डॉक्टर मौजूद"],
  ON_BREAK: ["warn", "Doctor on Break · डॉक्टर ब्रेक पर"],
  CLOSED: ["bad", "OPD closed · बंद"],
};
const STAGE = {
  WAITING: "Waiting · प्रतीक्षा करें",
  CALLING: "Your token is being called — go to the room now",
  IN_CONSULT: "In consultation",
  ABSENT: "Marked absent — please tell the door attendant",
  COMPLETED: "Consultation completed · जाँच पूरी हुई",
  EXPIRED: "Token expired (end of day)",
  SCHEDULED: "Scheduled for tomorrow (priority)",
  REMOVED_EMERGENCY: "Please go to the Emergency ward immediately",
  PRE_BOOKED: "Booked — please check in at the registration counter",
  LAPSED: "Booking lapsed — please visit the registration counter",
  NOT_CHECKED_IN: "Please visit the registration counter",
};

let deliveryFormVisible = false;

function renderDeliveryForm(card, currentPharmacy) {
  // If already OUT_FOR_DELIVERY or SUPPLIED, show status only — no form
  if (currentPharmacy && (currentPharmacy.status === "OUT_FOR_DELIVERY" || currentPharmacy.status === "SUPPLIED")) {
    return null;
  }
  // If prescription isn't ready yet (NONE or null), don't show form
  if (!currentPharmacy || currentPharmacy.status === "NONE") {
    return null;
  }

  // Show home delivery preference option (prescription is PENDING)
  const alreadyRequested = currentPharmacy.fulfilment === "HOME_DELIVERY";

  if (alreadyRequested) {
    return h("div", { class: "alert ok", style: { marginTop: "12px" } },
      h("strong", {}, "🏠 Home delivery requested"),
      h("p", { class: "small", style: { margin: "4px 0 0" } },
        "Your delivery address has been saved. The pharmacist will confirm and dispatch your medicines."));
  }

  const toggleBtn = h("button", {
    class: "btn", style: { marginTop: "12px", width: "100%" }
  }, "🏠 Request Home Delivery of Medicines");

  const form = h("div", { hidden: true, class: "stack", style: { marginTop: "12px", padding: "14px", background: "var(--surface-2)", borderRadius: "var(--radius)", border: "1px solid var(--line)" } });

  const field = (label, name, type = "text", extra = {}) => {
    const inp = h("input", { type, name, placeholder: label, ...extra });
    return h("label", { class: "ph-field" }, label, inp);
  };

  form.append(
    h("h3", { style: { margin: "0 0 10px", fontSize: "1rem" } }, "Home Delivery Address"),
    h("p", { class: "small muted", style: { marginBottom: "10px" } }, "Fill in your delivery details. The pharmacy will confirm and dispatch."),
    field("House / Flat No. *", "house_flat"),
    field("Street / Area *", "street_area"),
    field("Landmark", "landmark"),
    field("City *", "city"),
    field("PIN Code *", "pin_code", "tel", { maxlength: "6", inputmode: "numeric", pattern: "\\d{6}" }),
    field("Receiver Phone *", "receiver_phone", "tel", { pattern: "[0-9+ ()-]{7,20}" }),
  );

  const submitBtn = h("button", { class: "btn primary", type: "button", style: { marginTop: "10px" } }, "Confirm Home Delivery Request");
  const statusMsg = h("p", { class: "small muted", hidden: true });
  form.append(submitBtn, statusMsg);

  toggleBtn.onclick = () => {
    form.hidden = !form.hidden;
    toggleBtn.hidden = form.hidden === false ? false : false; // keep toggle visible
  };

  submitBtn.onclick = async () => {
    const get = (name) => form.querySelector(`[name="${name}"]`)?.value?.trim() || "";
    const data = {
      house_flat: get("house_flat"),
      street_area: get("street_area"),
      landmark: get("landmark"),
      city: get("city"),
      pin_code: get("pin_code"),
      receiver_phone: get("receiver_phone"),
    };
    if (!data.house_flat || !data.street_area || !data.city || !data.pin_code || !data.receiver_phone) {
      statusMsg.hidden = false; statusMsg.textContent = "Please fill all required fields (*)."; statusMsg.className = "alert bad";
      return;
    }
    if (!/^\d{6}$/.test(data.pin_code)) {
      statusMsg.hidden = false; statusMsg.textContent = "PIN code must be 6 digits."; statusMsg.className = "alert bad";
      return;
    }
    submitBtn.disabled = true; statusMsg.hidden = true;
    try {
      await api(`/api/pharmacy/track/${slug}/request-delivery`, { method: "POST", json: data });
      statusMsg.hidden = false;
      statusMsg.textContent = "✓ Home delivery address saved! The pharmacist will confirm and send your medicines.";
      statusMsg.className = "alert ok";
      submitBtn.textContent = "Address saved ✓";
      // Reload after a moment to reflect the status
      setTimeout(load, 2000);
    } catch (e) {
      statusMsg.hidden = false;
      statusMsg.textContent = (e && e.message) || "Failed to save address. Please try again.";
      statusMsg.className = "alert bad";
      submitBtn.disabled = false;
    }
  };

  return h("div", {}, toggleBtn, form);
}

function render(t) {
  const card = clear($("#card"));
  const col = (OPD_COLORS[t.opd_code] && OPD_COLORS[t.opd_code].color) || "#4ca3a8";
  card.style.borderTopColor = t.stage === "REMOVED_EMERGENCY" ? "#a62020" : col;

  if (t.stage === "REMOVED_EMERGENCY") {
    card.append(
      h("div", { class: "emg-box stack", role: "alert" },
        h("h2", {}, "Emergency — Go to Casualty Now"),
        h("p", { "data-testid": "track-stage" }, STAGE.REMOVED_EMERGENCY),
        h("p", { class: "small" }, "कृपया तुरंत इमरजेंसी वार्ड जाइए।")));
    return;
  }

  const [cls, label] = STATUS[t.doctor_status] || ["grey", t.doctor_status];
  const isTurn = t.stage === "CALLING" || t.stage === "IN_CONSULT";
  const aheadText = t.patients_ahead === 0
    ? (t.stage === "WAITING" ? "You are next · आप अगले हैं" : "Your turn · आपकी बारी")
    : `${t.patients_ahead} ${t.patients_ahead === 1 ? "patient" : "patients"} ahead of you`;

  const ph = t.pharmacy;

  card.append(...[
    h("div", { class: "muted", style: { fontWeight: 700 } }, `${t.opd_name_hi} · ${t.opd_name_en}`),
    t.token_number ? h("div", { class: "tok", style: { color: col }, "data-testid": "track-token" }, `Token ${t.token_number}`)
      : h("span", { class: "badge info", style: { margin: "0 auto" } }, t.stage === "PRE_BOOKED" ? "Pre-Booked (Not Checked In)" : t.stage),
    t.patients_ahead !== null && t.patients_ahead !== undefined
      ? h("div", { class: `ahead-box ${isTurn ? "turn" : ""}` },
        h("div", { class: "ahead", "data-testid": "track-ahead" }, aheadText))
      : null,
    h("div", { class: "way" }, opdDot(t.opd_code), `कमरा / Room ${t.room_number} — ${t.wayfinding_hi}`),
    h("div", {}, h("span", { class: `badge ${cls}`, "data-testid": "track-doctor-status" }, label)),
    h("p", { style: { fontWeight: 600 }, "data-testid": "track-stage" }, STAGE[t.stage] || t.stage),
    t.checkin_cutoff_at ? h("p", { class: "alert info" }, `Check in at the counter before ${String(t.checkin_cutoff_at).slice(11, 16)} today.`) : null,
    t.referral ? h("p", { class: "alert info", "data-testid": "track-referral" },
      `Referred ${t.referral.from_opd} → ${t.referral.to_opd}${t.referral.next_day ? " (OPD closed: tomorrow, priority)" : ""} — no re-registration needed.`) : null,
    t.next_stops && t.next_stops.length
      ? h("div", { class: "stack" },
        h("div", { class: "small muted", style: { fontWeight: 700 } }, "Next stops after consultation"),
        t.next_stops.map((s) => h("div", { class: "alert ok", style: { fontWeight: 700 } }, s)))
      : null,

    // ——— Pharmacy status section ———
    ph && ph.status === "SUPPLIED"
      ? h("div", { class: "alert ok", "data-testid": "pharmacy-status", style: { marginTop: "12px" } },
          h("strong", {}, "✓ Medicines Supplied"),
          ph.supplied_at ? h("p", { class: "small", style: { margin: "4px 0 0" } }, `Supplied at: ${ph.supplied_at}`) : null)
      : null,

    ph && ph.status === "OUT_FOR_DELIVERY"
      ? h("div", { class: "alert info", "data-testid": "pharmacy-status", style: { marginTop: "12px" } },
          h("strong", {}, "🚚 Out for Home Delivery"),
          h("p", { class: "small", style: { margin: "4px 0 0" } }, `Delivery fee: ₹${Number(ph.delivery_charge || 0).toFixed(2)}`),
          ph.delivery_address
            ? h("p", { class: "small", style: { margin: "4px 0 0" } },
                "Delivering to: ", Object.values(ph.delivery_address).filter(Boolean).join(", "))
            : null)
      : null,

    // ——— Patient home delivery request (only for completed consultations with pending pharmacy) ———
    (t.stage === "COMPLETED" || t.stage === "WAITING" || t.stage === "CALLING" || t.stage === "IN_CONSULT")
      ? renderDeliveryForm(card, ph)
      : null,

  ].filter(Boolean));
}

const load = debounce(async () => {
  if (!/^[A-Za-z0-9_-]{8,32}$/.test(slug)) { clear($("#card")).append(h("p", { class: "alert bad" }, "Invalid tracker link.")); return; }
  try { render(await api(`/api/track/${slug}`)); }
  catch (e) {
    if (e.status === 404) clear($("#card")).append(h("p", { class: "alert bad" }, "Tracker not found."));
  }
}, 800);

load();
connectWS("track", { onOpen: load, onEvent: (e) => { if (e.type === "queue_update") load(); } });
setInterval(load, 60000);
