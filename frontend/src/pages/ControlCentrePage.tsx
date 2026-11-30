import { useCallback, useEffect, useRef, useState } from "react";
import { DemoTrafficBar } from "../components/admin/DemoTrafficBar";
import { appUrl } from "../utils/base";
import { Button } from "../components/common/Button";
import { FeatureRows } from "../components/common/FeatureBadge";
import { Modal } from "../components/common/Modal";
import { SvgIcon } from "../components/common/SvgIcon";
import {
  LivePipelineSvg,
  type PipelineNodeId,
  type PipelineNodeState,
} from "../components/control/LivePipelineSvg";
import { SplitFrameDrawer } from "../components/control/SplitFrameDrawer";
import { PageShell } from "../components/layout/PageShell";
import { VoiceCommand } from "../components/voice/VoiceCommand";
import { useToast } from "../context/ToastContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useDebouncedCallback } from "../hooks/useDebouncedCallback";
import { useWebSocket } from "../hooks/useWebSocket";
import { api, API_BASE, loadConfig } from "../services/api";
import { setOutage } from "../services/wsClient";
import type {
  CounterQueueResponse,
  DemoScenario,
  DisplayStateResponse,
  PublicConfig,
  WsEvent,
} from "../types/api";
import { errText, fmtMs, fmtTime } from "../utils/format";
import { useT } from "../i18n";

interface StationDef {
  role: string;
  path: string | null;
  name: string;
  routeLabel: string;
  unit: string;
  desc: string;
  group: "intake" | "ops";
}

const STATIONS: StationDef[] = [
  {
    role: "kiosk",
    path: "/kiosk",
    name: "Walk-in Kiosk",
    routeLabel: "/kiosk",
    unit: "Tablet",
    desc: "Assisted voice help-desk (PWA)",
    group: "intake",
  },
  {
    role: "call",
    path: "/call",
    name: "Phone IVR",
    routeLabel: "/call",
    unit: "Caller",
    desc: "8 kHz narrowband voice + DTMF",
    group: "intake",
  },
  {
    role: "web",
    path: "/web",
    name: "Family Booking",
    routeLabel: "/web",
    unit: "Browser",
    desc: "Lightweight relative registration",
    group: "intake",
  },
  {
    role: "track",
    path: null,
    name: "Queue Trackers",
    routeLabel: "/track",
    unit: "Tracker",
    desc: "Zero-PII patient QR status links",
    group: "intake",
  },
  {
    role: "counter",
    path: "/counter",
    name: "Registration Counter",
    routeLabel: "/counter",
    unit: "Clerk PC",
    desc: "Gatekeeper, verification & token slip",
    group: "ops",
  },
  {
    role: "doctor",
    path: "/doctor",
    name: "Doctor Console",
    routeLabel: "/doctor",
    unit: "Attendant",
    desc: "3-line structured brief & Call Next",
    group: "ops",
  },
  {
    role: "pharmacy",
    path: "/pharmacy",
    name: "Medicine Counter",
    routeLabel: "/pharmacy",
    unit: "Pharmacist",
    desc: "Prescription, payment & home delivery",
    group: "ops",
  },
  {
    role: "emergency",
    path: "/emergency-board",
    name: "Emergency Desk",
    routeLabel: "/emergency-board",
    unit: "Desk PC",
    desc: "Ambulance requests, trip status & on-call doctor",
    group: "ops",
  },
  {
    role: "display",
    path: "/display",
    name: "Lobby TV",
    routeLabel: "/display",
    unit: "TV",
    desc: "Public token board + Hindi TTS",
    group: "ops",
  },
  {
    role: "admin",
    path: "/admin",
    name: "Superintendent Pulse",
    routeLabel: "/admin",
    unit: "Dashboard",
    desc: "Live wait times, overrides & retention",
    group: "ops",
  },
];

const TICK_TYPES = new Set([
  "pipeline_step",
  "event_log",
  "emergency_alert",
  "display_announce",
  "llm_update",
  "outage_toggle",
  "mode_toggle",
]);
const NODE_OF_CHANNEL: Record<string, PipelineNodeId> = { KIOSK: "kiosk", PHONE: "call", WEB: "web" };

interface SnapStat {
  text: string;
  tone?: "normal" | "ok" | "warn" | "bad";
  dot?: string;
  title?: string;
}

interface TickerEntry {
  id: number;
  ts: string;
  cat: "ALERT" | "AI" | "QUEUE";
  ch: string;
  severity: string;
  cleanMsg: string;
  latencyLabel: string | null;
}

let tickerSeq = 1;
let pulseSeq = 1;

function catOf(e: WsEvent): "ALERT" | "AI" | "QUEUE" {
  if (e.severity === "EMERGENCY" || e.stage === "ALERT" || e.type === "outage_toggle") return "ALERT";
  if (e.stage === "STT" || e.stage === "LLM" || e.type === "llm_update" || e.type === "display_announce") {
    return "AI";
  }
  return "QUEUE";
}

function toTickerEntry(e: WsEvent): TickerEntry | null {
  if (!TICK_TYPES.has(e.type) || !e.message) return null;
  const cleanMsg = String(e.message).replace(/^\[\/[a-z]+\]\s*/i, "");
  const hasInlineLat = /ms\)|\(\d/.test(cleanMsg);
  const latencyLabel =
    e.latency_ms !== null && e.latency_ms !== undefined && !hasInlineLat ? fmtMs(e.latency_ms) : null;
  return {
    id: tickerSeq++,
    ts: fmtTime(e.ts) || new Date().toTimeString().slice(0, 8),
    cat: catOf(e),
    ch: (e.channel || "SYSTEM").toUpperCase(),
    severity: e.severity || "INFO",
    cleanMsg,
    latencyLabel,
  };
}

export default function ControlCentrePage() {
  const t = useT();
  usePageMeta("OPD Hub — Control Centre", undefined, "en");
  const toast = useToast();

  const [cfg, setCfg] = useState<PublicConfig | null>(null);
  const [cfgError, setCfgError] = useState("");
  const [presence, setPresence] = useState<Record<string, number>>({});
  const [snapshots, setSnapshots] = useState<Record<string, SnapStat[]>>({});
  const [scenarios, setScenarios] = useState<DemoScenario[]>([]);
  const [scenariosNeedPin, setScenariosNeedPin] = useState(false);
  const [selectedScenario, setSelectedScenario] = useState("");
  const [ticker, setTicker] = useState<TickerEntry[]>([]);
  const [tickFilter, setTickFilter] = useState<"ALL" | "ALERT" | "QUEUE" | "AI">("ALL");
  const [nodes, setNodes] = useState<Partial<Record<PipelineNodeId, PipelineNodeState>>>({});
  const [qrStation, setQrStation] = useState<StationDef | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);

  const scenariosLoadedRef = useRef(false);
  const nodeTimersRef = useRef<Partial<Record<PipelineNodeId, number>>>({});
  const cfgRef = useRef<PublicConfig | null>(null);
  cfgRef.current = cfg;

  const reloadConfig = useCallback(async () => {
    try {
      const c = await loadConfig(true);
      setCfg(c);
      setCfgError("");
      setOutage(c.outage);
    } catch (e) {
      setCfgError(`Backend unreachable at ${API_BASE} — ${errText(e)}`);
    }
  }, []);

  const loadScenarios = useCallback(async () => {
    try {
      const list = await api<DemoScenario[]>("/api/demo/scenarios");
      setScenarios(list);
      setScenariosNeedPin(false);
      scenariosLoadedRef.current = true;
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) {
        setScenariosNeedPin(true);
      }
    }
  }, []);

  const fetchSnapshots = useCallback(async () => {
    const next: Record<string, SnapStat[]> = {};
    try {
      const d = await api<DisplayStateResponse>("/api/display/state");
      const serving = d.boards.filter((b) => b.now_serving !== null && b.now_serving !== undefined);
      next.display = serving.length
        ? serving.map((b) => ({ text: `Token ${b.now_serving} · Rm ${b.room_number}`, tone: "ok" }))
        : [{ text: "Waiting for first call", tone: "normal" }];
      next.doctor = d.boards.map((b) => ({
        text: b.opd_code,
        dot:
          b.doctor_status === "IN_OPD"
            ? "bg-(--c-46b980)"
            : b.doctor_status === "ON_BREAK"
              ? "bg-(--c-d8a648)"
              : "bg-(--c-656d76)",
        title: `${b.name_en}: ${b.doctor_status.replace("_", " ")}`,
      }));
    } catch {
      /* offline */
    }
    try {
      const q = await api<CounterQueueResponse>("/api/counter/queue");
      const items: SnapStat[] = [
        { text: `${q.drafts.length} drafts` },
        { text: `${q.prebooked.length} pre-booked` },
      ];
      if (q.escalated.length) items.push({ text: `${q.escalated.length} escalated`, tone: "warn" });
      if (q.emergencies.length) items.push({ text: `${q.emergencies.length} casualty`, tone: "bad" });
      next.counter = items;
    } catch (e: unknown) {
      next.counter =
        (e as { status?: number })?.status === 401 ? [{ text: "Staff PIN required", tone: "warn" }] : [];
    }
    setSnapshots((prev) => ({ ...prev, ...next }));
  }, []);

  const refreshSnapshots = useDebouncedCallback(fetchSnapshots, 400);

  const lightNode = useCallback(
    (node: PipelineNodeId, cls: "pass" | "async" | "block", label?: string) => {
      const key = pulseSeq++;
      setNodes((prev) => ({
        ...prev,
        [node]: { cls, label: label !== undefined ? label : prev[node]?.label, pulseKey: key },
      }));
      const existing = nodeTimersRef.current[node];
      if (existing) window.clearTimeout(existing);
      nodeTimersRef.current[node] = window.setTimeout(
        () => {
          setNodes((prev) => ({
            ...prev,
            [node]: { label: prev[node]?.label },
          }));
        },
        cls === "block" ? 9000 : 5000
      );
    },
    []
  );

  const drivePipeline = useCallback(
    (e: WsEvent) => {
      const input = e.channel ? NODE_OF_CHANNEL[e.channel] : undefined;
      const emergency = e.severity === "EMERGENCY";
      if (input && ["pipeline_step", "emergency_alert", "event_log"].includes(e.type)) {
        lightNode(input, emergency ? "block" : "pass", "");
      }
      if (e.type === "pipeline_step" && e.stage === "STT") {
        lightNode("stt", e.severity === "WARN" ? "async" : "pass", fmtMs(e.latency_ms));
      }
      if (e.type === "pipeline_step" && e.stage === "RULES") {
        lightNode("rules", "pass", fmtMs(e.latency_ms));
        lightNode("router", "pass", "Draft / Pre-booked");
        lightNode("llm", "async", "Drafting…");
      }
      if (emergency && (e.type === "emergency_alert" || e.type === "event_log")) {
        lightNode("rules", "block", fmtMs(e.latency_ms));
        lightNode("router", "block", "Casualty / 108");
      }
      if (e.type === "pipeline_step" && e.stage === "COUNTER") {
        const discarded = /discard/i.test(e.message || "");
        lightNode(
          "router",
          e.severity === "WARN" || discarded ? "async" : "pass",
          e.severity === "WARN" ? "Escalated" : discarded ? "Discarded" : "Token issued"
        );
      }
      if (e.type === "llm_update") {
        const ok = e.payload && e.payload.llm_status === "READY";
        lightNode("llm", ok ? "pass" : "async", ok ? `ready ${fmtMs(e.latency_ms)}` : "fallback");
      }
      if (e.type === "display_announce" && e.payload) {
        lightNode("tts", "pass", `Token ${String(e.payload.token_number || "")}`);
      }
    },
    [lightNode]
  );

  useEffect(() => {
    void reloadConfig().then(() => {
      void loadScenarios();
      refreshSnapshots();
    });
    api<WsEvent[]>("/api/events/recent?limit=60")
      .then((evts) => {
        const mapped = evts.map(toTickerEntry).filter((x): x is TickerEntry => x !== null).reverse();
        setTicker(mapped.slice(0, 200));
      })
      .catch(() => {
        /* offline */
      });

    return () => {
      Object.values(nodeTimersRef.current).forEach((tk) => tk && window.clearTimeout(tk));
    };
  }, [loadScenarios, refreshSnapshots, reloadConfig]);

  useWebSocket("monitor", {
    onOpen: () => {
      void reloadConfig();
      refreshSnapshots();
    },
    onEvent: (e) => {
      if (e.type === "hello" || e.type === "client_presence") {
        const p = e.payload?.presence as Record<string, number> | undefined;
        if (p) setPresence(p);
        return;
      }
      if (e.type === "outage_toggle") {
        const nextOutage = Boolean(e.payload?.outage);
        setCfg((prev) => (prev ? { ...prev, outage: nextOutage } : prev));
      }
      if (e.type === "mode_toggle") void reloadConfig();
      if (e.type === "queue_update" || e.type === "llm_update" || e.type === "emergency_alert") {
        refreshSnapshots();
      }
      drivePipeline(e);
      const entry = toTickerEntry(e);
      if (entry) {
        setTicker((prev) => [entry, ...prev].slice(0, 200));
      }
    },
  });

  const staffCall = async (fn: () => Promise<void>) => {
    try {
      if (!scenariosLoadedRef.current) {
        await loadScenarios();
        refreshSnapshots();
      }
      await fn();
    } catch (e: unknown) {
      if ((e as { message?: string })?.message !== "staff_locked") {
        toast(errText(e), "bad");
      }
    }
  };

  const handleReset = () =>
    staffCall(async () => {
      if (!window.confirm("Reset the demo database and seed fresh sample queues?")) return;
      const r = await api<{ seeded_tokens?: unknown[] | number }>("/api/demo/reset", { method: "POST" });
      const count = Array.isArray(r.seeded_tokens) ? r.seeded_tokens.length : r.seeded_tokens ?? 0;
      setTicker([]);
      toast(`Demo DB reset · ${count} sample tokens`, "ok");
      refreshSnapshots();
    });

  const handleInject = () =>
    staffCall(async () => {
      if (!selectedScenario) {
        toast(t("Choose a scenario first"));
        return;
      }
      const r = await api<{ title: string }>(`/api/demo/inject/${selectedScenario}`, { method: "POST" });
      toast(`Injected: ${t(r.title)}`, "ok");
    });

  const handleOutage = () =>
    staffCall(async () => {
      const r = await api<{ outage: boolean }>("/api/demo/outage", {
        method: "POST",
        json: { active: !(cfgRef.current && cfgRef.current.outage) },
      });
      setCfg((prev) => (prev ? { ...prev, outage: r.outage } : prev));
      setOutage(r.outage);
    });

  const handleMode = () =>
    staffCall(async () => {
      const r = await api<{ demo_mode: boolean; effective_ai: string }>("/api/demo/mode", {
        method: "POST",
        json: {},
      });
      toast(`Demo mode ${r.demo_mode ? "ON" : "OFF"} — AI path: ${r.effective_ai}`, "ok");
      await reloadConfig();
    });

  const modeText = !cfg
    ? "Connecting…"
    : cfg.demo_mode
      ? "Fast demo mode"
      : cfg.ai_configured
        ? "Live local AI"
        : "Live mode (no AI box)";

  const visibleTicker = tickFilter === "ALL" ? ticker : ticker.filter((tk) => tk.cat === tickFilter);
  const intakeStations = STATIONS.filter((s) => s.group === "intake");
  const opsStations = STATIONS.filter((s) => s.group === "ops");

  const renderStationCard = (s: StationDef) => {
    const n = presence[s.role] || 0;
    const snapItems = snapshots[s.role] || [];
    return (
      <article
        key={s.role}
        data-testid={`station-${s.role}`}
        className="group relative flex flex-col rounded-xl border border-(--c-ov)/[0.07] bg-(--c-161b22) p-5 transition hover:border-(--c-ov)/[0.15] hover:bg-(--c-191f28)"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {s.path ? (
              <a
                href={appUrl(s.path)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-[15px] font-semibold text-(--c-e6edf3) no-underline transition group-hover:text-(--c-5bb3b8)"
              >
                <span>{t(s.name)}</span>
                <span
                  aria-hidden="true"
                  className="text-xs text-(--c-656d76) transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-(--c-5bb3b8)"
                >
                  ↗
                </span>
              </a>
            ) : (
              <span className="text-[15px] font-semibold text-(--c-e6edf3)">{t(s.name)}</span>
            )}
            <div className="mt-0.5 font-mono text-[12px] text-(--c-656d76)">{s.routeLabel}</div>
          </div>

          {s.path && (
            <button
              type="button"
              data-testid={`qr-${s.role}`}
              title={`Show QR code for ${t(s.name)}`}
              onClick={() => setQrStation(s)}
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-transparent bg-transparent px-2 text-[12px] font-medium text-(--c-8b949e) transition hover:border-(--c-ov)/[0.1] hover:bg-(--c-ov)/[0.05] hover:text-(--c-e6edf3)"
            >
              <SvgIcon name="qr" size={14} />
              <span>{t("QR")}</span>
            </button>
          )}
        </div>

        <p className="mt-2.5 mb-0 text-[13.5px] leading-relaxed text-(--c-8b949e)">{t(s.desc)}</p>

        {/* Live snapshot metadata — clean inline typography, no pill clutter */}
        {snapItems.length > 0 && (
          <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-(--c-ov)/[0.06] pt-3 text-[12.5px] tabular-nums">
            {snapItems.map((sp, i) => (
              <span
                key={i}
                title={sp.title ? t(sp.title) : undefined}
                className={`inline-flex items-center gap-1.5 ${
                  sp.tone === "bad"
                    ? "font-semibold text-(--c-e05d5d)"
                    : sp.tone === "warn"
                      ? "font-medium text-(--c-e5bc69)"
                      : sp.tone === "ok"
                        ? "text-(--c-c9d1d9)"
                        : "text-(--c-8b949e)"
                }`}
              >
                {sp.dot && <span className={`inline-block h-1.5 w-1.5 rounded-full ${sp.dot}`} />}
                {t(sp.text)}
              </span>
            ))}
          </div>
        )}

        {/* Quiet presence footer */}
        <div
          data-testid={`presence-${s.role}`}
          className="mt-auto flex items-center gap-2 pt-4 text-[12px] font-medium text-(--c-656d76) tabular-nums"
        >
          <span
            className={`inline-block h-1.5 w-1.5 rounded-full ${n > 0 ? "bg-(--c-46b980)" : "bg-(--c-ov)/15"}`}
          />
          <span className={n > 0 ? "text-(--c-c9d1d9)" : ""}>
            {n} {t(s.unit)}
            {n === 1 ? "" : "s"} online
          </span>
        </div>
      </article>
    );
  };

  return (
    <PageShell title="Control Centre" actions={<VoiceCommand page="control" />}>
      <main id="app" className="mx-auto max-w-[1320px] space-y-8 px-4 py-7 sm:px-6 sm:py-8">
        {/* 1. Clean Masthead + Integrated Ops Bar */}
        <section className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-(--c-e6edf3) sm:text-[24px]">
                  OPD Intake &amp; Flow Hub — Server Control Centre
                </h1>
                <span
                  data-testid="mode-badge"
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-(--c-8b949e)"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      !cfg
                        ? "bg-(--c-656d76)"
                        : cfg.demo_mode
                          ? "bg-(--c-d8a648)"
                          : cfg.ai_configured
                            ? "bg-(--c-46b980)"
                            : "bg-(--c-d8a648)"
                    }`}
                  />
                  {modeText}
                </span>
              </div>
              <p className="m-0 text-[14px] text-(--c-8b949e)">
                {t("Local-first intake, safety escalation, and OPD queue dispatch. Humans confirm every routing decision.")}
              </p>
            </div>

            <Button size="default" data-testid="btn-split" onClick={() => setSplitOpen(true)}>
              <SvgIcon name="split" size={15} /> Split Preview
            </Button>
          </div>

          {/* Unified Simulation & Ops Bar (divided into Scenario Runner + Quiet Environment Actions) */}
          <div
            data-testid="demo-toolbar"
            className="flex flex-wrap items-center gap-3 rounded-xl border border-(--c-ov)/[0.07] bg-(--c-161b22) px-4 py-3"
          >
            <div className="flex min-w-[260px] flex-1 items-center gap-2.5">
              <select
                aria-label={t("Scenario")}
                data-testid="scenario-select"
                value={selectedScenario}
                onChange={(e) => setSelectedScenario(e.target.value)}
                className="vaani-input !h-9 max-w-[380px] flex-1 !py-0"
              >
                <option value="">
                  {scenariosNeedPin
                    ? "(Staff PIN needed — click Inject to unlock)"
                    : "Choose a test scenario to inject…"}
                </option>
                {scenarios.map((s, i) => (
                  <option key={s.id} value={s.id}>
                    {i + 1}. {t(s.title)}
                  </option>
                ))}
              </select>
              <Button variant="primary" size="default" data-testid="btn-inject" onClick={() => void handleInject()}>
                Inject
              </Button>
            </div>

            <div className="hidden h-5 w-px bg-(--c-ov)/[0.08] md:block" />

            <div className="flex flex-wrap items-center gap-1.5">
              <Button variant="ghost" size="small" data-testid="btn-mode" onClick={() => void handleMode()}>
                {cfg?.demo_mode ? "Switch to Live AI" : "Enable Fast Demo"}
              </Button>
              <Button
                variant={cfg?.outage ? "warn" : "ghost"}
                size="small"
                data-testid="btn-outage"
                onClick={() => void handleOutage()}
              >
                {cfg?.outage ? "End Outage" : "Simulate Outage"}
              </Button>
              <Button variant="ghost" size="small" data-testid="btn-reset" onClick={() => void handleReset()}>
                {t("Reset DB")}
              </Button>
            </div>
          </div>

          <DemoTrafficBar />
        </section>

        {/* 2. Connected Stations — Grouped into Intake Channels & Hospital Consoles */}
        <section aria-labelledby="st-h" className="space-y-6">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="st-h" className="m-0 text-[15px] font-semibold tracking-[-0.01em] text-(--c-e6edf3)">
              Stations
            </h2>
            <span className="text-[12.5px] text-(--c-656d76)">
              {t("Click any station name to open in a new tab, or scan QR from a phone or tablet")}
            </span>
          </div>

          <div className="space-y-5">
            <div className="space-y-2.5">
              <div className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-(--c-656d76)">
                Patient Intake &amp; Tracking
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {intakeStations.map(renderStationCard)}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-(--c-656d76)">
                {t("Hospital Operations")}
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {opsStations.map(renderStationCard)}
              </div>
            </div>
          </div>
        </section>

        {/* 3. Live Pipeline + Event Stream + System Status */}
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
          <div className="space-y-6">
            {/* Live Pipeline */}
            <section
              aria-labelledby="pipe-h"
              className="rounded-xl border border-(--c-ov)/[0.07] bg-(--c-161b22) p-5 sm:p-6"
            >
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 id="pipe-h" className="m-0 text-[15px] font-semibold text-(--c-e6edf3)">
                  {t("Live pipeline")}
                </h2>
                <div className="flex items-center gap-4 text-[12px] text-(--c-8b949e)">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-(--c-46b980)" /> Pass
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-(--c-d8a648)" /> Async / escalated
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-(--c-e05d5d)" /> Emergency blocked
                  </span>
                </div>
              </div>
              <LivePipelineSvg nodes={nodes} />
            </section>

            {/* Feature Status */}
            <section
              aria-labelledby="feat-h"
              data-testid="feature-panel"
              className="rounded-xl border border-(--c-ov)/[0.07] bg-(--c-161b22) p-5 sm:p-6"
            >
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="feat-h" className="m-0 text-[15px] font-semibold text-(--c-e6edf3)">
                  {t("Runtime capabilities")}
                </h2>
                {cfg && (
                  <span className="font-mono text-[12px] text-(--c-656d76) tabular-nums">
                    {(cfg.app_env || "dev").replace(/^\w/, (c) => c.toUpperCase())} ·{" "}
                    {cfg.demo_mode ? "Demo" : "Live"} · v{cfg.version}
                  </span>
                )}
              </div>

              {cfgError ? (
                <p className="rounded-lg border border-(--c-e05d5d)/30 bg-(--c-e05d5d)/10 px-3.5 py-2.5 text-[13.5px] font-medium text-(--c-f09090)">
                  {cfgError}
                </p>
              ) : !cfg ? (
                <p className="py-2 text-[13.5px] text-(--c-656d76)">{t("Loading /api/config")}…</p>
              ) : (
                <FeatureRows features={cfg.features} />
              )}

              <p className="mt-3 mb-0 text-[12.5px] text-(--c-656d76)">
                {t("No API keys are required locally — features without configured keys fall back to labelled simulations.")}
              </p>
            </section>
          </div>

          {/* Event Stream — Clean engineering log */}
          <section
            aria-labelledby="tick-h"
            className="flex flex-col rounded-xl border border-(--c-ov)/[0.07] bg-(--c-161b22) p-5 sm:p-6"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b border-(--c-ov)/[0.07] pb-3">
              <h2 id="tick-h" className="m-0 text-[15px] font-semibold text-(--c-e6edf3)">
                {t("Event stream")}
              </h2>
              <div className="flex items-center gap-1" role="tablist" aria-label={t("Filter events")}>
                {(
                  [
                    ["ALL", "All"],
                    ["ALERT", "Alerts"],
                    ["QUEUE", "Queue"],
                    ["AI", "AI"],
                  ] as const
                ).map(([tf, lbl]) => (
                  <button
                    key={tf}
                    type="button"
                    role="tab"
                    aria-selected={tickFilter === tf}
                    onClick={() => setTickFilter(tf)}
                    className={`cursor-pointer rounded-md border-0 px-2.5 py-1 text-[12.5px] font-medium transition ${
                      tickFilter === tf
                        ? "bg-(--c-ov)/[0.09] text-(--c-e6edf3)"
                        : "bg-transparent text-(--c-8b949e) hover:bg-(--c-ov)/[0.04] hover:text-(--c-e6edf3)"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <ol
              data-testid="ticker"
              aria-live="polite"
              className="m-0 max-h-[580px] flex-1 list-none divide-y divide-(--c-ov)/[0.05] overflow-auto p-0"
            >
              {visibleTicker.length === 0 ? (
                <li className="py-10 text-center text-[13px] text-(--c-656d76)">
                  {t("No events yet. Inject a scenario or use any station to watch live flow.")}
                </li>
              ) : (
                visibleTicker.map((item) => (
                  <li
                    key={item.id}
                    className={`flex items-baseline gap-3 border-l-2 px-2.5 py-2.5 text-[13px] leading-relaxed ${
                      item.severity === "EMERGENCY"
                        ? "border-l-(--c-e05d5d) bg-(--c-e05d5d)/[0.08] font-medium text-(--c-ffd4d4)"
                        : item.severity === "WARN"
                          ? "border-l-(--c-d8a648) bg-(--c-d8a648)/[0.06] text-(--c-e6edf3)"
                          : "border-l-transparent text-(--c-c9d1d9)"
                    }`}
                  >
                    <time className="w-[58px] shrink-0 font-mono text-[11.5px] text-(--c-656d76) tabular-nums">
                      {item.ts}
                    </time>
                    <span
                      className={`w-[58px] shrink-0 font-mono text-[10.5px] font-semibold uppercase tracking-wider ${
                        item.severity === "EMERGENCY"
                          ? "text-(--c-e05d5d)"
                          : item.severity === "WARN"
                            ? "text-(--c-d8a648)"
                            : "text-(--c-656d76)"
                      }`}
                    >
                      {item.ch}
                    </span>
                    <span className="min-w-0 flex-1">{item.cleanMsg}</span>
                    {item.latencyLabel && (
                      <span className="shrink-0 font-mono text-[11.5px] text-(--c-656d76) tabular-nums">
                        {item.latencyLabel}
                      </span>
                    )}
                  </li>
                ))
              )}
            </ol>
          </section>
        </section>
      </main>

      {qrStation && qrStation.path && (
        <Modal title={`Join ${t(qrStation.name)}`} onClose={() => setQrStation(null)}>
          <div className="space-y-4 text-center">
            <img
              alt={`QR code to join ${t(qrStation.name)}`}
              src={`${API_BASE}/api/qr?path=${encodeURIComponent(qrStation.path)}`}
              className="mx-auto block h-auto w-[min(260px,76vw)] rounded-xl bg-white p-3"
            />
            <p className="m-0 text-[13px] leading-relaxed text-(--c-8b949e)">
              Points to <span className="font-mono text-(--c-c9d1d9)">{qrStation.path}</span> on{" "}
              <span className="font-mono text-(--c-c9d1d9)">{t("FRONTEND_BASE_URL")}</span>. For phones on the same Wi-Fi,
              configure your machine&apos;s LAN IP in <span className="font-mono">{t(".env")}</span>.
            </p>
          </div>
        </Modal>
      )}

      <SplitFrameDrawer open={splitOpen} onClose={() => setSplitOpen(false)} />
    </PageShell>
  );
}
