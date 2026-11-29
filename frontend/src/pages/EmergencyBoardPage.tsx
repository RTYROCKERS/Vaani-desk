import { useCallback, useEffect, useState } from "react";
import { Button } from "../components/common/Button";
import { PageShell } from "../components/layout/PageShell";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useWebSocket } from "../hooks/useWebSocket";
import { api, loadConfig } from "../services/api";
import type { EmergencyCaseRecord, EmergencyResources } from "../types/api";
import { errText } from "../utils/format";

const EMPTY: EmergencyResources = { ambulances: [], rooms: [], doctors: [] };
const PANEL = "rounded-2xl border border-white/[0.08] bg-[#161b22] p-4 sm:p-5";
const INPUT = "vaani-input h-10 w-full text-[14px]";

export default function EmergencyBoardPage() {
  usePageMeta("Hospital Emergency Dispatch Board", undefined, "en");
  const { ensureStaff } = useAuth();
  const toast = useToast();
  const [ready, setReady] = useState(false);
  const [cases, setCases] = useState<EmergencyCaseRecord[]>([]);
  const [resources, setResources] = useState<EmergencyResources>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [ambulanceCode, setAmbulanceCode] = useState("");
  const [ambulanceEta, setAmbulanceEta] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [roomType, setRoomType] = useState<"ICU" | "WARD">("ICU");
  const [doctorName, setDoctorName] = useState("");
  const [doctorSpecialty, setDoctorSpecialty] = useState("");
  const [doctorPhone, setDoctorPhone] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [c, r] = await Promise.all([
        api<{ cases: EmergencyCaseRecord[] }>("/api/emergency/cases"),
        api<EmergencyResources>("/api/emergency/resources"),
      ]);
      setCases(c.cases); setResources(r); setError("");
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        await ensureStaff(await loadConfig());
        if (mounted) { setReady(true); await refresh(); }
      } catch (e) {
        if (mounted && (e as { message?: string })?.message !== "staff_locked") setError(errText(e));
      }
    })();
    return () => { mounted = false; };
  }, [ensureStaff, refresh]);

  useWebSocket(ready ? "admin" : null, { onEvent: (e) => { if (e.type === "emergency_case_update") void refresh(); } });
  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => void refresh(), 6000);
    return () => window.clearInterval(timer);
  }, [ready, refresh]);

  const action = async (path: string, method: "POST" | "PUT" = "POST", json?: unknown) => {
    setBusy(true);
    try { await api(path, { method, json }); await refresh(); toast("Emergency case updated", "ok"); }
    catch (e) { toast(errText(e), "bad"); }
    finally { setBusy(false); }
  };

  const addResource = async (e: React.FormEvent, path: string, body: unknown, clear: () => void) => {
    e.preventDefault(); setBusy(true);
    try { await api(path, { method: "POST", json: body }); clear(); await refresh(); toast("Resource added", "ok"); }
    catch (err) { toast(errText(err), "bad"); }
    finally { setBusy(false); }
  };

  const panelInput = (value: string, onChange: (v: string) => void, label: string, type = "text") => (
    <input aria-label={label} placeholder={label} className={INPUT} required value={value} type={type} onChange={(e) => onChange(e.target.value)} />
  );
  const whatsappStyle = (status: string) => status === "SENT" ? "text-[#8fd3ae]" : status === "FAILED" ? "text-[#f09090]" : "text-[#e5bc69]";

  return (
    <PageShell title="Emergency dispatch board">
      <main className="mx-auto max-w-[1320px] space-y-5 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h1 className="text-[23px] font-bold text-[#e6edf3]">Active emergency cases</h1><p className="text-[13px] text-[#8b949e]">Updates live over the staff event stream and refresh every six seconds.</p></div>
          <Button variant="ghost" onClick={() => void refresh()} disabled={busy}>Refresh now</Button>
        </div>
        {error && <p className="rounded-lg border border-[#e05d5d]/30 bg-[#e05d5d]/10 p-3 text-[13px] text-[#f09090]" role="alert">{error}</p>}

        {cases.length === 0 ? <section className={`${PANEL} text-[14px] text-[#8b949e]`}>No active emergency cases.</section> : (
          <section className="grid grid-cols-1 gap-4 xl:grid-cols-2" aria-live="polite">
            {cases.map((c) => (
              <article key={c.id} className={`${PANEL} space-y-4 border-l-4 border-l-[#e05d5d]`} data-testid={`emergency-case-${c.id}`}>
                <header className="flex flex-wrap items-start justify-between gap-3">
                  <div><div className="text-[11px] font-semibold uppercase tracking-wider text-[#f09090]">{c.case_ref} · {c.status}</div><h2 className="mt-1 text-[19px] font-bold text-[#e6edf3]">{c.patient_name}</h2><a href={`tel:${c.phone}`} className="text-[14px]">{c.phone}</a>{c.token_id && <div className="text-[12px] text-[#8b949e]">Linked token ID {c.token_id}</div>}</div>
                  <time className="text-[12px] text-[#8b949e]">{c.created_at}</time>
                </header>

                <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void action(`/api/emergency/cases/${c.id}/address`, "PUT", { pickup_address: String(f.get("address") || "") }); }}>
                  <label className="block text-[12px] font-semibold uppercase tracking-wide text-[#656d76]">Pickup / emergency address</label>
                  <div className="flex gap-2"><input name="address" aria-label="Pickup address" className={`${INPUT} flex-1`} defaultValue={c.pickup_address} required minLength={5} maxLength={500} /><Button type="submit" size="small" disabled={busy}>Update</Button></div>
                </form>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-white/[0.07] bg-[#12171e] p-3">
                    <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-[#656d76]">Ambulance</div>
                    <div className="min-h-10 text-[14px] font-semibold text-[#e6edf3]">{c.ambulance_code || "Not assigned"}</div>
                    <div className="text-[12px] text-[#8b949e]">{c.ambulance_status || ""}{c.ambulance_eta ? ` · ETA ${c.ambulance_eta}` : ""}</div>
                    {!c.ambulance_id && <Button className="mt-2 w-full" size="small" variant="danger" disabled={busy || !resources.ambulances.some((x) => x.status === "AVAILABLE")} onClick={() => void action(`/api/emergency/cases/${c.id}/ambulance`)}>Assign first available</Button>}
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#12171e] p-3">
                    <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-[#656d76]">Room / ICU</div>
                    <div className="min-h-10 text-[14px] font-semibold text-[#e6edf3]">{c.room_code || "Not assigned"}</div>
                    <div className="text-[12px] text-[#8b949e]">{c.room_type || ""}{c.room_status ? ` · ${c.room_status}` : ""}</div>
                    <select aria-label="Assign available room" className={`${INPUT} mt-2`} value="" onChange={(e) => { if (e.target.value) void action(`/api/emergency/cases/${c.id}/room`, "PUT", { room_id: Number(e.target.value), status: "PREPARING" }); }}>
                      <option value="">{c.room_id ? "Change room…" : "Select room…"}</option>{resources.rooms.filter((x) => x.status === "AVAILABLE" || x.id === c.room_id).map((r) => <option key={r.id} value={r.id}>{r.room_code} · {r.room_type}</option>)}
                    </select>
                    {c.room_id && <Button className="mt-2 w-full" size="small" variant="ghost" disabled={busy} onClick={() => void action(`/api/emergency/cases/${c.id}/room`, "PUT", { room_id: c.room_id, status: "RESERVED" })}>Mark reserved</Button>}
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#12171e] p-3">
                    <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-[#656d76]">On-call doctor</div>
                    <div className="min-h-10 text-[14px] font-semibold text-[#e6edf3]">{c.doctor_name || "Not assigned"}</div>
                    <div className="text-[12px] text-[#8b949e]">{c.doctor_specialty || ""}{c.doctor_phone ? ` · ${c.doctor_phone}` : ""}</div>
                    <select aria-label="Assign available doctor" className={`${INPUT} mt-2`} value="" onChange={(e) => { if (e.target.value) void action(`/api/emergency/cases/${c.id}/doctor`, "PUT", { doctor_id: Number(e.target.value) }); }}>
                      <option value="">{c.doctor_id ? "Change doctor…" : "Select doctor…"}</option>{resources.doctors.filter((x) => x.status === "AVAILABLE" || x.id === c.doctor_id).map((d) => <option key={d.id} value={d.id}>{d.name} · {d.specialty}</option>)}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-[#12171e] px-3 py-2.5">
                  <div><span className="text-[12px] text-[#8b949e]">WhatsApp · </span><strong className={`text-[13px] ${whatsappStyle(c.whatsapp_status)}`}>{c.whatsapp_status}</strong>{c.whatsapp_error && <div className="max-w-[500px] text-[12px] text-[#f09090]">{c.whatsapp_error}</div>}</div>
                  <Button size="small" variant="ghost" disabled={busy || (!c.ambulance_id && !c.room_id && !c.doctor_id)} onClick={() => void action(`/api/emergency/cases/${c.id}/whatsapp/retry`)}>Retry / send update</Button>
                </div>
                <div className="flex justify-end border-t border-white/[0.06] pt-3">
                  <Button variant="danger" size="small" disabled={busy} onClick={() => { if (window.confirm(`Resolve and close emergency ${c.case_ref}? Assigned ambulance, room, and doctor will be released.`)) void action(`/api/emergency/cases/${c.id}/resolve`); }}>Resolve &amp; close case</Button>
                </div>
              </article>
            ))}
          </section>
        )}

        <section className={`${PANEL} space-y-4`}>
          <div><h2 className="text-[17px] font-semibold text-[#e6edf3]">Available resources</h2><p className="text-[12px] text-[#8b949e]">Register the current fleet, beds, and on-call clinicians. Active assignments lock resources until case closure.</p></div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <form className="space-y-2 rounded-xl border border-white/[0.07] bg-[#12171e] p-3" onSubmit={(e) => void addResource(e, "/api/emergency/resources/ambulances", { unit_code: ambulanceCode, eta: ambulanceEta }, () => { setAmbulanceCode(""); setAmbulanceEta(""); })}>
              <h3 className="text-[14px] font-semibold">Ambulance fleet</h3>{panelInput(ambulanceCode, setAmbulanceCode, "Unit ID / number")}{panelInput(ambulanceEta, setAmbulanceEta, "Typical ETA")}
              <div className="text-[12px] text-[#8b949e]">{resources.ambulances.map((x) => `${x.unit_code} · ${x.status}${x.eta ? ` · ${x.eta}` : ""}`).join("  |  ") || "No units registered"}</div><Button type="submit" size="small" disabled={busy}>Add ambulance</Button>
            </form>
            <form className="space-y-2 rounded-xl border border-white/[0.07] bg-[#12171e] p-3" onSubmit={(e) => void addResource(e, "/api/emergency/resources/rooms", { room_code: roomCode, room_type: roomType }, () => setRoomCode(""))}>
              <h3 className="text-[14px] font-semibold">Beds / rooms</h3>{panelInput(roomCode, setRoomCode, "Room / ICU number")}
              <select aria-label="Room type" className={INPUT} value={roomType} onChange={(e) => setRoomType(e.target.value as "ICU" | "WARD")}><option value="ICU">ICU</option><option value="WARD">Ward / bed</option></select>
              <div className="text-[12px] text-[#8b949e]">{resources.rooms.map((x) => `${x.room_code} · ${x.room_type} · ${x.status}`).join("  |  ") || "No rooms registered"}</div><Button type="submit" size="small" disabled={busy}>Add room</Button>
            </form>
            <form className="space-y-2 rounded-xl border border-white/[0.07] bg-[#12171e] p-3" onSubmit={(e) => void addResource(e, "/api/emergency/resources/doctors", { name: doctorName, specialty: doctorSpecialty, phone: doctorPhone }, () => { setDoctorName(""); setDoctorSpecialty(""); setDoctorPhone(""); })}>
              <h3 className="text-[14px] font-semibold">On-call specialists</h3>{panelInput(doctorName, setDoctorName, "Doctor name")}{panelInput(doctorSpecialty, setDoctorSpecialty, "Specialty / department")}{panelInput(doctorPhone, setDoctorPhone, "Contact number", "tel")}
              <div className="text-[12px] text-[#8b949e]">{resources.doctors.map((x) => `${x.name} · ${x.specialty} · ${x.status}`).join("  |  ") || "No doctors registered"}</div><Button type="submit" size="small" disabled={busy}>Add on-call doctor</Button>
            </form>
          </div>
        </section>
      </main>
    </PageShell>
  );
}
