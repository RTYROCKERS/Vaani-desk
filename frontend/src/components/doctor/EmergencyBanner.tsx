import { useCallback, useEffect, useRef, useState } from "react";
import { TRIP_LABEL } from "../../constants/emergency";
import { useT } from "../../i18n";
import { api } from "../../services/api";
import { alarm } from "../../services/audio";
import type { DoctorEmergency } from "../../types/api";

/** Red banner on the on-call doctor's console for each ambulance case assigned to them (+ an alert sound when a
 *  new one arrives). `signal` changes whenever an emergency_case_update event arrives. */
export function EmergencyBanner({ signal }: { signal: number }) {
  const t = useT();
  const [cases, setCases] = useState<DoctorEmergency[]>([]);
  const seen = useRef<Set<number> | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ cases: DoctorEmergency[] }>("/api/doctor/me/emergencies");
      setCases(r.cases);
      const ids = new Set(r.cases.map((c) => c.id));
      if (seen.current && r.cases.some((c) => !seen.current?.has(c.id))) alarm(6);
      seen.current = ids;
    } catch {
      /* the console keeps working without the banner */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, signal]);

  if (!cases.length) return null;
  return (
    <section data-testid="doctor-emergency" role="alert" className="flex flex-col gap-2">
      {cases.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-(--c-a62020) px-4 py-3 text-(--c-fff2f2)">
          <span className="text-[17px] font-bold">🚑 {t("Emergency coming in")} · <span dir="ltr" className="font-mono">{c.case_ref}</span></span>
          <span className="text-[15px]">{t(TRIP_LABEL[c.trip_status || "REQUESTED"])}</span>
          {c.eta_minutes !== null && <span className="text-[15px] font-semibold">{t("About {n} minutes", { n: c.eta_minutes })}</span>}
          {c.room_code && <span className="text-[15px]">🛏 <span dir="ltr" className="font-mono">{c.room_code}</span></span>}
          <span className="w-full text-[14px] opacity-90">📍 {c.pickup_address}</span>
        </div>
      ))}
    </section>
  );
}
