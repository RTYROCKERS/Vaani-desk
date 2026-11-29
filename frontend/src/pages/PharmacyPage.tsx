import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../components/common/Button";
import { PageShell } from "../components/layout/PageShell";
import { VoiceCommand } from "../components/voice/VoiceCommand";
import { PrescriptionEditor } from "../components/pharmacy/PrescriptionEditor";
import { useToast } from "../context/ToastContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useWebSocket } from "../hooks/useWebSocket";
import { useT } from "../i18n";
import { api } from "../services/api";
import type { DeliveryAddressInput, PharmacyRecord, RxItem } from "../types/api";
import { errText } from "../utils/format";

/** /pharmacy — medicine counter (staff PIN): find a token, check the prescription, dispense or send home. */

const OPDS = ["MED", "ORTHO", "ENT", "GYN", "PAED"];
const EMPTY_ADDR: DeliveryAddressInput = { house_flat: "", street_area: "", landmark: "", city: "", pin_code: "", receiver_phone: "" };
const money = (n: number | null | undefined) => `₹${Number(n || 0).toFixed(2)}`;
const STATUS_LABEL: Record<string, string> = {
  NONE: "No prescription yet",
  PENDING: "Waiting at medicine counter",
  OUT_FOR_DELIVERY: "Out for home delivery",
  SUPPLIED: "Medicines supplied",
};

interface DispenseRow {
  item_id: number;
  availability: RxItem["availability"];
  dispensed_quantity: string;
  unit_price: string;
  substitution_note: string;
}

export default function PharmacyPage() {
  const t = useT();
  usePageMeta("Medicine Counter · Pharmacy", undefined, "en");
  const toast = useToast();
  const [ready, setReady] = useState(false);
  useWebSocket(ready ? "pharmacy" : null);
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get("token") || "");
  const [opd, setOpd] = useState(params.get("opd") || "");
  const [record, setRecord] = useState<PharmacyRecord | null>(null);
  const [rows, setRows] = useState<DispenseRow[]>([]);
  const [fulfilment, setFulfilment] = useState<"COUNTER_PICKUP" | "HOME_DELIVERY">("COUNTER_PICKUP");
  const [addr, setAddr] = useState<DeliveryAddressInput>(EMPTY_ADDR);
  const [deliveryCharge, setDeliveryCharge] = useState("0");
  const [tax, setTax] = useState("0");
  const [discount, setDiscount] = useState("0");
  const [payStatus, setPayStatus] = useState<"PENDING" | "PAID" | "COD">("PAID");
  const [payMode, setPayMode] = useState<"" | "CASH" | "UPI" | "CARD">("CASH");
  const [busy, setBusy] = useState(false);
  const [highlight, setHighlight] = useState("");

  useEffect(() => {
    (async () => {
      try {
        setReady(true);
      } catch (e) {
        if ((e as { message?: string })?.message !== "staff_locked") toast(`Server unreachable — ${errText(e)}`, "bad");
      }
    })();
  }, [toast]);

  const load = useCallback((r: PharmacyRecord) => {
    setRecord(r);
    setRows(
      r.items.map((i) => ({
        item_id: i.id,
        availability: i.availability || "AVAILABLE",
        dispensed_quantity: String(i.dispensed_quantity || i.prescribed_quantity),
        unit_price: String(i.unit_price || 0),
        substitution_note: i.substitution_note || "",
      }))
    );
    const home = r.order?.fulfilment === "HOME_DELIVERY";
    setFulfilment(home ? "HOME_DELIVERY" : "COUNTER_PICKUP");
    setPayStatus(home ? "COD" : "PAID");
    setPayMode(home ? "" : "CASH");
    setAddr(r.delivery_address ? { ...EMPTY_ADDR, ...r.delivery_address } : EMPTY_ADDR);
  }, []);

  const lookup = async (e?: React.FormEvent, spoken?: number) => {
    e?.preventDefault();
    const n = spoken ?? parseInt(query.trim(), 10);
    if (!Number.isFinite(n) || n < 1) return toast(t("Enter the token number"), "bad");
    setBusy(true);
    try {
      const qs = `token_number=${n}${opd ? `&opd_code=${opd}` : ""}`;
      load(await api<PharmacyRecord>(`/api/pharmacy/lookup?${qs}`));
    } catch (err) {
      setRecord(null);
      toast(errText(err), "bad");
    } finally {
      setBusy(false);
    }
  };

  const setRow = (i: number, patch: Partial<DispenseRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const subtotal = rows.reduce((a, r) => a + (parseInt(r.dispensed_quantity, 10) || 0) * (parseFloat(r.unit_price) || 0), 0);
  const total = Math.max(0, subtotal + (parseFloat(tax) || 0) + (fulfilment === "HOME_DELIVERY" ? parseFloat(deliveryCharge) || 0 : 0) - (parseFloat(discount) || 0));

  const dispense = async () => {
    if (!record) return;
    const home = fulfilment === "HOME_DELIVERY";
    if (home) {
      if (!addr.house_flat || !addr.street_area || !addr.city || !addr.receiver_phone) return toast(t("Fill the delivery address and receiver phone"), "bad");
      if (!/^\d{6}$/.test(addr.pin_code)) return toast(t("PIN code must be 6 digits"), "bad");
    }
    setBusy(true);
    try {
      const r = await api<PharmacyRecord>(`/api/pharmacy/token/${record.token.id}/dispense`, {
        method: "POST",
        json: {
          fulfilment,
          delivery_address: home ? addr : null,
          delivery_charge: home ? parseFloat(deliveryCharge) || 0 : 0,
          items: rows.map((r) => ({
            item_id: r.item_id,
            availability: r.availability,
            dispensed_quantity: r.availability === "OUT_OF_STOCK" ? 0 : parseInt(r.dispensed_quantity, 10) || 0,
            unit_price: parseFloat(r.unit_price) || 0,
            substitution_note: r.substitution_note,
            tax_rate: 0,
            discount: 0,
          })),
          payment_status: payStatus,
          payment_mode: payMode || null,
          tax: parseFloat(tax) || 0,
          discount: parseFloat(discount) || 0,
        },
      });
      load(r);
      toast(home ? "Delivery order confirmed" : "Medicines supplied", "ok");
    } catch (e) {
      toast(errText(e), "bad");
    } finally {
      setBusy(false);
    }
  };

  const delivered = async () => {
    if (!record) return;
    setBusy(true);
    try {
      load(await api<PharmacyRecord>(`/api/pharmacy/token/${record.token.id}/delivered`, { method: "POST", json: {} }));
      toast(t("Marked delivered"), "ok");
    } catch (e) {
      toast(errText(e), "bad");
    } finally {
      setBusy(false);
    }
  };

  const tok = record?.token;
  const o = record?.order;
  const input = "vaani-input h-9 text-[14px]";
  const panel = "rounded-2xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-5";

  return (
    <PageShell
      title="Medicine counter"
      actions={
        <VoiceCommand
          page="pharmacy"
          onIntent={async (r) => {
            if (r.intent === "find_token") {
              const n = Number(r.params.token_number);
              setQuery(String(n));
              await lookup(undefined, n);
            } else if (r.intent === "find_medicine") {
              const q = String(r.params.query || "").toLowerCase();
              const hit = record?.items.find((x) => x.medicine_name.toLowerCase().includes(q));
              setHighlight(hit ? hit.medicine_name : "");
              if (!hit) return { key: "{q} is not on this prescription.", vars: { q } };
            } else if (r.intent === "mark_supplied") {
              if (!record) return { key: "Look up a token first." };
              await dispense();
            }
            return undefined;
          }}
        />
      }
    >
      <div className="mx-auto max-w-[1000px] space-y-5 px-4 py-6">
        <form onSubmit={lookup} className={`${panel} no-print flex flex-wrap items-end gap-3`}>
          <div className="min-w-[200px] flex-1">
            <h1 className="text-[20px] font-semibold text-(--c-e6edf3)">{t("Medicine counter")}</h1>
            <p className="text-[13px] text-(--c-8b949e)">{t("Enter the patient's token number to see the doctor's prescription.")}</p>
          </div>
          <label className="text-[12.5px] text-(--c-8b949e)">
            {t("Token no.")}
            <input data-testid="ph-token" className={`${input} mt-1 w-[120px]`} inputMode="numeric" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <label className="text-[12.5px] text-(--c-8b949e)">
            OPD
            <select data-testid="ph-opd" className={`${input} mt-1 w-[120px]`} value={opd} onChange={(e) => setOpd(e.target.value)}>
              <option value="">{t("Any")}</option>
              {OPDS.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>
          <Button variant="primary" type="submit" data-testid="ph-lookup" disabled={!ready || busy}>{t("Load token")}</Button>
        </form>

        {record && tok && (
          <>
            <section className={panel} data-testid="ph-record">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[18px] font-semibold text-(--c-e6edf3)">
                  Token {tok.token_number} · {tok.opd_code}
                </h2>
                <span data-testid="ph-status" className="rounded-full border border-(--c-4ca3a8)/40 bg-(--c-4ca3a8)/10 px-3 py-1 text-[13px] text-(--c-9ad5d8)">
                  {t(STATUS_LABEL[record.status] || record.status)}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 text-[14px] sm:grid-cols-5">
                {[
                  ["Patient", tok.patient_name || "—"],
                  ["Age / Gender", `${tok.age ?? "—"} / ${tok.gender || "—"}`],
                  ["Phone", tok.phone || "—"],
                  ["Doctor", tok.doctor_name || "—"],
                  ["Visit", tok.visit_date],
                ].map(([k, v]) => (
                  <div key={k}>
                    <div className="text-[11.5px] uppercase tracking-[0.05em] text-(--c-656d76)">{k}</div>
                    <div className="font-medium text-(--c-e6edf3)">{v}</div>
                  </div>
                ))}
              </div>
              {record.status === "PENDING" && o?.fulfilment === "HOME_DELIVERY" && record.delivery_address && (
                <p className="mt-3 rounded-lg border border-(--c-7ea9d1)/30 bg-(--c-7ea9d1)/10 px-3 py-2 text-[13.5px] text-(--c-98bde0)">
                  {t("Patient asked for home delivery from their tracker — address is pre-filled below.")}
                </p>
              )}
            </section>

            <section className={`${panel} no-print`}>
              <h2 className="mb-3 text-[16px] font-semibold text-(--c-e6edf3)">{t("Prescription")}</h2>
              <PrescriptionEditor tokenId={tok.id} endpoint="pharmacy" record={record} onSaved={load} />
            </section>

            {record.status === "PENDING" && record.items.length > 0 && (
              <section className={`${panel} no-print space-y-4`} data-testid="ph-dispense">
                <h2 className="text-[16px] font-semibold text-(--c-e6edf3)">{t("Availability, billing & hand-over")}</h2>
                {record.items.map((it, i) => (
                  <div key={it.id} data-highlight={highlight === it.medicine_name ? "1" : "0"} className={`grid grid-cols-2 gap-2 rounded-lg border bg-(--c-12171e) p-3 sm:grid-cols-[2fr_1fr_90px_100px_1.4fr] ${highlight === it.medicine_name ? "border-(--c-e5bc69) ring-2 ring-(--c-d8a648)/40" : "border-(--c-ov)/[0.06]"}`}>
                    <div className="col-span-2 sm:col-span-1">
                      <div className="font-semibold text-(--c-e6edf3)">{it.medicine_name}</div>
                      <div className="text-[12.5px] text-(--c-8b949e)">
                        {[it.dosage, it.frequency, it.duration].filter(Boolean).join(" · ")} · prescribed {it.prescribed_quantity}
                      </div>
                    </div>
                    <select className={input} value={rows[i]?.availability} onChange={(e) => setRow(i, { availability: e.target.value as RxItem["availability"] })}>
                      <option value="AVAILABLE">{t("Available")}</option>
                      <option value="OUT_OF_STOCK">{t("Out of stock")}</option>
                      <option value="SUBSTITUTED">{t("Substituted")}</option>
                    </select>
                    <input aria-label={t("Quantity")} className={input} type="number" min={0} max={it.prescribed_quantity} value={rows[i]?.dispensed_quantity} onChange={(e) => setRow(i, { dispensed_quantity: e.target.value })} />
                    <input aria-label={t("Unit price")} data-testid={`ph-price-${i}`} className={input} type="number" min={0} step="0.01" value={rows[i]?.unit_price} onChange={(e) => setRow(i, { unit_price: e.target.value })} />
                    <input className={input} placeholder={t("Substitute / note")} maxLength={160} value={rows[i]?.substitution_note} onChange={(e) => setRow(i, { substitution_note: e.target.value })} />
                  </div>
                ))}
                <div className="flex flex-wrap gap-3">
                  {(["COUNTER_PICKUP", "HOME_DELIVERY"] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      data-testid={`ph-${f.toLowerCase()}`}
                      aria-pressed={fulfilment === f}
                      onClick={() => {
                        setFulfilment(f);
                        setPayStatus(f === "HOME_DELIVERY" ? "COD" : "PAID");
                        setPayMode(f === "HOME_DELIVERY" ? "" : "CASH");
                      }}
                      className={`cursor-pointer rounded-xl border px-4 py-2.5 text-[14px] font-medium ${
                        fulfilment === f ? "border-(--c-4ca3a8) bg-(--c-4ca3a8)/15 text-(--c-e6edf3)" : "border-(--c-ov)/[0.1] bg-transparent text-(--c-c9d1d9)"
                      }`}
                    >
                      {f === "COUNTER_PICKUP" ? "Pay & collect at counter" : "Home delivery"}
                    </button>
                  ))}
                </div>
                {fulfilment === "HOME_DELIVERY" && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {(
                      [
                        ["house_flat", "House / flat *"],
                        ["street_area", "Street / area *"],
                        ["landmark", "Landmark"],
                        ["city", "City *"],
                        ["pin_code", "PIN code *"],
                        ["receiver_phone", "Receiver phone *"],
                      ] as Array<[keyof DeliveryAddressInput, string]>
                    ).map(([k, label]) => (
                      <input key={k} aria-label={label} placeholder={label} className={input} value={addr[k]} onChange={(e) => setAddr({ ...addr, [k]: e.target.value })} />
                    ))}
                    <label className="text-[12.5px] text-(--c-8b949e)">
                      {t("Delivery charge ₹")}
                      <input className={`${input} mt-1`} type="number" min={0} value={deliveryCharge} onChange={(e) => setDeliveryCharge(e.target.value)} />
                    </label>
                  </div>
                )}
                <div className="flex flex-wrap items-end gap-3">
                  <label className="text-[12.5px] text-(--c-8b949e)">
                    Tax ₹<input className={`${input} mt-1 w-[100px]`} type="number" min={0} value={tax} onChange={(e) => setTax(e.target.value)} />
                  </label>
                  <label className="text-[12.5px] text-(--c-8b949e)">
                    Discount ₹<input className={`${input} mt-1 w-[100px]`} type="number" min={0} value={discount} onChange={(e) => setDiscount(e.target.value)} />
                  </label>
                  <label className="text-[12.5px] text-(--c-8b949e)">
                    Payment
                    <select className={`${input} mt-1 w-[150px]`} value={payStatus} onChange={(e) => setPayStatus(e.target.value as "PENDING" | "PAID" | "COD")}>
                      <option value="PAID">{t("Paid now")}</option>
                      {fulfilment === "HOME_DELIVERY" && <option value="COD">{t("Cash on delivery")}</option>}
                      <option value="PENDING">{t("Pending")}</option>
                    </select>
                  </label>
                  <label className="text-[12.5px] text-(--c-8b949e)">
                    Mode
                    <select className={`${input} mt-1 w-[120px]`} value={payMode} onChange={(e) => setPayMode(e.target.value as "" | "CASH" | "UPI" | "CARD")}>
                      <option value="">—</option>
                      <option value="CASH">{t("Cash")}</option>
                      <option value="UPI">{t("UPI")}</option>
                      <option value="CARD">{t("Card")}</option>
                    </select>
                  </label>
                  <div className="ml-auto text-right">
                    <div className="text-[12px] text-(--c-8b949e)">{t("Total")}</div>
                    <div data-testid="ph-total" className="text-[22px] font-bold text-(--c-e6edf3)">{money(total)}</div>
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button variant="primary" size="big" data-testid="ph-confirm" disabled={busy} onClick={() => void dispense()}>
                    {fulfilment === "HOME_DELIVERY" ? "Confirm delivery order" : "Hand over medicines"}
                  </Button>
                </div>
              </section>
            )}

            {record.status === "OUT_FOR_DELIVERY" && (
              <section className={`${panel} no-print flex flex-wrap items-center justify-between gap-3`}>
                <p className="text-[14px] text-(--c-c9d1d9)">
                  Out for delivery to {[record.delivery_address?.street_area, record.delivery_address?.city].filter(Boolean).join(", ")} ·
                  collect {money(o?.payment_status === "PAID" ? 0 : o?.grand_total)}
                </p>
                <Button variant="primary" data-testid="ph-delivered" disabled={busy} onClick={() => void delivered()}>
                  {t("Mark delivered")}
                </Button>
              </section>
            )}

            {o && record.status !== "PENDING" && (
              <section className={`${panel} space-y-3`} data-testid="ph-receipt">
                <div className="flex items-center justify-between">
                  <h2 className="text-[16px] font-semibold text-(--c-e6edf3)">{t("Pharmacy receipt")}</h2>
                  <Button size="small" className="no-print" onClick={() => window.print()}>{t("Print")}</Button>
                </div>
                <p className="text-[13.5px] text-(--c-c9d1d9)">
                  Token {tok.token_number} · {tok.patient_name} · {o.fulfilment === "HOME_DELIVERY" ? "Home delivery" : "Counter pickup"} ·{" "}
                  {o.payment_status}
                  {o.payment_mode ? ` (${o.payment_mode})` : ""}
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-start text-[13.5px] text-(--c-c9d1d9)">
                    <thead className="text-(--c-8b949e)">
                      <tr>
                        <th className="py-1">{t("Medicine")}</th>
                        <th>{t("Given")}</th>
                        <th>{t("Price")}</th>
                        <th>{t("Line")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {record.items.map((i) => (
                        <tr key={i.id} className="border-t border-(--c-ov)/[0.06]">
                          <td className="py-1">
                            {i.medicine_name}
                            {i.availability !== "AVAILABLE" ? ` (${i.availability.replaceAll("_", " ").toLowerCase()}${i.substitution_note ? `: ${i.substitution_note}` : ""})` : ""}
                          </td>
                          <td>{i.dispensed_quantity}/{i.prescribed_quantity}</td>
                          <td>{money(i.unit_price)}</td>
                          <td>{money(i.dispensed_quantity * i.unit_price)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-right text-[14px] text-(--c-e6edf3)">
                  Subtotal {money(o.subtotal)} · Tax {money(o.tax)} · Discount {money(o.discount)}
                  {o.fulfilment === "HOME_DELIVERY" ? ` · Delivery ${money(o.delivery_charge)}` : ""} · <b>Total {money(o.grand_total)}</b>
                </p>
              </section>
            )}
          </>
        )}
      </div>
    </PageShell>
  );
}
