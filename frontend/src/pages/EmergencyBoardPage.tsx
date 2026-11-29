import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../components/common/Button";
import { PageShell } from "../components/layout/PageShell";
import { VoiceCommand } from "../components/voice/VoiceCommand";
import { ETA_CHOICES, TRIP_ACTION, TRIP_LABEL } from "../constants/emergency";
import { useToast } from "../context/ToastContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useWebSocket } from "../hooks/useWebSocket";
import { useT } from "../i18n";
import { api } from "../services/api";
import { alarm, audioCtx } from "../services/audio";
import { TRIP_STEPS, type EmergencyCard, type EmergencyResources, type VoiceResult } from "../types/api";
import { errText } from "../utils/format";

/** /emergency-board — the emergency desk. Newest call on top with a loud, repeating alert until someone
 *  acknowledges it. Per case only: ambulance (+ETA), trip status, room, on-call doctor, resolve. Resources live in
 *  a small Setup drawer. */
export default function EmergencyBoardPage() {
  const t = useT();
  usePageMeta("Emergency desk");
  const toast = useToast();
  const [cases, setCases] = useState<EmergencyCard[]>([]);
  const [res, setRes] = useState<EmergencyResources | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(() => audioCtx()?.state === "running");
  const [eta, setEta] = useState<Record<number, number>>({});
  const [busy, setBusy] = useState(false);
  const [unit, setUnit] = useState("");
  const [room, setRoom] = useState({ code: "", type: "WARD" });

  const load = useCallback(async () => {
    try {
      const [c, r] = await Promise.all([
        api<{ cases: EmergencyCard[] }>("/api/emergency/cases"),
        api<EmergencyResources>("/api/emergency/resources"),
      ]);
      setCases(c.cases);
      setRes(r);
    } catch (e) {
      if ((e as { status?: number }).status !== 401) toast(errText(e), "bad");
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);
  useWebSocket("emergency", { onEvent: (e) => e.type === "emergency_case_update" && void load() });

  // loud, repeating alert while any case is unacknowledged
  const unacked = cases.some((c) => !c.acknowledged_at);
  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;
  useEffect(() => {
    if (!unacked) return;
    const ring = () => soundRef.current && alarm(4);
    ring();
    const id = window.setInterval(ring, 3000);
    return () => window.clearInterval(id);
  }, [unacked]);

  const act = async (path: string, method: "POST" | "PUT", json?: unknown, rethrow = false) => {
    setBusy(true);
    try {
      await api(path, { method, json });
      await load();
    } catch (e) {
      toast(errText(e), "bad");
      if (rethrow) throw e;
    } finally {
      setBusy(false);
    }
  };

  // voice acts on the newest active case (the top card)
  const onVoice = async (r: VoiceResult) => {
    const c = cases[0];
    if (!c) return { key: "No active emergencies." };
    const base = `/api/emergency/cases/${c.id}`;
    const p = r.params as { trip_status?: string; eta_minutes?: number };
    if (r.intent === "assign_ambulance") await act(`${base}/ambulance`, "POST", { eta_minutes: p.eta_minutes ?? eta[c.id] ?? 10 }, true);
    else if (r.intent === "on_the_way" || r.intent === "arrived" || r.intent === "set_eta") {
      if (!c.ambulance_id) await act(`${base}/ambulance`, "POST", { eta_minutes: p.eta_minutes ?? 10 }, true);
      await act(`${base}/trip`, "PUT", { trip_status: p.trip_status, eta_minutes: p.eta_minutes }, true);
    } else if (r.intent === "resolve") await act(`${base}/resolve`, "POST", undefined, true);
    return undefined;
  };

  const nextStep = (c: EmergencyCard) => {
    const i = c.trip_status ? TRIP_STEPS.indexOf(c.trip_status) : -1;
    return i >= 0 && i < TRIP_STEPS.length - 1 ? TRIP_STEPS[i + 1] : null;
  };
  const freeAmb = res?.ambulances.filter((a) => a.status === "AVAILABLE").length ?? 0;
  const freeRooms = res?.rooms.filter((r) => r.status === "AVAILABLE").length ?? 0;
  const freeDocs = res?.doctors.filter((d) => d.status === "AVAILABLE").length ?? 0;

  return (
    <PageShell title="Emergency desk" actions={<VoiceCommand page="emergency-board" onIntent={onVoice} />}>
      <main className="mx-auto flex w-full max-w-[1100px] flex-col gap-4 px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2 text-[14px] text-(--c-8b949e)">
          <span data-testid="free-counts">
            🚑 {t("{n} free", { n: freeAmb })} · 🛏 {t("{n} free", { n: freeRooms })} · 🩺 {t("{n} on call free", { n: freeDocs })}
          </span>
          <div className="flex-1" />
          {!soundOn && (
            <Button variant="warn" data-testid="em-sound" onClick={() => { alarm(1); setSoundOn(true); }}>
              🔔 {t("Turn on alert sound")}
            </Button>
          )}
          <Button variant="ghost" data-testid="em-setup" onClick={() => setSetupOpen((v) => !v)}>
            ⚙ {t("Setup")}
          </Button>
        </div>

        {setupOpen && res && (
          <section data-testid="em-setup-drawer" className="grid grid-cols-1 gap-4 rounded-xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-4 md:grid-cols-3">
            <div className="flex flex-col gap-2">
              <h2 className="text-[14px] font-semibold text-(--c-e6edf3)">{t("Ambulances")}</h2>
              {res.ambulances.map((a) => (
                <span key={a.id} className="text-[13px] text-(--c-c9d1d9)"><span dir="ltr" className="font-mono">{a.unit_code}</span> · {t(a.status === "AVAILABLE" ? "free" : "busy")}</span>
              ))}
              <div className="flex gap-2">
                <input aria-label={t("Unit code")} placeholder="AMB-04" className="vaani-input h-10" value={unit} onChange={(e) => setUnit(e.target.value)} />
                <Button disabled={!unit.trim()} onClick={() => void act("/api/emergency/resources/ambulances", "POST", { unit_code: unit.trim() }).then(() => setUnit(""))}>
                  {t("Add")}
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <h2 className="text-[14px] font-semibold text-(--c-e6edf3)">{t("Rooms")}</h2>
              {res.rooms.map((r) => (
                <span key={r.id} className="text-[13px] text-(--c-c9d1d9)"><span dir="ltr" className="font-mono">{r.room_code}</span> · {r.room_type} · {t(r.status === "AVAILABLE" ? "free" : "busy")}</span>
              ))}
              <div className="flex gap-2">
                <input aria-label={t("Room")} placeholder="ER-3" className="vaani-input h-10" value={room.code} onChange={(e) => setRoom({ ...room, code: e.target.value })} />
                <select aria-label={t("Room type")} className="vaani-input h-10 !w-auto" value={room.type} onChange={(e) => setRoom({ ...room, type: e.target.value })}>
                  <option value="WARD">{t("Ward")}</option>
                  <option value="ICU">ICU</option>
                </select>
                <Button disabled={!room.code.trim()} onClick={() => void act("/api/emergency/resources/rooms", "POST", { room_code: room.code.trim(), room_type: room.type }).then(() => setRoom({ code: "", type: "WARD" }))}>
                  {t("Add")}
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <h2 className="text-[14px] font-semibold text-(--c-e6edf3)">{t("On-call doctors")}</h2>
              {res.doctors.length === 0 && <span className="text-[13px] text-(--c-8b949e)">{t("Nobody is on call. The admin marks doctors on call under Admin → People.")}</span>}
              {res.doctors.map((d) => (
                <span key={d.id} className="text-[13px] text-(--c-c9d1d9)"><span dir="ltr" className="font-mono">{d.user_code}</span> {d.name} · {d.opd_code} · {t(d.status === "AVAILABLE" ? "free" : "busy")}</span>
              ))}
            </div>
          </section>
        )}

        {cases.length === 0 && (
          <p data-testid="em-empty" className="rounded-xl border border-dashed border-(--c-ov)/[0.14] px-4 py-10 text-center text-[16px] text-(--c-8b949e)">
            {t("No active emergencies. New ambulance requests appear here with a loud alert.")}
          </p>
        )}

        {cases.map((c, idx) => {
          const next = nextStep(c);
          const chosenEta = eta[c.id] ?? c.eta_minutes ?? 10;
          return (
            <article
              key={c.id}
              data-testid={`em-case-${c.case_ref}`}
              className={`flex flex-col gap-3 rounded-2xl border p-4 sm:p-5 ${
                !c.acknowledged_at
                  ? "border-(--c-e05d5d) bg-(--c-e05d5d)/[0.12]"
                  : idx === 0
                    ? "border-(--c-ov)/[0.16] bg-(--c-161b22)"
                    : "border-(--c-ov)/[0.08] bg-(--c-161b22)"
              }`}
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span dir="ltr" className="font-mono text-[15px] font-bold text-(--c-e6edf3)">{c.case_ref}</span>
                <span className="text-[17px] font-semibold text-(--c-e6edf3)">{c.patient_name}</span>
                <a href={`tel:${c.phone}`} dir="ltr" className="font-mono text-[15px] text-(--c-5bb3b8)">{c.phone}</a>
                <span className="text-[13px] text-(--c-8b949e)">{c.created_at.slice(11, 16)}</span>
                <div className="flex-1" />
                <span data-testid={`em-wa-${c.case_ref}`} className="text-[12px] text-(--c-8b949e)">
                  WhatsApp: {t({ SENT: "sent", FAILED: "failed", QUEUED: "sending", NOT_CONFIGURED: "not set up — tell the family on the phone" }[c.whatsapp_status] || c.whatsapp_status)}
                </span>
              </div>
              <p className="whitespace-pre-wrap text-[15px] text-(--c-c9d1d9)">
                📍 {c.pickup_address.split(/(https:\/\/maps\.google\.com\/\?q=[0-9.,-]+)/).map((part, i) =>
                  part.startsWith("https://maps.google.com") ? (
                    <a key={i} href={part} target="_blank" rel="noreferrer" className="text-(--c-5bb3b8)">{t("Open map")}</a>
                  ) : (
                    <span key={i}>{part}</span>
                  )
                )}
              </p>

              {!c.acknowledged_at && (
                <Button variant="danger" size="huge" data-testid={`em-ack-${c.case_ref}`} disabled={busy}
                  onClick={() => void act(`/api/emergency/cases/${c.id}/ack`, "POST")}>
                  {t("I'm on it — stop the alarm")}
                </Button>
              )}

              {/* 1. ambulance + ETA */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-full text-[13px] font-medium text-(--c-8b949e) sm:w-auto">
                  🚑 {c.ambulance_code ? (
                    <span data-testid={`em-trip-${c.case_ref}`}><span dir="ltr" className="font-mono text-(--c-e6edf3)">{c.ambulance_code}</span> · {t(TRIP_LABEL[c.trip_status || "REQUESTED"])}</span>
                  ) : t("No ambulance yet")}
                </span>
                {c.trip_status !== "AT_HOSPITAL" && ETA_CHOICES.map((m) => (
                  <button key={m} type="button" data-testid={`em-eta-${c.case_ref}-${m}`} aria-pressed={chosenEta === m}
                    disabled={busy}
                    onClick={() => {
                      setEta({ ...eta, [c.id]: m });
                      if (c.ambulance_id) void act(`/api/emergency/cases/${c.id}/trip`, "PUT", { eta_minutes: m });
                    }}
                    className={`h-10 min-w-14 cursor-pointer rounded-lg border px-3 text-[14px] font-semibold ${
                      (c.ambulance_id ? c.eta_minutes === m : chosenEta === m)
                        ? "border-(--c-e5bc69) bg-(--c-d8a648)/20 text-(--c-e5bc69)"
                        : "border-(--c-ov)/[0.12] bg-transparent text-(--c-c9d1d9)"
                    }`}>
                    {t("{n} min", { n: m })}
                  </button>
                ))}
                {!c.ambulance_id ? (
                  <Button variant="primary" size="big" data-testid={`em-assign-${c.case_ref}`} disabled={busy}
                    onClick={() => void act(`/api/emergency/cases/${c.id}/ambulance`, "POST", { eta_minutes: chosenEta })}>
                    {t("Send ambulance")}
                  </Button>
                ) : next ? (
                  <Button variant="primary" size="big" data-testid={`em-next-${c.case_ref}`} disabled={busy}
                    onClick={() => void act(`/api/emergency/cases/${c.id}/trip`, "PUT", { trip_status: next })}>
                    {t(TRIP_ACTION[next])} →
                  </Button>
                ) : null}
              </div>

              {/* 2. room · 3. doctor · resolve */}
              <div className="flex flex-wrap items-center gap-2 border-t border-(--c-ov)/[0.07] pt-3">
                {c.room_code ? (
                  <span className="text-[14px] text-(--c-8fd3ae)">🛏 <span dir="ltr" className="font-mono">{c.room_code}</span> · {t(c.room_status === "RESERVED" ? "Reserved" : "Being prepared")}</span>
                ) : (
                  <Button data-testid={`em-room-${c.case_ref}`} disabled={busy}
                    onClick={() => void act(`/api/emergency/cases/${c.id}/room`, "PUT", { status: "PREPARING" })}>
                    🛏 {t("Reserve room")}
                  </Button>
                )}
                {c.doctor_name ? (
                  <span className="text-[14px] text-(--c-8fd3ae)">🩺 {c.doctor_name} <span dir="ltr" className="font-mono">({c.doctor_code})</span></span>
                ) : (
                  <Button data-testid={`em-doctor-${c.case_ref}`} disabled={busy}
                    onClick={() => void act(`/api/emergency/cases/${c.id}/doctor`, "PUT", {})}>
                    🩺 {t("Call on-call doctor")}
                  </Button>
                )}
                <div className="flex-1" />
                <Button variant="ghost" data-testid={`em-resolve-${c.case_ref}`} disabled={busy}
                  onClick={() => {
                    if (window.confirm(t("Close this emergency and free the ambulance, room and doctor?"))) {
                      void act(`/api/emergency/cases/${c.id}/resolve`, "POST");
                    }
                  }}>
                  ✓ {t("Resolve")}
                </Button>
              </div>
            </article>
          );
        })}
      </main>
    </PageShell>
  );
}
