import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { Call108Bar } from "../components/emergency/Call108";
import { PageShell } from "../components/layout/PageShell";
import { TRIP_LABEL } from "../constants/emergency";
import { usePageMeta } from "../hooks/useBodyClass";
import { useWebSocket } from "../hooks/useWebSocket";
import { useI18n } from "../i18n";
import { api } from "../services/api";
import { unlockAudio } from "../services/audio";
import { TRIP_STEPS, type EmergencyPublic, type TripStatus } from "../types/api";
import { say } from "../utils/say";

/** /emergency/case/:slug — public live status of an ambulance request. Big step tracker + ETA, updates live and
 *  speaks each change aloud in the page language. Shows no names, phone numbers or address. */
export default function EmergencyCasePage() {
  const { t, lang } = useI18n();
  usePageMeta("Ambulance status");
  const { slug = "" } = useParams();
  const [data, setData] = useState<EmergencyPublic | null>(null);
  const [missing, setMissing] = useState(false);
  const lastSpoken = useRef("");

  const sentence = useCallback(
    (d: EmergencyPublic) => {
      const parts = [t(TRIP_LABEL[d.trip_status || "REQUESTED"])];
      if (d.eta_minutes !== null && d.trip_status !== "AT_HOSPITAL") parts.push(t("About {n} minutes", { n: d.eta_minutes }));
      if (d.room_ready) parts.push(t("A room is being made ready."));
      if (d.doctor_assigned) parts.push(t("A doctor is waiting for you."));
      return parts.join(". ");
    },
    [t]
  );

  const load = useCallback(async () => {
    try {
      const d = await api<EmergencyPublic>(`/api/emergency/case/${slug}`);
      setData(d);
      const line = sentence(d);
      if (lastSpoken.current && line !== lastSpoken.current) void say(line, lang);
      lastSpoken.current = line;
    } catch (e) {
      if ((e as { status?: number }).status === 404) setMissing(true);
    }
  }, [slug, sentence, lang]);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 20000); // fallback if the live socket drops
    return () => window.clearInterval(id);
  }, [load]);

  useWebSocket("track", { onEvent: (e) => e.type === "emergency_status" && void load() });

  const current = data?.trip_status ? TRIP_STEPS.indexOf(data.trip_status) : -1;
  const steps: Array<TripStatus | "REQUESTED"> = ["REQUESTED", ...TRIP_STEPS];

  return (
    <PageShell title="Ambulance status">
      <main className="mx-auto flex w-full max-w-[560px] flex-col gap-4 px-4 pb-10">
        <Call108Bar tel={data?.dispatch_phone || "108"} />
        {missing && (
          <p className="rounded-xl border border-(--c-ov)/[0.1] px-4 py-6 text-center text-[17px] text-(--c-c9d1d9)">
            {t("This ambulance request was not found. Call 108 if you still need help.")}
          </p>
        )}
        {data && (
          <section data-testid="em-status" data-trip={data.trip_status || "REQUESTED"}
            className="flex flex-col gap-4 rounded-2xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h1 className="text-[22px] font-semibold text-(--c-e6edf3)">{t("Your ambulance")}</h1>
              <span dir="ltr" className="font-mono text-[14px] text-(--c-8b949e)">{data.case_ref}</span>
            </div>

            {data.status === "RESOLVED" ? (
              <p className="text-[18px] text-(--c-8fd3ae)">{t("The hospital has closed this case.")}</p>
            ) : (
              <>
                <p data-testid="em-headline" aria-live="polite" className="text-[24px] font-bold leading-snug text-(--c-e6edf3)">
                  {t(TRIP_LABEL[data.trip_status || "REQUESTED"])}
                </p>
                {data.eta_minutes !== null && data.trip_status !== "AT_HOSPITAL" && (
                  <p data-testid="em-eta" className="text-[34px] font-bold tabular-nums text-(--c-e5bc69)">
                    {t("About {n} minutes", { n: data.eta_minutes })}
                  </p>
                )}
                {data.ambulance_code && (
                  <p className="text-[15px] text-(--c-8b949e)">
                    {t("Ambulance")} <span dir="ltr" className="font-mono text-(--c-e6edf3)">{data.ambulance_code}</span>
                  </p>
                )}
              </>
            )}

            <ol className="m-0 flex list-none flex-col gap-0 p-0">
              {steps.map((s, i) => {
                const done = i - 1 <= current;
                const now = i - 1 === current;
                return (
                  <li key={s} data-testid={`em-step-${s}`} data-done={done ? "1" : "0"} className="flex items-center gap-3 py-2">
                    <span
                      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-[14px] font-bold ${
                        now
                          ? "border-(--c-4ca3a8) bg-(--c-4ca3a8) text-(--c-081315)"
                          : done
                            ? "border-(--c-46b980) bg-(--c-46b980)/20 text-(--c-8fd3ae)"
                            : "border-(--c-ov)/[0.2] text-(--c-656d76)"
                      }`}
                    >
                      {done && !now ? "✓" : i + 1}
                    </span>
                    <span className={`text-[16px] ${now ? "font-semibold text-(--c-e6edf3)" : done ? "text-(--c-c9d1d9)" : "text-(--c-656d76)"}`}>
                      {t(TRIP_LABEL[s])}
                    </span>
                  </li>
                );
              })}
            </ol>

            <div className="grid grid-cols-2 gap-3 border-t border-(--c-ov)/[0.07] pt-4 text-[15px]">
              <div data-testid="em-room" className={data.room_ready ? "text-(--c-8fd3ae)" : "text-(--c-8b949e)"}>
                {data.room_ready ? `✓ ${t("Room getting ready")}` : t("Room: not yet")}
              </div>
              <div data-testid="em-doctor" className={data.doctor_assigned ? "text-(--c-8fd3ae)" : "text-(--c-8b949e)"}>
                {data.doctor_assigned ? `✓ ${t("Doctor assigned")}` : t("Doctor: not yet")}
              </div>
            </div>

            <button
              type="button"
              data-testid="em-speak"
              onClick={() => {
                unlockAudio();
                void say(sentence(data), lang);
              }}
              className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-(--c-ov)/[0.14] bg-(--c-12171e) text-[16px] text-(--c-e6edf3)"
            >
              🔊 {t("Read aloud")}
            </button>
            <p className="text-center text-[13px] text-(--c-656d76)">{t("This page updates by itself. Keep it open.")}</p>
          </section>
        )}
      </main>
    </PageShell>
  );
}
