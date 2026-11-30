import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../components/common/Button";
import { SvgIcon } from "../components/common/SvgIcon";
import { EmergencyStrip } from "../components/counter/EmergencyStrip";
import { FamilyLookupSidebar } from "../components/counter/FamilyLookupSidebar";
import { IntakeCard, type IntakeDraftEdit } from "../components/counter/IntakeCard";
import { PaperBackfillModal } from "../components/counter/PaperBackfillModal";
import { TokenSlipModal } from "../components/counter/TokenSlipModal";
import { PageShell } from "../components/layout/PageShell";
import { VoiceCommand } from "../components/voice/VoiceCommand";
import { useToast } from "../context/ToastContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useDebouncedCallback } from "../hooks/useDebouncedCallback";
import { useWebSocket } from "../hooks/useWebSocket";
import { api, loadConfig } from "../services/api";
import { alarm, audioCtx } from "../services/audio";
import type {
  ConfirmTokenResponse,
  CounterIntakeItem,
  CounterQueueResponse,
  FamilyMember,
  OpdInfo,
  VoiceResult,
} from "../types/api";
import { errText } from "../utils/format";
import { useT } from "../i18n";

type CounterTab = "drafts" | "prebooked" | "escalated";
type CabinQueue = { doctor_id: number | null; doctor_name: string; opd_code: string; room_number: string; duty_status: string; queue_count: number };

export default function CounterPage() {
  const t = useT();
  usePageMeta("OPD Registration Counter", undefined, "en");
  const toast = useToast();

  const [ready, setReady] = useState(false);
  const [opds, setOpds] = useState<OpdInfo[]>([]);
  const [queue, setQueue] = useState<CounterQueueResponse | null>(null);
  const [cabins, setCabins] = useState<CabinQueue[]>([]);
  const [tab, setTab] = useState<CounterTab>("drafts");
  const [filterText, setFilterText] = useState("");
  const [soundOn, setSoundOn] = useState(false);
  const [linked, setLinked] = useState<FamilyMember | null>(null);
  const [slipData, setSlipData] = useState<{ result: ConfirmTokenResponse; refCode: string } | null>(
    null
  );
  const [backfillOpen, setBackfillOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const [command, setCommand] = useState<{ seq: number; id: number; kind: "priority" | "confirm"; reason?: string } | null>(null);

  const soundOnRef = useRef(false);
  soundOnRef.current = soundOn;

  const fetchQueue = useCallback(async () => {
    try {
      const q = await api<CounterQueueResponse>("/api/counter/queue");
      setQueue(q);
      try { setCabins(await api<CabinQueue[]>("/api/counter/cabin-queues")); } catch { /* queue cards still work */ }
    } catch (e: unknown) {
      if ((e as { status?: number })?.status !== 401) {
        toast(`Queue refresh failed: ${errText(e)}`, "bad");
      }
    }
  }, [toast]);

  const refresh = useDebouncedCallback(fetchQueue, 250);

  useEffect(() => {
    const id = window.setInterval(() => void fetchQueue(), 5000);
    return () => window.clearInterval(id);
  }, [fetchQueue]);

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
        setOpds(c.opds || []);
        if (!active) return;
        setReady(true);
        void fetchQueue();
      } catch (e: unknown) {
        if ((e as { message?: string })?.message === "staff_locked") return;
        toast(`Server unreachable — ${errText(e)}`, "bad");
      }
    })();
    return () => {
      active = false;
    };
  }, [fetchQueue, toast]);

  useWebSocket(
    "counter",
    {
      onOpen: () => {
        refresh();
        void refreshOpds();
      },
      onEvent: (e) => {
        if (e.type === "emergency_alert") {
          if (soundOnRef.current) alarm(4);
          refresh();
        }
        if (e.type === "queue_update") {
          if (e.payload && e.payload.kind === "doctor_status") void refreshOpds();
          refresh();
        }
        if (e.type === "llm_update") refresh();
      },
    },
    ready
  );

  const emergencyCount = queue?.emergencies.length || 0;
  useEffect(() => {
    if (!emergencyCount) return;
    const id = window.setInterval(() => {
      if (soundOnRef.current) alarm(2);
    }, 8000);
    return () => window.clearInterval(id);
  }, [emergencyCount]);

  const handleAck = async (it: CounterIntakeItem) => {
    try {
      await api(`/api/counter/emergency/${it.id}/ack`, {
        method: "POST",
        json: { note: "Escorted to casualty" },
      });
      refresh();
    } catch (e) {
      toast(errText(e), "bad");
    }
  };

  const handleConfirm = async (it: CounterIntakeItem, ed: IntakeDraftEdit) => {
    let attachId: number | null = null;
    if (linked) {
      if (!it.phone || it.phone !== linked.phone) {
        if (
          window.confirm(
            `Attach linked family member "${linked.name}" (${linked.phone}) to ${it.ref_code}? Click Cancel to confirm without linking.`
          )
        ) {
          attachId = linked.patient_id;
        }
      } else {
        attachId = linked.patient_id;
      }
    }
    const ageNum = parseInt(ed.age, 10);
    const body: Record<string, unknown> = {
      final_opd: ed.opd,
      priority_reason: ed.prio ? ed.reason : "NONE",
      patient_name: ed.name.trim() || null,
      patient_age: Number.isFinite(ageNum) ? ageNum : null,
    };
    if (attachId) body.patient_id = attachId;
    try {
      const r = await api<ConfirmTokenResponse>(`/api/counter/confirm/${it.id}`, {
        method: "POST",
        json: body,
      });
      if (attachId) setLinked(null);
      setSlipData({ result: r, refCode: it.ref_code });
      refresh();
    } catch (e) {
      toast(errText(e), "bad");
    }
  };

  const handleDiscard = async (it: CounterIntakeItem) => {
    if (!window.confirm(`Discard ${it.ref_code}? (accidental / abandoned draft)`)) return;
    try {
      await api(`/api/counter/discard/${it.id}`, {
        method: "POST",
        json: { note: "Discarded at counter" },
      });
      refresh();
    } catch (e) {
      toast(errText(e), "bad");
    }
  };

  const rawItems = queue ? queue[tab] || [] : [];
  const filteredItems = filterText.trim()
    ? rawItems.filter((it) => {
        const q = filterText.trim().toLowerCase();
        return (
          String(it.ref_code || "").toLowerCase().includes(q) ||
          String(it.patient_name || "").toLowerCase().includes(q) ||
          String(it.phone || "").includes(q)
        );
      })
    : rawItems;

  const selIdx = filteredItems.length ? Math.min(sel, filteredItems.length - 1) : 0;
  const onVoice = (r: VoiceResult) => {
    if (r.intent === "search") {
      setFilterText(String(r.params.query || ""));
      setSel(0);
      return undefined;
    }
    if (!filteredItems.length) return { key: "Nothing waiting in this tab." };
    if (r.intent === "next") setSel((selIdx + 1) % filteredItems.length);
    if (r.intent === "priority" || r.intent === "confirm") {
      setCommand((c) => ({ seq: (c?.seq || 0) + 1, id: filteredItems[selIdx].id, kind: r.intent as "priority" | "confirm",
        reason: r.params.priority_reason as string | undefined }));
    }
    return undefined;
  };

  return (
    <PageShell
      title="Registration counter"
      actions={<VoiceCommand page="counter" onIntent={onVoice} />}
      topSlot={<EmergencyStrip emergencies={queue?.emergencies || []} onAck={(it) => void handleAck(it)} />}
    >
      <main className="mx-auto flex max-w-[1320px] flex-col gap-6 px-4 py-7 sm:px-6">
        {cabins.length > 0 && <section aria-label={t("Live cabin queues")} className="rounded-xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-4">
          <h2 className="m-0 mb-3 text-[15px] font-semibold text-(--c-e6edf3)">{t("Live cabin queues")}</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {cabins.map((c) => <div key={`${c.opd_code}-${c.room_number}-${c.doctor_id ?? "department"}`} className="flex items-center justify-between gap-3 rounded-lg bg-(--c-12171e) px-3 py-2 text-[13px]">
              <span className="text-(--c-c9d1d9)">{c.doctor_name} · {c.opd_code} · {t("Room {room}", { room: c.room_number })}</span>
              <span className="font-mono font-semibold text-(--c-5bb3b8)">{c.queue_count}</span>
            </div>)}
          </div>
        </section>}
        {/* desk utilities (the page title is in the top bar) */}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={soundOn ? "ok" : "ghost"}
              size="default"
              title={t("Browsers need one click before alarm sounds can play")}
              onClick={() => {
                audioCtx();
                setSoundOn(true);
                alarm(1);
              }}
            >
              <SvgIcon name="bell" size={15} />
              {soundOn ? t("Alarm on") : t("Enable alarm")}
            </Button>

            <Button
              variant="default"
              size="default"
              data-testid="btn-backfill"
              onClick={() => setBackfillOpen(true)}
            >
              <SvgIcon name="clipboard" size={15} /> {t("Paper backfill")}
            </Button>
          </div>
        </div>

        {/* 2-Column Desk Workspace */}
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_330px]">
          <section className="flex flex-col gap-4">
            {/* Queue Tabs + Inline Search Filter directly above the queue it filters */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-(--c-ov)/[0.08] pb-0">
              <div role="tablist" className="flex flex-wrap gap-1">
                {(
                  [
                    ["drafts", "Kiosk Drafts"],
                    ["prebooked", "Web & Phone Check-In"],
                    ["escalated", "Escalated Callbacks"],
                  ] as const
                ).map(([key, label]) => {
                  const selected = tab === key;
                  const count = queue ? queue[key].length : 0;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      data-testid={`tab-${key}`}
                      onClick={() => setTab(key)}
                      className={`-mb-px inline-flex cursor-pointer items-center gap-2 border-0 border-b-2 bg-transparent px-3.5 py-2.5 text-[14px] font-medium transition ${
                        selected
                          ? "border-b-(--c-4ca3a8) text-(--c-e6edf3)"
                          : "border-b-transparent text-(--c-8b949e) hover:text-(--c-e6edf3)"
                      }`}
                    >
                      <span>{label}</span>
                      <span
                        className={`font-mono text-[12px] tabular-nums ${
                          selected ? "text-(--c-5bb3b8)" : "text-(--c-656d76)"
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="relative mb-2 w-full sm:w-[230px]">
                <input
                  type="search"
                  placeholder={t("Filter #ref, name, phone…")}
                  aria-label={t("Filter queue")}
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  className="vaani-input !h-8 !pr-7 !text-[13px]"
                />
                {filterText && (
                  <button
                    type="button"
                    aria-label={t("Clear filter")}
                    onClick={() => setFilterText("")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer border-0 bg-transparent p-0 text-[12px] text-(--c-8b949e) hover:text-(--c-e6edf3)"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>

            <div data-testid="intake-list" className="flex flex-col gap-4">
              {!queue ? (
                <p className="py-10 text-center text-[14px] text-(--c-656d76)">{t("Loading queue")}…</p>
              ) : filteredItems.length === 0 ? (
                <div className="rounded-xl border border-(--c-ov)/[0.07] bg-(--c-161b22) px-6 py-12 text-center text-[14px] text-(--c-656d76)">
                  {filterText.trim()
                    ? t("Nothing matches “{q}”. Clear the filter to see everyone.", { q: filterText.trim() })
                    : t("Nothing waiting. New kiosk, phone and web patients appear here by themselves.")}
                </div>
              ) : (
                filteredItems.map((it, i) => (
                  <IntakeCard
                    key={it.id}
                    selected={i === selIdx}
                    command={command}
                    item={it}
                    opds={opds}
                    linkedMember={linked}
                    onConfirm={handleConfirm}
                    onDiscard={handleDiscard}
                  />
                ))
              )}
            </div>
          </section>

          <FamilyLookupSidebar linked={linked} onSelectLinked={setLinked} />
        </div>
      </main>

      <TokenSlipModal data={slipData} onClose={() => setSlipData(null)} />
      <PaperBackfillModal
        open={backfillOpen}
        opds={opds}
        onClose={() => setBackfillOpen(false)}
        onSuccess={refresh}
      />
    </PageShell>
  );
}
