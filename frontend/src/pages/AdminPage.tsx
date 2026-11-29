import { useCallback, useEffect, useState } from "react";
import { BarBreakdownTable } from "../components/common/BarBreakdownTable";
import { Button } from "../components/common/Button";
import { OpdDot } from "../components/common/OpdDot";
import { SvgIcon } from "../components/common/SvgIcon";
import { PageShell } from "../components/layout/PageShell";
import { CHANNEL_LABELS, RULE_SOURCE_LABELS } from "../constants/opd";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useDebouncedCallback } from "../hooks/useDebouncedCallback";
import { useWebSocket } from "../hooks/useWebSocket";
import { api, loadConfig } from "../services/api";
import type { AdminMetricsResponse } from "../types/api";
import { errText } from "../utils/format";

const LLM_LABELS: Record<string, string> = {
  READY: "AI Ready",
  FALLBACK: "Template Fallback",
  PENDING: "Pending",
  SKIPPED: "Skipped",
};

const DOC_STATUS: Record<string, { dot: string; label: string; textCls: string }> = {
  IN_OPD: { dot: "bg-[#46b980]", label: "In OPD", textCls: "text-[#c9d1d9]" },
  ON_BREAK: { dot: "bg-[#d8a648]", label: "On Break", textCls: "text-[#e5bc69]" },
  CLOSED: { dot: "bg-[#656d76]", label: "Closed", textCls: "text-[#656d76]" },
};

const pct = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`;

export default function AdminPage() {
  usePageMeta("OPD Superintendent Dashboard", undefined, "en");
  const toast = useToast();
  const { ensureStaff } = useAuth();

  const [ready, setReady] = useState(false);
  const [metrics, setMetrics] = useState<AdminMetricsResponse | null>(null);
  const [updatedLabel, setUpdatedLabel] = useState("Loading…");
  const [purging, setPurging] = useState(false);

  const fetchMetrics = useCallback(async () => {
    try {
      const m = await api<AdminMetricsResponse>("/api/admin/metrics");
      setMetrics(m);
      setUpdatedLabel(`${m.service_date} · updated ${new Date().toLocaleTimeString()}`);
    } catch (e: unknown) {
      if ((e as { status?: number })?.status !== 401) {
        toast(errText(e), "bad");
      }
    }
  }, [toast]);

  const refresh = useDebouncedCallback(fetchMetrics, 500);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await ensureStaff(await loadConfig());
        if (!active) return;
        setReady(true);
        void fetchMetrics();
      } catch (e: unknown) {
        if ((e as { message?: string })?.message !== "staff_locked") {
          toast(`Server unreachable — ${errText(e)}`, "bad");
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [ensureStaff, fetchMetrics, toast]);

  useEffect(() => {
    if (!ready) return;
    const id = window.setInterval(() => void fetchMetrics(), 15000);
    return () => window.clearInterval(id);
  }, [fetchMetrics, ready]);

  useWebSocket(
    "admin",
    {
      onOpen: refresh,
      onEvent: (e) => {
        if (["queue_update", "emergency_alert", "llm_update"].includes(e.type)) refresh();
      },
    },
    ready
  );

  const handlePurge = async () => {
    setPurging(true);
    try {
      const r = await api<{ audio_deleted: number }>("/api/admin/retention/run", { method: "POST" });
      toast(`Purge ran: ${r.audio_deleted} audio clips deleted`, "ok");
      refresh();
    } catch (e) {
      toast(errText(e), "bad");
    } finally {
      setPurging(false);
    }
  };

  const depthValues = metrics ? Object.values(metrics.queue_depth) : [];
  const sum = (k: "waiting" | "in_consult" | "completed") =>
    depthValues.reduce((a, d) => a + d[k], 0);
  const maxDepth = Math.max(
    1,
    ...depthValues.map((d) => d.waiting + d.in_consult + d.absent + d.completed)
  );

  const kpis = metrics
    ? [
        { label: "Waiting now", value: sum("waiting"), sub: "Active tokens in queues", valCls: "text-[#e6edf3]" },
        { label: "In consultation", value: sum("in_consult"), sub: "Currently called", valCls: "text-[#e6edf3]" },
        { label: "Completed today", value: sum("completed"), sub: "Consultations finished", valCls: "text-[#5ac48d]" },
        {
          label: "Red flags caught",
          value: metrics.red_flags.total,
          sub: "Bypassed OPD queues",
          valCls: metrics.red_flags.total ? "text-[#e05d5d]" : "text-[#e6edf3]",
        },
        {
          label: "Override rate",
          value: pct(metrics.override.override_rate),
          sub: `${metrics.override.overridden}/${metrics.override.confirmed} confirmed`,
          valCls: "text-[#e5bc69]",
        },
      ]
    : [];

  return (
    <PageShell title="Admin">
      <main className="mx-auto flex max-w-[1320px] flex-col gap-7 px-4 py-7 sm:px-6 sm:py-8">
        {/* Clean page header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#e6edf3]">
              Superintendent analytics
            </h1>
            <p className="text-[14px] text-[#8b949e]">
              Live operational pulse — wait times measured strictly from counter check-in.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="font-mono text-[12.5px] text-[#656d76] tabular-nums">{updatedLabel}</span>
            <Button variant="ghost" size="small" onClick={() => void fetchMetrics()} title="Refresh metrics now">
              <SvgIcon name="refresh" size={14} /> Refresh
            </Button>
          </div>
        </div>

        {/* Calm KPI Strip */}
        <section
          data-testid="kpis"
          className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5"
        >
          {kpis.map((k) => (
            <div
              key={k.label}
              className="flex flex-col gap-1.5 rounded-xl border border-white/[0.08] bg-[#161b22] p-5"
            >
              <div className="text-[12.5px] font-medium text-[#8b949e]">{k.label}</div>
              <div className={`text-[30px] font-semibold leading-tight tabular-nums ${k.valCls}`}>
                {k.value}
              </div>
              <div className="text-[12px] text-[#656d76]">{k.sub}</div>
            </div>
          ))}
        </section>

        {/* Live Queue Depth per OPD */}
        <section className="flex flex-col gap-4 rounded-2xl border border-white/[0.08] bg-[#161b22] p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[15px] font-semibold text-[#e6edf3]">Live queue depth per OPD</h2>
            <div className="flex flex-wrap gap-4 text-[12px] text-[#8b949e]">
              <span className="inline-flex items-center gap-1.5">
                <i className="inline-block h-2 w-2 rounded-full bg-[#62a0d8]" /> Waiting
              </span>
              <span className="inline-flex items-center gap-1.5">
                <i className="inline-block h-2 w-2 rounded-full bg-[#9b82d6]" /> In consult
              </span>
              <span className="inline-flex items-center gap-1.5">
                <i className="inline-block h-2 w-2 rounded-full bg-[#d8a648]" /> Absent
              </span>
              <span className="inline-flex items-center gap-1.5">
                <i className="inline-block h-2 w-2 rounded-full bg-[#46b980]" /> Completed
              </span>
            </div>
          </div>

          <div data-testid="depth" className="overflow-x-auto">
            {metrics && (
              <table className="w-full border-collapse text-[13.5px]">
                <thead>
                  <tr className="border-b border-white/[0.08] text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-[#656d76]">
                    <th className="py-2.5 pr-4">OPD</th>
                    <th className="px-4 py-2.5">Distribution</th>
                    <th className="px-4 py-2.5">Avg wait (check-in → call)</th>
                    <th className="py-2.5 pl-4 text-right">Doctor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {Object.entries(metrics.queue_depth).map(([code, d]) => {
                    const docSt = DOC_STATUS[d.doctor_status] || {
                      dot: "bg-[#656d76]",
                      label: d.doctor_status,
                      textCls: "text-[#8b949e]",
                    };
                    return (
                      <tr key={code} data-testid={`depth-${code}`}>
                        <td className="py-3.5 pr-4">
                          <span className="inline-flex items-center gap-2 font-semibold text-[#e6edf3]">
                            <OpdDot code={code} />
                            {code}
                          </span>
                        </td>
                        <td className="min-w-[260px] px-4 py-3.5">
                          <div
                            title={`${d.waiting} waiting, ${d.in_consult} in consult, ${d.absent} absent, ${d.completed} completed`}
                            className="flex h-2 overflow-hidden rounded-full bg-white/[0.06]"
                          >
                            <span className="block h-full bg-[#62a0d8]" style={{ width: `${(d.waiting / maxDepth) * 100}%` }} />
                            <span className="block h-full bg-[#9b82d6]" style={{ width: `${(d.in_consult / maxDepth) * 100}%` }} />
                            <span className="block h-full bg-[#d8a648]" style={{ width: `${(d.absent / maxDepth) * 100}%` }} />
                            <span className="block h-full bg-[#46b980]" style={{ width: `${(d.completed / maxDepth) * 100}%` }} />
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-3 text-[12px] text-[#656d76] tabular-nums">
                            <span><b className="font-medium text-[#c9d1d9]">{d.waiting}</b> waiting</span>
                            <span><b className="font-medium text-[#c9d1d9]">{d.in_consult}</b> in consult</span>
                            <span><b className="font-medium text-[#c9d1d9]">{d.absent}</b> absent</span>
                            <span><b className="font-medium text-[#c9d1d9]">{d.completed}</b> done</span>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-[13px] text-[#c9d1d9] tabular-nums">
                          {d.avg_wait_min === null ? "—" : `${d.avg_wait_min} min (${d.called_count} called)`}
                        </td>
                        <td className="py-3.5 pl-4 text-right">
                          <span className={`inline-flex items-center gap-1.5 text-[13px] ${docSt.textCls}`}>
                            <span className={`h-1.5 w-1.5 rounded-full ${docSt.dot}`} />
                            {docSt.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          {metrics && <p className="text-[12.5px] text-[#656d76]">{metrics.wait_time_note}</p>}
        </section>

        {/* Bottom 2x2 Analytics Grid */}
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <section className="flex flex-col gap-3 rounded-2xl border border-white/[0.08] bg-[#161b22] p-5 sm:p-6">
            <h2 className="text-[15px] font-semibold text-[#e6edf3]">Channel split</h2>
            {metrics && <BarBreakdownTable data={metrics.channel_split} labelMap={CHANNEL_LABELS} />}
          </section>

          <section className="flex flex-col gap-4 rounded-2xl border border-white/[0.08] bg-[#161b22] p-5 sm:p-6">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-[#e6edf3]">Red-flag casualty alerts</h2>
              {metrics && (
                <span
                  className={`font-mono text-[12.5px] font-medium ${
                    metrics.red_flags.total ? "text-[#e05d5d]" : "text-[#5ac48d]"
                  }`}
                >
                  {metrics.red_flags.total} caught today
                </span>
              )}
            </div>

            {metrics && metrics.red_flags.total === 0 ? (
              <p className="py-3 text-[13.5px] text-[#656d76]">
                No red-flag emergencies recorded today.
              </p>
            ) : (
              metrics && (
                <div className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1">
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#656d76]">
                      By channel
                    </h3>
                    <BarBreakdownTable data={metrics.red_flags.by_channel} labelMap={CHANNEL_LABELS} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#656d76]">
                      By rule pass
                    </h3>
                    <BarBreakdownTable data={metrics.red_flags.by_source} labelMap={RULE_SOURCE_LABELS} />
                  </div>
                </div>
              )
            )}
          </section>

          <section
            data-testid="override"
            className="flex flex-col gap-3.5 rounded-2xl border border-white/[0.08] bg-[#161b22] p-5 sm:p-6"
          >
            <h2 className="text-[15px] font-semibold text-[#e6edf3]">Clerk override rate</h2>
            {metrics && (
              <>
                <div className="text-[36px] font-semibold leading-none text-[#e6edf3] tabular-nums">
                  {pct(metrics.override.override_rate)}
                </div>
                <p className="text-[13.5px] text-[#8b949e]">
                  {metrics.override.overridden} of {metrics.override.confirmed} confirmed intakes had final
                  OPD ≠ suggested OPD.
                </p>
                <p
                  data-testid="override-note"
                  className="rounded-xl border border-white/[0.07] bg-[#12171e] px-4 py-3 text-[13px] leading-relaxed text-[#c9d1d9]"
                >
                  {metrics.override.note}
                </p>
              </>
            )}
          </section>

          <section
            data-testid="retention"
            className="flex flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#161b22] p-5 sm:p-6"
          >
            <div className="flex flex-col gap-3">
              <h2 className="text-[15px] font-semibold text-[#e6edf3]">Data retention &amp; AI health</h2>
              {metrics && (
                <dl className="divide-y divide-white/[0.06] text-[13.5px]">
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#8b949e]">Stored audio clips</dt>
                    <dd data-testid="clips" className="font-mono font-semibold text-[#e6edf3] tabular-nums">
                      {metrics.retention.audio_clips}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#8b949e]">Storage</dt>
                    <dd className="font-mono text-[#c9d1d9] tabular-nums">
                      {(metrics.retention.audio_bytes / 1024).toFixed(1)} KB
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#8b949e]">Oldest clip</dt>
                    <dd className="font-mono text-[#c9d1d9] tabular-nums">
                      {metrics.retention.oldest_clip_at || "—"}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#8b949e]">Auto-deletion policy</dt>
                    <dd className="font-mono text-[#c9d1d9] tabular-nums">
                      {metrics.retention.policy_days} days
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#8b949e]">AI path</dt>
                    <dd className="text-[#c9d1d9]">
                      {metrics.ai.demo_mode
                        ? "Demo simulation"
                        : metrics.ai.configured
                          ? "Live local AI"
                          : "Not configured"}
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <dt className="text-[#8b949e]">LLM briefs</dt>
                    <dd className="font-mono text-[12.5px] text-[#c9d1d9] tabular-nums">
                      {Object.keys(metrics.llm_status).length
                        ? Object.entries(metrics.llm_status)
                            .map(([k, v]) => `${LLM_LABELS[k] || k}: ${v}`)
                            .join(" · ")
                        : "—"}
                    </dd>
                  </div>
                </dl>
              )}
            </div>

            <div>
              <Button
                variant="default"
                size="default"
                disabled={purging}
                data-testid="btn-purge"
                onClick={() => void handlePurge()}
              >
                {purging ? "Running purge…" : "Run purge job now"}
              </Button>
            </div>
          </section>
        </div>
      </main>
    </PageShell>
  );
}
