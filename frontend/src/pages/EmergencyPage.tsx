import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../components/common/Button";
import { PageShell } from "../components/layout/PageShell";
import { usePageMeta } from "../hooks/useBodyClass";
import { api, loadConfig } from "../services/api";
import type { PublicConfig } from "../types/api";
import { errText } from "../utils/format";

interface CreatedCase {
  id: number;
  case_ref: string;
  status: string;
  created_at: string;
  dispatch_phone: string;
}

export default function EmergencyPage() {
  usePageMeta("Emergency Dial & Ambulance Request", undefined, "en");
  const [params] = useSearchParams();
  const tokenSlug = params.get("token") || "";
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<CreatedCase | null>(null);

  useEffect(() => { void loadConfig().then(setConfig).catch((e) => setError(errText(e))); }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(""); setBusy(true);
    try {
      const result = await api<CreatedCase>("/api/emergency/cases", {
        method: "POST",
        json: { patient_name: name || null, phone: phone || null, pickup_address: address, token_slug: tokenSlug || null },
      });
      setCreated(result);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const tel = (created?.dispatch_phone || config?.emergency_dispatch_phone || "108").replace(/[^0-9+]/g, "");
  const input = "vaani-input min-h-11 w-full text-[15px]";
  const panel = "rounded-2xl border border-white/[0.08] bg-[#161b22] p-5 sm:p-7";

  return (
    <PageShell title="Emergency assistance" showHome={false}>
      <main className="mx-auto max-w-[680px] space-y-5 px-4 py-7 sm:py-10">
        <section className={`${panel} border-t-4 border-t-[#e05d5d]`} aria-labelledby="emergency-title">
          <div className="mb-5 rounded-xl border border-[#e05d5d]/30 bg-[#a62020]/20 p-4" role="alert">
            <h1 id="emergency-title" className="m-0 text-[23px] font-bold text-white">Emergency help</h1>
            <p className="mt-1 text-[14px] text-[#ffd4d4]">If someone is in immediate danger, call 108 now. This form alerts the hospital team and does not replace emergency services.</p>
          </div>

          {created ? (
            <div className="space-y-4" role="status" aria-live="polite">
              <div className="rounded-xl border border-[#46b980]/30 bg-[#46b980]/10 p-4">
                <p className="font-semibold text-[#8fd3ae]">Emergency case created · {created.case_ref}</p>
                <p className="text-[13px] text-[#c9d1d9]">Hospital staff have been alerted. Keep this page open or call dispatch now.</p>
              </div>
              <a href={`tel:${tel}`} data-testid="emergency-call-dispatch" className="flex min-h-16 items-center justify-center rounded-xl border border-[#e05d5d] bg-[#a62020] px-5 text-[18px] font-bold text-white no-underline hover:bg-[#be2626]">
                Call emergency dispatch · {tel}
              </a>
              <button type="button" className="text-[13px] text-[#8b949e] underline" onClick={() => { setCreated(null); setAddress(""); }}>Create another emergency case</button>
            </div>
          ) : (
            <form onSubmit={(e) => void submit(e)} className="space-y-4">
              {tokenSlug && <p className="rounded-lg border border-[#7ea9d1]/25 bg-[#7ea9d1]/10 px-3 py-2 text-[13px] text-[#b5d3ec]">Your patient token will be linked to this emergency request.</p>}
              <label className="block space-y-1.5 text-[13px] font-medium text-[#c9d1d9]">Patient name <span className="text-[#8b949e]">(leave blank to use token profile)</span>
                <input className={input} autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} required={!tokenSlug} />
              </label>
              <label className="block space-y-1.5 text-[13px] font-medium text-[#c9d1d9]">Contact phone <span className="text-[#8b949e]">(leave blank to use token profile)</span>
                <input className={input} type="tel" inputMode="tel" autoComplete="tel" maxLength={20} value={phone} onChange={(e) => setPhone(e.target.value)} required={!tokenSlug} />
              </label>
              <label className="block space-y-1.5 text-[13px] font-medium text-[#c9d1d9]">Exact pickup / emergency address
                <textarea className="vaani-input min-h-24 w-full resize-y text-[15px]" autoComplete="street-address" maxLength={500} value={address} onChange={(e) => setAddress(e.target.value)} required minLength={5} />
              </label>
              {error && <p className="rounded-lg border border-[#e05d5d]/35 bg-[#e05d5d]/10 px-3 py-2 text-[13px] text-[#f09090]" role="alert">{error}</p>}
              <Button type="submit" variant="danger" size="huge" className="w-full" disabled={busy} data-testid="emergency-submit">
                {busy ? "Creating emergency case…" : "Create case & call for help"}
              </Button>
              <p className="text-center text-[12px] text-[#656d76]">The hospital dispatch team receives the case immediately. You will get a call button after the case is saved.</p>
            </form>
          )}
        </section>
      </main>
    </PageShell>
  );
}
