import { api } from "../api.js";
import { mountStatusBar } from "../ws_client.js";
import { $, h, clear, toast, errText, ensureStaff } from "../ui.js";

mountStatusBar("Medicine counter");
let record = null;
const msg = (text, bad = false) => {
  const el = $("#message"); el.hidden = !text;
  el.className = `alert ${bad ? "bad" : "info"}`; el.textContent = text || "";
};
const field = (label, value = "", attrs = {}) =>
  h("label", { class: "ph-field" }, label, h("input", { value: String(value), ...attrs }));
const val = (root, name) => root.querySelector(`[name="${name}"]`)?.value?.trim() || "";

function render() {
  const root = clear($("#workspace")); root.hidden = false;
  const { token: t, order: o, items, status, locked, delivery_address: patientAddr } = record;

  // ——— Token summary banner ———
  const statusCls = locked ? "ok" : status === "OUT_FOR_DELIVERY" ? "info" : "warn";
  const statusLabel = status === "SUPPLIED" ? "Medicines Supplied"
    : status === "OUT_FOR_DELIVERY" ? "Out for Home Delivery"
    : status.replaceAll("_", " ");

  const facts = h("section", { class: "panel stack" },
    h("div", { class: "row" },
      h("h2", { class: "grow" }, `Token ${t.token_number} · ${t.opd_code}`),
      h("span", { class: `badge ${statusCls}` }, statusLabel)),
    h("div", { class: "ph-facts" },
      ...[ ["Patient", t.patient_name], ["Age / Gender", `${t.age ?? "—"} / ${t.gender || "—"}`],
           ["Contact", t.phone || "—"], ["Doctor", t.doctor_name || "Not recorded"],
           ["Visit date", t.visit_date] ].map(([a, b]) =>
        h("div", {}, h("span", { class: "muted small" }, a), h("strong", {}, b || "—")))),
    locked
      ? h("p", { class: "alert ok" }, `✓ Medicines Supplied · ${o.supplied_at || ""} · by ${o.supplied_by || "Staff"}`)
      : null,
    status === "OUT_FOR_DELIVERY"
      ? h("div", { class: "alert info" },
          h("strong", {}, "🚚 Out for Home Delivery"),
          patientAddr
            ? h("p", { class: "small", style: { margin: "4px 0 0" } },
                `Address: ${Object.values(patientAddr).filter(Boolean).join(", ")}`)
            : null,
          h("p", { class: "small", style: { margin: "4px 0 0" } }, `Delivery fee: ₹${Number(o.delivery_charge || 0).toFixed(2)}`))
      : null,
    // Show patient-requested delivery note if available and pending
    status === "PENDING" && o && o.fulfilment === "HOME_DELIVERY" && patientAddr
      ? h("p", { class: "alert info" }, `🏠 Patient has requested home delivery — address pre-filled below.`)
      : null);
  root.append(facts);

  // ——— Prescription panel ———
  const prescription = h("section", { class: "panel stack" },
    h("div", { class: "row" },
      h("h2", { class: "grow" }, "Doctor's prescription"),
      !locked && status === "PENDING"
        ? h("button", { class: "btn small", type: "button", onclick: () => addRxRow(rxRows) }, "+ Add medicine")
        : null));
  const rxRows = h("div", { class: "stack" });
  for (const item of items) rxRows.append(rxRow(item));
  if (!items.length) rxRows.append(rxRow(null));
  prescription.append(
    h("div", { class: "ph-field" }, "Doctor name",
      h("input", { name: "doctor_name", value: t.doctor_name || "", placeholder: "Prescribing doctor",
                   disabled: status !== "PENDING" })),
    rxRows);
  if (!locked && status === "PENDING") {
    prescription.append(h("button", { class: "btn", type: "button", onclick: async () => {
      try {
        const doctor_name = val(prescription, "doctor_name");
        if (!doctor_name) { msg("Enter doctor name", true); return; }
        const rx = [...rxRows.children].map((r) => ({
          medicine_name: val(r, "medicine_name"), dosage: val(r, "dosage"),
          frequency: val(r, "frequency"), duration: val(r, "duration"),
          quantity: Number(val(r, "quantity") || 1), doctor_notes: val(r, "doctor_notes"),
        })).filter(it => it.medicine_name);
        if (!rx.length) { msg("Add at least one medicine", true); return; }
        record = await api(`/api/pharmacy/token/${t.id}/prescription`,
          { method: "PUT", json: { doctor_name, items: rx } });
        render(); msg("Prescription saved ✓");
      } catch (e) { msg(errText(e), true); }
    } }, items.length ? "Save prescription" : "Save doctor's prescription"));
  }
  root.append(prescription);

  // ——— Dispensing form ———
  if (items.length && status === "PENDING") root.append(dispenseForm(t, items, patientAddr, o));

  // ——— Mark delivered button ———
  if (status === "OUT_FOR_DELIVERY") {
    root.append(h("section", { class: "panel row no-print" },
      h("p", { class: "grow" }, "Confirm delivery completion once medicines reach the patient."),
      h("button", { class: "btn primary", onclick: async () => {
        try {
          record = await api(`/api/pharmacy/token/${t.id}/delivered`, { method: "POST", json: {} });
          render(); msg("Marked as delivered ✓");
        } catch (e) { msg(errText(e), true); }
      } }, "Mark Delivered / Supplied")));
  }

  // ——— Receipt ———
  if (o) {
    const addr = patientAddr || (o.delivery_address_json ? (() => {
      try { return JSON.parse(o.delivery_address_json); } catch { return null; }
    })() : null);
    root.append(h("section", { class: "panel receipt", id: "receipt" },
      h("h2", {}, "Pharmacy Receipt"),
      h("p", {}, `Token ${t.token_number} · ${t.patient_name} · ${status.replaceAll("_", " ")}`),
      h("p", {}, `Fulfilment: ${o.fulfilment.replaceAll("_", " ")} · Payment: ${o.payment_status}${o.payment_mode ? ` (${o.payment_mode})` : ""}`),
      h("div", { class: "table-scroll" }, receiptTable(items)),
      h("p", {}, `Subtotal ₹${Number(o.subtotal).toFixed(2)} · Tax ₹${Number(o.tax).toFixed(2)} · Discount ₹${Number(o.discount).toFixed(2)} · Delivery ₹${Number(o.delivery_charge).toFixed(2)} · Grand total ₹${Number(o.grand_total).toFixed(2)}`),
      addr ? h("p", {}, `Delivery address: ${Object.values(addr).filter(Boolean).join(", ")}`) : null,
      h("button", { class: "btn no-print", onclick: () => window.print() }, "Print / Save receipt")));
  }
}

function rxRow(item) {
  const row = h("div", { class: "ph-item" },
    field("Medicine name", item?.medicine_name || "", { name: "medicine_name", required: true, disabled: !!item }),
    field("Dosage", item?.dosage || "", { name: "dosage", disabled: !!item }),
    field("Frequency", item?.frequency || "", { name: "frequency", disabled: !!item }),
    field("Duration", item?.duration || "", { name: "duration", disabled: !!item }),
    field("Quantity", item?.prescribed_quantity || "", { name: "quantity", type: "number", min: 1, required: true, disabled: !!item }),
    field("Doctor notes", item?.doctor_notes || "", { name: "doctor_notes", disabled: !!item }));
  if (item) row.dataset.itemId = item.id;
  return row;
}

function addRxRow(rows) { rows.append(rxRow(null)); }

function dispenseForm(t, items, patientAddr, order) {
  // Pre-fill delivery address if patient requested home delivery
  const prefill = patientAddr || {};
  const isHomeDelivery = order && order.fulfilment === "HOME_DELIVERY";

  const form = h("form", { class: "panel stack", onsubmit: async (e) => {
    e.preventDefault();
    try {
      const entries = [...form.querySelectorAll("[data-item-id]")].map((r) => ({
        item_id: Number(r.dataset.itemId), availability: val(r, "availability"),
        dispensed_quantity: Number(val(r, "dispensed_quantity")),
        substitution_note: val(r, "substitution_note"),
        unit_price: Number(val(r, "unit_price")), tax_rate: 0, discount: 0,
      }));
      const delivery = form.querySelector('[name="fulfilment"]').value === "HOME_DELIVERY";
      let address = null;
      if (delivery) {
        address = Object.fromEntries(
          ["house_flat", "street_area", "landmark", "city", "pin_code", "receiver_phone"]
            .map(k => [k, val(form, k)]));
        // Validate required delivery fields
        if (!address.house_flat || !address.street_area || !address.city || !address.pin_code || !address.receiver_phone) {
          msg("Fill all required delivery address fields", true); return;
        }
        if (!/^\d{6}$/.test(address.pin_code)) { msg("PIN code must be 6 digits", true); return; }
      }
      record = await api(`/api/pharmacy/token/${t.id}/dispense`, {
        method: "POST",
        json: {
          fulfilment: delivery ? "HOME_DELIVERY" : "COUNTER_PICKUP",
          delivery_address: address,
          delivery_charge: Number(val(form, "delivery_charge") || 0),
          items: entries,
          payment_status: val(form, "payment_status"),
          payment_mode: val(form, "payment_mode") || null,
          tax: Number(val(form, "tax") || 0),
          discount: Number(val(form, "discount") || 0),
        },
      });
      render(); msg("Dispensing confirmed ✓");
    } catch (e) { msg(errText(e), true); }
  }});

  form.append(h("h2", {}, "Availability, billing & fulfilment"));

  for (const item of items) {
    const row = h("div", { class: "ph-item", dataset: { itemId: item.id } },
      h("strong", {}, item.medicine_name),
      h("span", { class: "small muted" }, `${item.dosage} · ${item.frequency} · ${item.duration} · prescribed ${item.prescribed_quantity}`),
      h("label", { class: "ph-field" }, "Availability",
        h("select", { name: "availability" },
          ...[ ["AVAILABLE", "Available"], ["OUT_OF_STOCK", "Out of stock"], ["SUBSTITUTED", "Substituted"] ]
            .map(([v, l]) => h("option", { value: v }, l)))),
      field("Dispensed qty", item.prescribed_quantity, { name: "dispensed_quantity", type: "number", min: 0, max: item.prescribed_quantity, required: true }),
      field("Unit price ₹", "0", { name: "unit_price", type: "number", min: 0, step: "0.01", required: true }),
      field("Substitute / notes", "", { name: "substitution_note", maxlength: 160 }));
    form.append(row);
  }

  const fulfilmentSel = h("select", { name: "fulfilment" },
    h("option", { value: "COUNTER_PICKUP" }, "Counter pickup (free)"),
    h("option", { value: "HOME_DELIVERY", selected: isHomeDelivery || undefined }, "Home delivery"));

  const deliveryFields = h("div", { class: "stack", hidden: !isHomeDelivery, style: { background: "var(--surface-2)", borderRadius: "var(--radius-sm)", padding: "12px", border: "1px solid var(--line)" } },
    isHomeDelivery ? h("p", { class: "small alert info", style: { marginBottom: "10px" } }, "Patient has requested home delivery — address pre-filled from their request.") : null,
    field("House / Flat No. *", prefill.house_flat || "", { name: "house_flat" }),
    field("Street / Area *", prefill.street_area || "", { name: "street_area" }),
    field("Landmark", prefill.landmark || "", { name: "landmark" }),
    field("City *", prefill.city || "", { name: "city" }),
    field("PIN code *", prefill.pin_code || "", { name: "pin_code", inputmode: "numeric", maxlength: "6" }),
    field("Receiver phone *", prefill.receiver_phone || "", { name: "receiver_phone", type: "tel" }),
    field("Delivery charge ₹", "0", { name: "delivery_charge", type: "number", min: 0, step: "0.01" }));

  fulfilmentSel.addEventListener("change", (e) => {
    deliveryFields.hidden = e.target.value !== "HOME_DELIVERY";
  });

  form.append(
    h("label", { class: "ph-field" }, "Fulfilment", fulfilmentSel),
    deliveryFields,
    h("div", { class: "ph-item" },
      field("Tax ₹", "0", { name: "tax", type: "number", min: 0, step: "0.01" }),
      field("Discount ₹", "0", { name: "discount", type: "number", min: 0, step: "0.01" }),
      h("label", { class: "ph-field" }, "Payment",
        h("select", { name: "payment_status" },
          ...["PENDING", "PAID", "COD"].map(v => h("option", { value: v }, v)))),
      h("label", { class: "ph-field" }, "Payment mode",
        h("select", { name: "payment_mode" },
          h("option", { value: "" }, "Select if paid"),
          ...["CASH", "UPI", "CARD"].map(v => h("option", { value: v }, v))))),
    h("button", { class: "btn primary" }, "Confirm dispensing / order"));

  return form;
}

function receiptTable(items) {
  return h("table", {},
    h("thead", {}, h("tr", {}, ...["Medicine", "Prescribed", "Dispensed", "Availability", "Unit price", "Line total"].map(x => h("th", {}, x)))),
    h("tbody", {}, ...items.map(i => h("tr", {}, ...[
      i.medicine_name, i.prescribed_quantity, i.dispensed_quantity, i.availability,
      `₹${Number(i.unit_price).toFixed(2)}`, `₹${(i.dispensed_quantity * i.unit_price).toFixed(2)}`
    ].map(x => h("td", {}, String(x)))))));
}

$("#lookup").addEventListener("submit", async (e) => {
  e.preventDefault(); msg(""); $("#workspace").hidden = true;
  try {
    const q = encodeURIComponent($("#token-query").value.trim());
    const kind = $("#lookup-kind").value;
    const query = kind === "id"
      ? `token_id=${q}`
      : `token_number=${q}${$("#opd").value ? `&opd_code=${$("#opd").value}` : ""}`;
    record = await api(`/api/pharmacy/lookup?${query}`); render();
  } catch (err) { msg(errText(err), true); }
});

ensureStaff().catch((e) => { if (e.message !== "staff_locked") msg(errText(e), true); });
