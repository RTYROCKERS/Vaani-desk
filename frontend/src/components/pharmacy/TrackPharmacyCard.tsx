import { useState } from "react";
import { api } from "../../services/api";
import type { DeliveryAddressInput, TrackPharmacy } from "../../types/api";
import { errText } from "../../utils/format";

/** Medicine status on the patient's tracker + "deliver my medicines home". Shows status only — never medicines. */
export function TrackPharmacyCard({ slug, pharmacy, onChange }: { slug: string; pharmacy: TrackPharmacy; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [a, setA] = useState<DeliveryAddressInput>({ house_flat: "", street_area: "", landmark: "", city: "", pin_code: "", receiver_phone: "" });

  const label =
    pharmacy.status === "SUPPLIED"
      ? { hi: "दवाइयाँ दे दी गईं", en: "Medicines supplied" }
      : pharmacy.status === "OUT_FOR_DELIVERY"
        ? { hi: "दवाइयाँ घर भेजी जा रही हैं", en: "Out for home delivery" }
        : pharmacy.delivery_requested
          ? { hi: "घर पर डिलीवरी का अनुरोध मिला", en: "Home delivery requested — pharmacist will confirm" }
          : { hi: "दवा काउंटर पर पर्ची तैयार है", en: "Prescription ready at the medicine counter" };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(a.pin_code)) return setMsg({ ok: false, text: "PIN code must be 6 digits" });
    setBusy(true);
    try {
      await api(`/api/pharmacy/track/${slug}/request-delivery`, { method: "POST", json: a });
      setMsg({ ok: true, text: "पता मिल गया। फार्मासिस्ट पुष्टि करेंगे · Address received." });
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
    <div data-testid="track-pharmacy" className="flex flex-col gap-2 border-t border-white/[0.07] pt-4 text-left">
      <div className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-[#656d76]">दवाइयाँ · Medicines</div>
      <div className="rounded-lg border border-[#7ea9d1]/25 bg-[#7ea9d1]/10 px-3.5 py-2.5">
        <div className="text-[15px] font-medium text-[#c9dcf0]">{label.hi}</div>
        <div className="text-[13px] text-[#98bde0]">{label.en}</div>
        {pharmacy.amount_due !== null && pharmacy.amount_due > 0 && (
          <div className="mt-1 text-[13px] text-[#c9d1d9]">To pay: ₹{pharmacy.amount_due.toFixed(2)}</div>
        )}
      </div>
      {pharmacy.status === "PENDING" && !open && (
        <button
          type="button"
          data-testid="btn-request-delivery"
          onClick={() => setOpen(true)}
          className="cursor-pointer rounded-lg border border-white/[0.12] bg-transparent px-3.5 py-2.5 text-[14px] text-[#e6edf3] hover:border-[#4ca3a8]"
        >
          {pharmacy.delivery_requested ? "पता बदलें · Change delivery address" : "दवाइयाँ घर मंगाएँ · Deliver my medicines home"}
        </button>
      )}
      {open && (
        <form onSubmit={submit} className="grid grid-cols-1 gap-2">
          {(
            [
              ["house_flat", "मकान / House no. *"],
              ["street_area", "गली / Area *"],
              ["landmark", "पास में / Landmark"],
              ["city", "शहर / City *"],
              ["pin_code", "PIN code *"],
              ["receiver_phone", "मोबाइल / Phone *"],
            ] as Array<[keyof DeliveryAddressInput, string]>
          ).map(([k, l]) => (
            <input
              key={k}
              aria-label={l}
              placeholder={l}
              required={l.endsWith("*")}
              inputMode={k === "pin_code" || k === "receiver_phone" ? "numeric" : undefined}
              className={input}
              value={a[k]}
              onChange={(e) => setA({ ...a, [k]: e.target.value })}
            />
          ))}
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="flex-1 cursor-pointer rounded-lg border-0 bg-[#4ca3a8] px-3 py-2.5 font-semibold text-[#081315]">
              {busy ? "…" : "भेजें · Send"}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="cursor-pointer rounded-lg border border-white/[0.12] bg-transparent px-3 py-2.5 text-[#c9d1d9]">
              Cancel
            </button>
          </div>
          <p className="text-[12px] text-[#656d76]">Your address is only seen by the hospital pharmacy and deleted after 30 days.</p>
        </form>
      )}
      {msg && <p className={`text-[13px] ${msg.ok ? "text-[#5ac48d]" : "text-[#f09090]"}`}>{msg.text}</p>}
    </div>
  );
}
