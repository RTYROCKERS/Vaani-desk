import { useState } from "react";
import { api } from "../../services/api";
import type { DeliveryAddressInput, TrackPharmacy } from "../../types/api";
import { errText } from "../../utils/format";

import { useI18n, useT } from "../../i18n";
/** Medicine status on the patient's tracker + "deliver my medicines home". Shows status only — never medicines. */
export function TrackPharmacyCard({ slug, pharmacy, onChange }: { slug: string; pharmacy: TrackPharmacy; onChange: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [a, setA] = useState<DeliveryAddressInput>({ house_flat: "", street_area: "", landmark: "", city: "", pin_code: "", receiver_phone: "" });

  const { lang } = useI18n();
  const labelKey =
    pharmacy.status === "SUPPLIED"
      ? "Medicines supplied"
      : pharmacy.status === "OUT_FOR_DELIVERY"
        ? "Out for home delivery"
        : pharmacy.delivery_requested
          ? "Home delivery requested — pharmacist will confirm"
          : "Prescription ready at the medicine counter";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(a.pin_code)) return setMsg({ ok: false, text: t("PIN code must be 6 digits") });
    setBusy(true);
    try {
      await api(`/api/pharmacy/track/${slug}/request-delivery`, { method: "POST", json: a });
      setMsg({ ok: true, text: t("Address received. The pharmacist will confirm.") });
      setOpen(false);
      onChange();
    } catch (err) {
      setMsg({ ok: false, text: errText(err) });
    } finally {
      setBusy(false);
    }
  };

  const input = "vaani-input h-10 text-[15px]";
  return (
    <div data-testid="track-pharmacy" className="flex flex-col gap-2 border-t border-(--c-ov)/[0.07] pt-4 text-start">
      <div className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-(--c-656d76)">{t("Medicines")}</div>
      <div className="rounded-lg border border-(--c-7ea9d1)/25 bg-(--c-7ea9d1)/10 px-3.5 py-2.5">
        <div className="text-[15px] font-medium text-(--c-c9dcf0)">{t(labelKey)}</div>
        {lang !== "en" && <div className="text-[13px] text-(--c-98bde0)">{labelKey}</div>}
        {pharmacy.amount_due !== null && pharmacy.amount_due > 0 && (
          <div className="mt-1 text-[13px] text-(--c-c9d1d9)">To pay: ₹{pharmacy.amount_due.toFixed(2)}</div>
        )}
      </div>
      {pharmacy.status === "PENDING" && !open && (
        <button
          type="button"
          data-testid="btn-request-delivery"
          onClick={() => setOpen(true)}
          className="cursor-pointer rounded-lg border border-(--c-ov)/[0.12] bg-transparent px-3.5 py-2.5 text-[14px] text-(--c-e6edf3) hover:border-(--c-4ca3a8)"
        >
          {pharmacy.delivery_requested ? t("Change delivery address") : t("Deliver my medicines home")}
        </button>
      )}
      {open && (
        <form onSubmit={submit} className="grid grid-cols-1 gap-2">
          {(
            [
              ["house_flat", "House no. *"],
              ["street_area", "Street / area *"],
              ["landmark", "Landmark"],
              ["city", "City *"],
              ["pin_code", "PIN code *"],
              ["receiver_phone", "Mobile number *"],
            ] as Array<[keyof DeliveryAddressInput, string]>
          ).map(([k, l]) => (
            <input
              key={k}
              aria-label={t(l)}
              placeholder={t(l)}
              required={l.endsWith("*")}
              inputMode={k === "pin_code" || k === "receiver_phone" ? "numeric" : undefined}
              className={input}
              value={a[k]}
              onChange={(e) => setA({ ...a, [k]: e.target.value })}
            />
          ))}
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="flex-1 cursor-pointer rounded-lg border-0 bg-(--c-4ca3a8) px-3 py-2.5 font-semibold text-(--c-081315)">
              {busy ? "…" : t("Send")}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="cursor-pointer rounded-lg border border-(--c-ov)/[0.12] bg-transparent px-3 py-2.5 text-(--c-c9d1d9)">
              {t("Cancel")}
            </button>
          </div>
          <p className="text-[12px] text-(--c-656d76)">{t("Your address is only seen by the hospital pharmacy and deleted after 30 days.")}</p>
        </form>
      )}
      {msg && <p className={`text-[13px] ${msg.ok ? "text-(--c-5ac48d)" : "text-(--c-f09090)"}`}>{msg.text}</p>}
    </div>
  );
}
