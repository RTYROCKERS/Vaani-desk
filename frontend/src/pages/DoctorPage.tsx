import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Badge } from "../components/common/Badge";
import { Button } from "../components/common/Button";
import { KvChip } from "../components/common/KvChip";
import { SvgIcon } from "../components/common/SvgIcon";
import { EmergencyBanner } from "../components/doctor/EmergencyBanner";
import { ReferModal } from "../components/doctor/ReferModal";
import { PrescriptionEditor } from "../components/pharmacy/PrescriptionEditor";
import { PageShell } from "../components/layout/PageShell";
import { VoiceCommand } from "../components/voice/VoiceCommand";
import { OPD_COLORS } from "../constants/opd";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useDebouncedCallback } from "../hooks/useDebouncedCallback";
import { useWebSocket } from "../hooks/useWebSocket";
import { api, loadConfig } from "../services/api";
import type {
  DoctorCabin,
  BriefFact,
  CallNextResponse,
  DoctorStateResponse,
  DoctorStatus,
  OpdInfo,
  PharmacyRecord,
  VoiceResult,
} from "../types/api";
import { errText, fmtPriority } from "../utils/format";
import { useT } from "../i18n";

const OPD_KEY = "opd.doctor.opd";
const BUCKET_LABELS: Record<string, string> = {
  PRIORITY: "Priority",
  WALKIN: "Walk-in",
  PREBOOKED: "Pre-booked",
  REFERRAL: "Referral",
};
const BUCKET_MARKS: Record<string, string> = {
  PRIORITY: " ★",
  PREBOOKED: " ⓑ",
  REFERRAL: " ↪",
};

function queueChipCls(bucket: string, isNext: boolean) {
  if (isNext) {
    return "border-(--c-4ca3a8) bg-(--c-4ca3a8)/15 text-(--c-e6edf3) ring-1 ring-(--c-4ca3a8)/30";
  }
  if (bucket === "PRIORITY") {
    return "border-(--c-d8a648)/30 bg-(--c-d8a648)/10 text-(--c-e5bc69)";
  }
  if (bucket === "PREBOOKED") {
    return "border-(--c-7ea9d1)/25 bg-(--c-7ea9d1)/10 text-(--c-98bde0)";
  }
  if (bucket === "REFERRAL") {
    return "border-(--c-46b980)/25 bg-(--c-46b980)/10 text-(--c-5ac48d)";
  }
  return "border-(--c-ov)/[0.08] bg-(--c-1c222b) text-(--c-c9d1d9)";
}

export default function DoctorPage() {
  const t = useT();
  usePageMeta("OPD Doctor / Door Attendant", undefined, "en");
  const toast = useToast();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  // a doctor works their own department; only an admin may switch between OPDs
  const ownOpd = user?.role === "DOCTOR" ? user.opd_code : null;
  const [emSignal, setEmSignal] = useState(0);
  const [dictation, setDictation] = useState<{ seq: number; text: string } | null>(null);

  const [ready, setReady] = useState(false);
  const [opds, setOpds] = useState<OpdInfo[]>([]);
  const [selectedOpd, setSelectedOpd] = useState("MED");
  // admin only: one doctor's cabin ("" = the whole department) — shows the per-cabin job scheduling
  const [cabins, setCabins] = useState<DoctorCabin[]>([]);
  const [cabin, setCabin] = useState("");
  const cabinRef = useRef(cabin);
  cabinRef.current = cabin;
  const cabinQ = () => (cabinRef.current ? `?cabin=${cabinRef.current}` : "");
  const [state, setState] = useState<DoctorStateResponse | null>(null);
  const [referOpen, setReferOpen] = useState(false);
  const [rx, setRx] = useState<PharmacyRecord | null>(null);
  const [rxOpen, setRxOpen] = useState(false);

  const selectedOpdRef = useRef(selectedOpd);
  selectedOpdRef.current = selectedOpd;

  const fetchState = useCallback(
    async (opdCode?: string) => {
      const code = opdCode || selectedOpdRef.current;
      if (!code) return;
      try {
        const s = await api<DoctorStateResponse>(`/api/doctor/${code}/state${cabinQ()}`);
        setState(s);
        if (!ownOpd) setCabins(await api<DoctorCabin[]>(`/api/doctor/${code}/cabins`).catch(() => []));
      } catch (e: unknown) {
        if ((e as { status?: number })?.status !== 401) {
          toast(errText(e), "bad");
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [toast, ownOpd]
  );

  const refresh = useDebouncedCallback(fetchState, 200);

  const refreshOpds = useCallback(async () => {
    try {
      const list = await api<OpdInfo[]>("/api/opds");
      setOpds(list);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const c = await loadConfig();
        if (!active) return;
        const opdList = c.opds || [];
        setOpds(opdList);

        let saved: string | null = null;
        try {
          saved = localStorage.getItem(OPD_KEY);
        } catch {
          /* storage blocked */
        }
        const q = searchParams.get("opd");
        const initial =
          ownOpd ||
          [q, saved].find((v) => v && opdList.some((o) => o.code === v)) ||
          opdList[0]?.code ||
          "MED";
        selectedOpdRef.current = initial;
        setSelectedOpd(initial);
        setReady(true);
        void fetchState(initial);
      } catch (e: unknown) {
        if ((e as { message?: string })?.message !== "staff_locked") {
          toast(`Server unreachable — ${errText(e)}`, "bad");
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [fetchState, searchParams, toast, ownOpd]);

  useWebSocket(
    "doctor",
    {
      onOpen: () => {
        refresh();
        void refreshOpds();
      },
      onEvent: (e) => {
        const code = e.payload?.opd_code as string | undefined;
        if (e.type === "emergency_case_update" && e.payload?.doctor_user_id === user?.id) setEmSignal((n) => n + 1);
        if (e.type === "queue_update" && e.payload?.kind === "doctor_status") void refreshOpds();
        if (
          (e.type === "queue_update" && (!code || code === selectedOpdRef.current)) ||
          e.type === "llm_update"
        ) {
          refresh();
        }
      },
    },
    ready
  );

  const handleCallNext = useCallback(async () => {
    try {
      const r = await api<CallNextResponse>(`/api/doctor/${selectedOpdRef.current}/call-next${cabinQ()}`, {
        method: "POST",
      });
      toast(
        r.called
          ? `Calling Token ${r.called.token_number} → Room ${r.called.room_number}`
          : r.message || "No patient called",
        r.called ? "ok" : ""
      );
      refresh();
    } catch (e) {
      toast(errText(e), "bad");
    }
  }, [refresh, toast]);

  const handleTokenAction = async (tokenId: number, action: "absent" | "recall" | "complete") => {
    try {
      await api(`/api/doctor/token/${tokenId}/${action}`, { method: "POST", json: {} });
      refresh();
    } catch (e) {
      toast(errText(e), "bad");
    }
  };

  const handleStatusChange = async (status: DoctorStatus) => {
    try {
      await api(`/api/doctor/${selectedOpd}/status${cabinQ()}`, { method: "POST", json: { status } });
      refresh();
      void refreshOpds();
    } catch (e) {
      toast(errText(e), "bad");
    }
  };

  const canCallNext = state?.opd.doctor_status === "IN_OPD";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || referOpen) return;
      if (canCallNext) void handleCallNext();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [canCallNext, handleCallNext, referOpen]);

  const active = state?.active || null;
  const activeTokenId = active?.token_id ?? null;
  useEffect(() => {
    setRx(null);
    setRxOpen(false);
    if (activeTokenId === null) return;
    let cancelled = false;
    api<PharmacyRecord>(`/api/doctor/token/${activeTokenId}/prescription`)
      .then((r) => !cancelled && setRx(r))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeTokenId]);
  const nextUp = state?.waiting[0] || null;

  // voice: the same actions as the buttons below (call next, absent, refer, break / back, dictate notes)
  const onVoice = async (r: VoiceResult) => {
    if (r.intent === "call_next") return void (await handleCallNext());
    if (r.intent === "pause") return void (await handleStatusChange("ON_BREAK"));
    if (r.intent === "resume") return void (await handleStatusChange("IN_OPD"));
    if (!active) return { key: "No patient is with you right now." };
    if (r.intent === "mark_absent") return void (await handleTokenAction(active.token_id, "absent"));
    if (r.intent === "refer") {
      await api(`/api/doctor/token/${active.token_id}/refer`, {
        method: "POST",
        json: { target_opd: r.params.target_opd, next_stops: [] },
      });
      refresh();
      return undefined;
    }
    if (r.intent === "dictate") {
      setRxOpen(true);
      const text = String(r.params.text || "");
      // after the editor has mounted, so it sees a new dictation
      window.setTimeout(() => setDictation((d) => ({ seq: (d?.seq || 0) + 1, text })), 60);
    }
    return undefined;
  };
  const col = (state && OPD_COLORS[state.opd.code]?.color) || "#4ca3a8";
  const bg = (state && OPD_COLORS[state.opd.code]?.bg) || "rgba(76, 163, 168, 0.14)";

  const facts: BriefFact[] = active
    ? Array.isArray(active.brief.facts) && active.brief.facts.length
      ? active.brief.facts
      : active.brief.line2_facts
        ? active.brief.line2_facts.split(" · ").map((s) => {
            const idx = s.indexOf(":");
            return idx > 0
              ? { label: s.slice(0, idx).trim(), value: s.slice(idx + 1).trim() }
              : { label: "Fact", value: s.trim() };
          })
        : []
    : [];

  return (
    <PageShell title="Doctor / Attendant" actions={<VoiceCommand page="doctor" onIntent={onVoice} />}>
      <main className="mx-auto flex max-w-[1320px] flex-col gap-6 px-4 py-7 sm:px-6">
        {user?.role === "DOCTOR" && <EmergencyBanner signal={emSignal} />}
        {/* Top OPD & Shift Control Bar — Room selector, availability toggle, live stats, and Call Next */}
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-(--c-ov)/[0.08] bg-(--c-161b22) px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: col }} />
            {ownOpd ? (
              <span data-testid="doctor-opd" data-value={selectedOpd} className="text-[14.5px] font-semibold text-(--c-e6edf3)">
                {(() => {
                  const o = opds.find((x) => x.code === selectedOpd);
                  return o ? `${o.code} — ${t(o.name_en)} · ${t("Room {room}", { room: o.room_number })}` : selectedOpd;
                })()}
              </span>
            ) : (
            <select
              aria-label={t("OPD")}
              data-testid="doctor-opd"
              value={selectedOpd}
              onChange={(e) => {
                const v = e.target.value;
                setSelectedOpd(v);
                selectedOpdRef.current = v;
                setCabin("");
                cabinRef.current = "";
                try {
                  localStorage.setItem(OPD_KEY, v);
                } catch {
                  /* ignore */
                }
                void fetchState(v);
              }}
              className="vaani-input !h-9 !w-auto !py-0 text-[14.5px] font-semibold"
            >
              {opds.map((o) => (
                <option key={o.code} value={o.code}>
                  {o.code} — {o.name_en} · {o.name_hi} (Rm {o.room_number})
                </option>
              ))}
            </select>
            )}
            {!ownOpd && cabins.length > 0 && (
              <select
                aria-label={t("Cabin")}
                data-testid="doctor-cabin"
                value={cabin}
                onChange={(e) => {
                  setCabin(e.target.value);
                  cabinRef.current = e.target.value;
                  void fetchState();
                }}
                className="vaani-input !h-9 !w-auto !py-0 text-[14.5px]"
              >
                <option value="">{t("All cabins ({n})", { n: cabins.length })}</option>
                {cabins.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {t("{name} · Room {room} · {n} patients", { name: c.name, room: c.room_number, n: c.queue_count })}
                    {c.duty_status !== "IN_OPD" ? ` · ${t(c.duty_status)}` : ""}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div
            role="group"
            aria-label={t("Doctor status")}
            className="inline-flex rounded-lg border border-(--c-ov)/[0.08] bg-(--c-0f1318) p-0.5"
          >
            {(
              [
                ["IN_OPD", "In OPD", "bg-(--c-46b980)/15 text-(--c-5ac48d)"],
                ["ON_BREAK", "On Break", "bg-(--c-d8a648)/15 text-(--c-e5bc69)"],
                ["CLOSED", "Closed", "bg-(--c-ov)/[0.09] text-(--c-e6edf3)"],
              ] as const
            ).map(([statusKey, label, activeCls]) => {
              const pressed = state?.opd.doctor_status === statusKey;
              return (
                <button
                  key={statusKey}
                  type="button"
                  aria-pressed={pressed}
                  data-testid={`status-${statusKey}`}
                  onClick={() => void handleStatusChange(statusKey)}
                  className={`cursor-pointer rounded-md border-0 px-3 py-1.5 text-[13px] font-medium transition ${
                    pressed ? activeCls : "bg-transparent text-(--c-8b949e) hover:text-(--c-e6edf3)"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex-1" />

          {state && (
            <div className="flex flex-wrap items-center gap-3 text-[13px] text-(--c-8b949e) tabular-nums">
              <span>
                Room <strong className="font-semibold text-(--c-e6edf3)">{state.opd.room_number}</strong>
              </span>
              <span className="text-(--c-ov)/15">·</span>
              <span>
                <strong className="font-semibold text-(--c-e6edf3)">{state.waiting.length}</strong> waiting
              </span>
              <span className="text-(--c-ov)/15">·</span>
              <span>
                <strong className="font-semibold text-(--c-5ac48d)">{state.completed_count}</strong> done
              </span>
            </div>
          )}

          {/* Always-accessible Queue Progression CTA (auto-completes active & announces next) */}
          <Button
            variant="primary"
            size="default"
            disabled={!canCallNext}
            data-testid="btn-call-next"
            title={t("Call next token in fair order (Shortcut: N)")}
            onClick={() => void handleCallNext()}
            className="h-9 px-4"
          >
            <SvgIcon name="volume" size={16} />
            <span>{nextUp ? `Call Next · #${nextUp.token_number}` : "Call Next"}</span>
            <kbd className="ml-0.5 hidden rounded bg-black/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold sm:inline">
              N
            </kbd>
          </Button>
        </div>

        {/* Status paused callout (only when On Break / Closed) */}
        {state && state.opd.doctor_status !== "IN_OPD" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-(--c-d8a648)/30 bg-(--c-d8a648)/[0.07] px-4 py-3 text-[13.5px] text-(--c-e5bc69)">
            <span>
              Doctor status is <strong>{state.opd.doctor_status.replace("_", " ")}</strong> — calling next
              {t("patient is paused.")}
            </span>
            <button
              type="button"
              onClick={() => void handleStatusChange("IN_OPD")}
              className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-(--c-f4d68c) underline"
            >
              {t("Resume In OPD")}
            </button>
          </div>
        )}

        {/* Main 2-column workspace */}
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
          {/* Active Patient Consultation Stage */}
          <section
            data-testid="active-card"
            className="flex flex-col gap-5 rounded-2xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-6"
          >
            {!state ? (
              <p className="py-10 text-center text-[14px] text-(--c-656d76)">{t("Loading OPD queue")}…</p>
            ) : !active ? (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-(--c-ov)/[0.09] bg-(--c-12171e) px-6 py-14 text-center">
                <p className="text-[17px] font-semibold text-(--c-e6edf3)">
                  {nextUp
                    ? `Ready — Token ${nextUp.token_number} is next in line`
                    : "No patients waiting in this OPD"}
                </p>
                <p className="max-w-[420px] text-[13.5px] leading-relaxed text-(--c-8b949e)">
                  {nextUp
                    ? "Press Call Next (or key N) to announce the token on the lobby TV and load their 3-line brief."
                    : "Tokens follow 1:1 Priority and 2:1 Walk-in : Pre-booked fairness."}
                </p>
              </div>
            ) : (
              <>
                {/* Patient Identity Header */}
                <div className="flex flex-wrap items-center gap-4">
                  <div
                    data-testid="active-token"
                    style={{ backgroundColor: bg, color: col }}
                    className="flex min-w-[84px] items-center justify-center rounded-xl px-4 py-3 font-mono text-[2.5rem] font-bold leading-none tabular-nums"
                  >
                    {active.token_number}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="text-[21px] font-semibold tracking-tight text-(--c-e6edf3)">
                      {active.patient_name || "(Name not given)"}
                      {active.patient_age !== null ? `, ${active.patient_age} yrs` : ""}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[13px] text-(--c-8b949e)">
                      <span
                        className={
                          active.bucket === "PRIORITY"
                            ? "font-medium text-(--c-e5bc69)"
                            : "text-(--c-c9d1d9)"
                        }
                      >
                        {t(BUCKET_LABELS[active.bucket] || active.bucket)}
                      </span>
                      {active.priority_reason && active.priority_reason !== "NONE" && (
                        <>
                          <span className="text-(--c-ov)/15">·</span>
                          <span className="font-medium text-(--c-e5bc69)">
                            {t(fmtPriority(active.priority_reason))}
                          </span>
                        </>
                      )}
                      <span className="text-(--c-ov)/15">·</span>
                      <span>{active.recalls_label}</span>
                      <span className="text-(--c-ov)/15">·</span>
                      <span className="font-mono text-[12px] text-(--c-656d76)">{active.ref_code}</span>
                    </div>
                  </div>
                </div>

                {active.brief.disclaimer && (
                  <p className="rounded-lg border border-(--c-ov)/[0.06] bg-(--c-12171e) px-3.5 py-2 text-[12.5px] text-(--c-8b949e)">
                    {active.brief.disclaimer}
                  </p>
                )}

                {/* 3-Line Clinical Brief (hairline separated, zero box clutter) */}
                <div data-testid="brief" className="divide-y divide-(--c-ov)/[0.07] border-y border-(--c-ov)/[0.07]">
                  <div className="flex flex-col gap-2 py-4">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.07em] text-(--c-656d76)">
                      1 · Patient said:
                    </div>
                    <p className="border-l-2 border-(--c-4ca3a8) pl-3.5 text-[16.5px] font-medium leading-[1.65] text-(--c-e6edf3)">
                      {active.brief.raw_quote
                        ? `“${active.brief.raw_quote}”`
                        : "(No voice or text complaint captured)"}
                    </p>
                  </div>

                  <div className="flex flex-col gap-2.5 py-4">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.07em] text-(--c-656d76)">
                      2 · Duration &amp; Key Facts
                    </div>
                    {facts.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {facts.map((f, i) => (
                          <KvChip
                            key={`${t(f.label)}-${i}`}
                            label={t(f.label)}
                            value={f.value}
                            tone={
                              f.label === "Priority"
                                ? "warn"
                                : f.label === "Referral Note"
                                  ? "info"
                                  : ""
                            }
                          />
                        ))}
                      </div>
                    ) : (
                      <p className="text-[13.5px] text-(--c-656d76)">{t("No additional intake facts recorded.")}</p>
                    )}
                  </div>

                  <div className="flex flex-col gap-2 py-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-(--c-656d76)">
                        3 · Structured Brief
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-[12px] text-(--c-8b949e)">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            active.brief.llm_status === "READY"
                              ? "bg-(--c-46b980)"
                              : active.brief.llm_status === "PENDING"
                                ? "bg-(--c-656d76)"
                                : "bg-(--c-d8a648)"
                          }`}
                        />
                        {active.brief.llm_status === "READY"
                          ? "AI Brief"
                          : active.brief.llm_status === "PENDING"
                            ? "Drafting…"
                            : "Rule Summary"}
                      </span>
                    </div>
                    <p className="text-[15px] leading-relaxed text-(--c-c9d1d9)">
                      {active.brief.summary || active.brief.line3_brief || "Brief drafting…"}
                    </p>
                    {Array.isArray(active.brief.flags) && active.brief.flags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {active.brief.flags.map((fl) => (
                          <Badge key={fl} tone="warn">
                            {fl}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Prescription → goes straight to the medicine counter (/pharmacy) */}
                <div className="rounded-xl border border-(--c-ov)/[0.07] bg-(--c-12171e) p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-[13px] font-semibold text-(--c-c9d1d9)">
                      Prescription{rx && rx.items.length ? ` · ${rx.items.length} medicine${rx.items.length > 1 ? "s" : ""}` : ""}
                    </div>
                    <Button size="small" data-testid="btn-rx" onClick={() => setRxOpen((v) => !v)}>
                      {rxOpen ? "Hide" : rx && rx.items.length ? "View / edit" : "Write prescription"}
                    </Button>
                  </div>
                  {rxOpen && (
                    <div className="mt-3">
                      <PrescriptionEditor tokenId={active.token_id} endpoint="doctor" record={rx} onSaved={setRx} dictation={dictation} />
                    </div>
                  )}
                </div>

                {active.next_stops.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="text-(--c-656d76)">{t("Next stops:")}</span>
                    {active.next_stops.map((s) => (
                      <Badge key={s} tone="ok">
                        {s}
                      </Badge>
                    ))}
                  </div>
                )}

                {/* Patient Disposition Actions — ONLY rendered when a patient is active (zero dead disabled buttons!) */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button
                      variant="ok"
                      size="big"
                      data-testid="btn-complete"
                      onClick={() => void handleTokenAction(active.token_id, "complete")}
                    >
                      <SvgIcon name="check" size={16} /> Completed
                    </Button>

                    <Button
                      variant="default"
                      size="big"
                      data-testid="btn-refer"
                      onClick={async () => {
                        await refreshOpds();
                        setReferOpen(true);
                      }}
                    >
                      Refer / Next Stop <SvgIcon name="arrow-right" size={15} />
                    </Button>
                  </div>

                  <Button
                    variant="ghost"
                    size="default"
                    data-testid="btn-absent"
                    onClick={() => void handleTokenAction(active.token_id, "absent")}
                  >
                    {t("Mark Absent")}
                  </Button>
                </div>
              </>
            )}
          </section>

          {/* Right Rail: Waiting Order (with #1 Next-Up highlight) + Absent Recalls */}
          <aside className="flex flex-col gap-5">
            <section className="flex flex-col gap-3.5 rounded-2xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[15px] font-semibold text-(--c-e6edf3)">{t("Waiting order")}</h2>
                <span className="font-mono text-[12.5px] text-(--c-8b949e) tabular-nums">
                  {state?.waiting.length || 0}
                </span>
              </div>

              <div data-testid="waiting" className="flex flex-wrap gap-2">
                {!state || state.waiting.length === 0 ? (
                  <span className="text-[13.5px] text-(--c-656d76)">{t("Queue empty")}</span>
                ) : (
                  state.waiting.map((tk, idx) => (
                    <span
                      key={tk.token_id}
                      title={`${idx === 0 ? "Next up · " : ""}${t(BUCKET_LABELS[tk.bucket])}`}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-mono text-[13px] font-semibold tabular-nums ${queueChipCls(tk.bucket, idx === 0)}`}
                    >
                      {idx === 0 && (
                        <span className="mr-0.5 text-[10px] font-sans uppercase tracking-wider text-(--c-5bb3b8)">
                          Next
                        </span>
                      )}
                      {tk.token_number}
                      {BUCKET_MARKS[tk.bucket] || ""}
                    </span>
                  ))
                )}
              </div>

              <p className="text-[12px] text-(--c-656d76)">
                ★ Priority (1:1) · ⓑ Pre-booked · ↪ Referral
              </p>
            </section>

            <section className="flex flex-col gap-3 rounded-2xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[15px] font-semibold text-(--c-e6edf3)">{t("Absent")}</h2>
                <span className="font-mono text-[12.5px] text-(--c-8b949e) tabular-nums">
                  {state?.absent.length || 0}
                </span>
              </div>

              <div data-testid="absent" className="divide-y divide-(--c-ov)/[0.06]">
                {!state || state.absent.length === 0 ? (
                  <span className="text-[13.5px] text-(--c-656d76)">{t("No absent tokens")}</span>
                ) : (
                  state.absent.map((tk) => (
                    <div key={tk.token_id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                      <strong className="flex-1 font-mono text-[14px] text-(--c-e6edf3) tabular-nums">
                        Token {tk.token_number}
                      </strong>
                      <span className="text-[12.5px] text-(--c-656d76)">{tk.recalls_label}</span>
                      <Button
                        size="small"
                        disabled={!tk.can_recall}
                        data-testid={`recall-${tk.token_number}`}
                        title={
                          tk.can_recall
                            ? "Reinsert 3 positions behind the front"
                            : "Max 2 recalls — patient must revisit the counter"
                        }
                        onClick={() => void handleTokenAction(tk.token_id, "recall")}
                      >
                        {tk.can_recall ? `Recall ${tk.recall_count}/2` : "Revisit counter"}
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </section>
          </aside>
        </div>
      </main>

      <ReferModal
        open={referOpen}
        activePatient={active}
        currentOpd={selectedOpd}
        opds={opds}
        nextStopOptions={state?.next_stop_options || {}}
        onClose={() => setReferOpen(false)}
        onSuccess={refresh}
      />
    </PageShell>
  );
}
