import { useCallback, useEffect, useState } from "react";
import { useToast } from "../../context/ToastContext";
import { useT } from "../../i18n";
import { api } from "../../services/api";
import { errText } from "../../utils/format";
import { Button } from "../common/Button";

interface TrafficStatus {
  running: boolean;
  bot_doctors: number;
  bot_staff: number;
  bot_patients_today: number;
  bot_waiting: number;
  real_waiting: number;
}

/** Admin: bot doctors, staff and patients keep every screen busy for a demo. Real users always go first. */
export function DemoTrafficBar() {
  const t = useT();
  const toast = useToast();
  const [st, setSt] = useState<TrafficStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<TrafficStatus>("/api/demo/traffic").then(setSt).catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const id = window.setInterval(load, 5000);
    return () => window.clearInterval(id);
  }, [load]);

  const act = async (path: "start" | "stop" | "clear") => {
    if (path === "clear" && !window.confirm(t("Remove all demo bots and their patients? Real data stays."))) return;
    setBusy(true);
    try {
      setSt(await api<TrafficStatus>(`/api/demo/traffic/${path}`, { method: "POST" }));
      toast(
        path === "start" ? t("Demo traffic started") : path === "stop" ? t("Demo traffic stopped") : t("Demo data removed"),
        "ok"
      );
    } catch (e) {
      toast(errText(e), "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="demo-traffic"
      className="flex flex-wrap items-center gap-3 rounded-xl border border-(--c-ov)/[0.07] bg-(--c-161b22) px-4 py-3"
    >
      <div className="flex min-w-[240px] flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-[14px] font-semibold text-(--c-e6edf3)">
          <span className={`h-2 w-2 rounded-full ${st?.running ? "bg-(--c-46b980)" : "bg-(--c-656d76)"}`} />
          {t("Demo traffic")} · {st?.running ? t("running") : t("off")}
        </span>
        <span data-testid="demo-traffic-status" className="text-[12.5px] text-(--c-8b949e) tabular-nums">
          {st
            ? t("{d} bot doctors · {s} bot staff · {p} bot patients today · {w} waiting · real patients waiting: {r}", {
                d: st.bot_doctors,
                s: st.bot_staff,
                p: st.bot_patients_today,
                w: st.bot_waiting,
                r: st.real_waiting,
              })
            : "…"}
        </span>
        <span className="text-[12px] text-(--c-656d76)">
          {t("Bots fill every screen; real patients always go first and are never texted about bots.")}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          variant={st?.running ? "warn" : "primary"}
          size="small"
          disabled={busy || !st}
          data-testid="btn-traffic"
          onClick={() => void act(st?.running ? "stop" : "start")}
        >
          {st?.running ? t("Stop demo traffic") : t("Start demo traffic")}
        </Button>
        <Button
          variant="ghost"
          size="small"
          disabled={busy || !st || (st.bot_doctors === 0 && st.bot_staff === 0)}
          data-testid="btn-traffic-clear"
          onClick={() => void act("clear")}
        >
          {t("Remove demo data")}
        </Button>
      </div>
    </div>
  );
}
