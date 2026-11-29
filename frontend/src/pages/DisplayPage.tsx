import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../components/common/Button";
import { SvgIcon } from "../components/common/SvgIcon";
import { PageShell } from "../components/layout/PageShell";
import { OPD_COLORS } from "../constants/opd";
import { usePageMeta } from "../hooks/useBodyClass";
import { useDebouncedCallback } from "../hooks/useDebouncedCallback";
import { useWebSocket } from "../hooks/useWebSocket";
import { api } from "../services/api";
import { audioCtx, chime, speak, unlockAudio } from "../services/audio";
import type { DisplayAnnouncement, DisplayBoard, DisplayStateResponse } from "../types/api";

const STATUS_META: Record<string, { dot: string; textCls: string; labelHi: string; labelEn: string }> = {
  IN_OPD: {
    dot: "bg-[#46b980]",
    textCls: "text-[#8fd3ae]",
    labelHi: "डॉक्टर मौजूद",
    labelEn: "In OPD",
  },
  ON_BREAK: {
    dot: "bg-[#d8a648]",
    textCls: "text-[#e5bc69]",
    labelHi: "डॉक्टर ब्रेक पर",
    labelEn: "On Break",
  },
  CLOSED: {
    dot: "bg-[#e05d5d]",
    textCls: "text-[#f08b8b]",
    labelHi: "बंद",
    labelEn: "Closed",
  },
};

const IDLE_ANN_HI = "कृपया अपने टोकन नंबर की घोषणा सुनें";
const IDLE_ANN_EN = "Listen for your token announcement";

const IDLE_TEXT: Record<string, [string, string]> = {
  IN_OPD: ["प्रतीक्षा में", "Waiting for next call"],
  ON_BREAK: ["ब्रेक पर", "Doctor on short break"],
  CLOSED: ["बंद", "OPD closed for today"],
};

export default function DisplayPage() {
  usePageMeta("OPD Lobby Display", "tv", "hi");

  const [boards, setBoards] = useState<DisplayBoard[]>([]);
  const [audioOn, setAudioOn] = useState(false);
  const [overlayDismissed, setOverlayDismissed] = useState(false);
  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
  );
  const [activeAnn, setActiveAnn] = useState<{ token: number; room: string } | null>(null);
  const [calledOpd, setCalledOpd] = useState<{ code: string; seq: number } | null>(null);

  const audioOnRef = useRef(false);
  const lastSeqRef = useRef(0);
  const playingRef = useRef(false);
  const initedRef = useRef(false);
  const bootIdRef = useRef<string | null>(null);
  const queueRef = useRef<DisplayAnnouncement[]>([]);
  const seenRef = useRef<Set<number>>(new Set());
  const mountedRef = useRef(true);

  const syncBoot = useCallback((nextBoot?: string) => {
    if (!nextBoot) return;
    if (bootIdRef.current && bootIdRef.current !== nextBoot) {
      seenRef.current.clear();
      lastSeqRef.current = 0;
    }
    bootIdRef.current = nextBoot;
  }, []);

  const fetchState = useCallback(async () => {
    try {
      const d = await api<DisplayStateResponse>("/api/display/state");
      syncBoot(d.boot_id);
      if (!initedRef.current) {
        lastSeqRef.current = Math.max(lastSeqRef.current, d.last_announcement_seq);
        initedRef.current = true;
      }
      setBoards(d.boards);
    } catch {
      /* offline banner is shown by StatusBar/OfflineBanner */
    }
  }, [syncBoot]);

  const refresh = useDebouncedCallback(fetchState, 200);

  const pump = useCallback(async () => {
    if (playingRef.current) return;
    playingRef.current = true;
    while (queueRef.current.length && mountedRef.current) {
      const a = queueRef.current.shift()!;
      setCalledOpd({ code: a.opd_code, seq: a.seq });
      setActiveAnn({ token: a.token_number, room: a.room_number });

      if (audioOnRef.current) {
        if (a.chime !== false) await chime();
        for (let i = 0; i < (a.repeat || 2); i++) {
          if (!mountedRef.current) break;
          const line = a.line_hi || a.line_hinglish || "";
          await speak(line, { browserText: line });
        }
      } else {
        await new Promise((r) => window.setTimeout(r, 2500));
      }

      if (!mountedRef.current) break;
      await new Promise((r) => window.setTimeout(r, a.gap_ms ?? 4000));
      if (!mountedRef.current) break;
      setCalledOpd((cur) => (cur && cur.seq === a.seq ? null : cur));
    }
    if (mountedRef.current) {
      setActiveAnn(null);
    }
    playingRef.current = false;
  }, []);

  const enqueue = useCallback(
    (a: DisplayAnnouncement) => {
      if (!a || seenRef.current.has(a.seq)) return;
      seenRef.current.add(a.seq);
      if (seenRef.current.size > 500) {
        const keep = Array.from(seenRef.current).slice(-200);
        seenRef.current.clear();
        keep.forEach((x) => seenRef.current.add(x));
      }
      lastSeqRef.current = Math.max(lastSeqRef.current, a.seq);
      queueRef.current.push(a);
      queueRef.current.sort((x, y) => x.seq - y.seq);
      void pump();
    },
    [pump]
  );

  const catchUp = useCallback(async () => {
    if (!initedRef.current) return;
    try {
      const list = await api<DisplayAnnouncement[]>(
        `/api/display/announcements?after=${lastSeqRef.current}`
      );
      list.forEach(enqueue);
    } catch {
      /* offline */
    }
  }, [enqueue]);

  useEffect(() => {
    mountedRef.current = true;
    void fetchState();
    const clockTimer = window.setInterval(() => {
      setClock(new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }));
    }, 1000);
    const pollTimer = window.setInterval(() => void fetchState(), 30000);
    return () => {
      mountedRef.current = false;
      window.clearInterval(clockTimer);
      window.clearInterval(pollTimer);
    };
  }, [fetchState]);

  useWebSocket("display", {
    onOpen: () => {
      refresh();
      void catchUp();
    },
    onEvent: (e) => {
      if (e.type === "hello" && e.payload) syncBoot(e.payload.boot_id as string | undefined);
      if (e.type === "display_announce" && e.payload) {
        enqueue(e.payload as unknown as DisplayAnnouncement);
        refresh();
      }
      if (e.type === "queue_update") refresh();
    },
  });

  const handleEnableAudio = () => {
    audioCtx();
    unlockAudio();
    audioOnRef.current = true;
    setAudioOn(true);
    setOverlayDismissed(true);
    try {
      speechSynthesis.getVoices();
    } catch {
      /* no speech API */
    }
    void chime();
  };

  return (
    <PageShell title="Lobby display" showHome={false}>
      <div className="flex min-h-[calc(100vh-48px)] flex-col bg-[#0d1117] text-[#e6edf3]">
        {/* Crisp 20-foot TV Masthead */}
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] bg-[#131820] px-6 py-4">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-[clamp(1.25rem,2.1vw,1.8rem)] font-semibold leading-snug tracking-tight text-[#e6edf3]">
              OPD — कृपया अपने टोकन नंबर की प्रतीक्षा करें
            </h1>
            <p className="text-[13.5px] text-[#8b949e]">
              Please wait for your token number · Token numbers &amp; rooms only (no names shown)
            </p>
          </div>

          <div className="flex items-center gap-5">
            {audioOn ? (
              <span className="inline-flex items-center gap-2 text-[13px] font-medium text-[#5ac48d]">
                <span className="h-2 w-2 rounded-full bg-[#46b980]" /> Audio active
              </span>
            ) : (
              overlayDismissed && (
                <button
                  type="button"
                  onClick={handleEnableAudio}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.05] px-3 py-1.5 text-[12.5px] font-medium text-[#c9d1d9] hover:border-[#4ca3a8] hover:text-white"
                >
                  <SvgIcon name="volume" size={14} /> Enable Audio
                </button>
              )
            )}
            <span className="font-mono text-[clamp(1.4rem,2.3vw,2.1rem)] font-semibold text-[#e6edf3] tabular-nums">
              {clock}
            </span>
          </div>
        </header>

        {/* OPD Boards Grid */}
        <section
          data-testid="boards"
          aria-live="polite"
          className="grid flex-1 grid-cols-1 content-stretch gap-4 p-5 sm:grid-cols-2 lg:grid-cols-5 lg:p-6"
        >
          {boards.map((b) => {
            const col = OPD_COLORS[b.opd_code]?.color || b.line_color || "#4ca3a8";
            const isCalled = calledOpd?.code === b.opd_code;
            const isClosed = b.doctor_status === "CLOSED";
            const [hiIdle, enIdle] = IDLE_TEXT[b.doctor_status] || IDLE_TEXT.IN_OPD;
            const hasToken = b.now_serving !== null && b.now_serving !== undefined;
            const stMeta = STATUS_META[b.doctor_status];

            return (
              <article
                key={b.opd_code}
                id={`b-${b.opd_code}`}
                data-testid={`board-${b.opd_code}`}
                style={{ borderTopColor: col }}
                className={`flex flex-col justify-between rounded-2xl border border-t-[5px] border-white/[0.08] bg-[#151a22] p-5 transition sm:p-6 ${
                  isCalled ? "animate-call-flash" : ""
                } ${isClosed && !hasToken ? "opacity-60" : ""}`}
              >
                {/* OPD Heading */}
                <div className="flex flex-col gap-1.5">
                  <h2 className="text-[clamp(1.25rem,1.9vw,1.65rem)] font-semibold leading-snug text-[#e6edf3]">
                    {b.name_hi}
                  </h2>
                  <div className="text-[13.5px] text-[#8b949e]">
                    {b.name_en} · Room {b.room_number}
                  </div>
                </div>

                {/* Now Serving Hero */}
                <div className="my-6 flex flex-col gap-2">
                  <div
                    data-testid={`now-${b.opd_code}`}
                    className={
                      hasToken
                        ? "font-mono text-[clamp(3.4rem,5.6vw,5.8rem)] font-bold leading-none text-[#f6f9fc] tabular-nums"
                        : "text-[clamp(1.35rem,1.9vw,1.75rem)] font-semibold leading-snug text-[#656d76]"
                    }
                  >
                    {hasToken ? b.now_serving : hiIdle}
                  </div>

                  <div
                    className={
                      hasToken
                        ? "text-[clamp(1.05rem,1.5vw,1.4rem)] font-semibold text-[#e5bc69]"
                        : "text-[13.5px] text-[#656d76]"
                    }
                  >
                    {hasToken ? `→ कमरा ${b.room_number} · Room ${b.room_number}` : enIdle}
                  </div>

                  {stMeta && (
                    <div
                      className={`mt-2 inline-flex items-center gap-2 text-[13px] font-medium ${stMeta.textCls}`}
                    >
                      <span className={`h-2 w-2 shrink-0 rounded-full ${stMeta.dot}`} />
                      <span>
                        {stMeta.labelHi} · {stMeta.labelEn}
                      </span>
                    </div>
                  )}
                </div>

                {/* Up Next Footer */}
                <div className="flex flex-col gap-2 border-t border-white/[0.07] pt-3.5">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#656d76]">
                    Up next
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {b.up_next.length ? (
                      b.up_next.map((n) => (
                        <b
                          key={n}
                          className="rounded-lg border border-white/[0.09] bg-[#1c222b] px-2.5 py-1 font-mono text-[15px] font-semibold text-[#e6edf3] tabular-nums"
                        >
                          {n}
                        </b>
                      ))
                    ) : (
                      <span className="text-[14px] text-[#656d76]">—</span>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </section>

        {/* Now Announcing Spotlight Footer */}
        <footer
          className={`flex min-h-[58px] items-center justify-between gap-4 border-t px-6 py-3 transition ${
            activeAnn
              ? "border-[#d8a648]/35 bg-[#1b1811]"
              : "border-white/[0.07] bg-[#131820]"
          }`}
        >
          <div
            data-testid="now-announcing"
            className={
              activeAnn
                ? "flex items-center gap-3 text-[clamp(1.05rem,1.7vw,1.4rem)] font-semibold text-[#f2cf7c]"
                : "flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[14px] text-[#656d76]"
            }
          >
            {activeAnn ? (
              <>
                <SvgIcon name="volume" size={20} className="text-[#e5bc69]" />
                <span>
                  Token {activeAnn.token} → कमरा / Room {activeAnn.room}
                </span>
              </>
            ) : (
              <>
                <span className="text-[#8b949e]">{IDLE_ANN_HI}</span>
                <span>·</span>
                <span>{IDLE_ANN_EN}</span>
              </>
            )}
          </div>
        </footer>

        {/* 1-Tap Audio Unlock Overlay */}
        {!audioOn && !overlayDismissed && (
          <div className="fixed inset-0 z-30 flex flex-col items-center justify-center gap-5 bg-[#0d1117]/90 p-6 text-center backdrop-blur-sm">
            <div className="flex max-w-[460px] flex-col gap-3">
              <p className="text-[18px] font-semibold leading-[1.6] text-[#e6edf3]">
                टोकन की आवाज़ चालू करने के लिए एक बार क्लिक करें
              </p>
              <p className="text-[14px] leading-relaxed text-[#8b949e]">
                Browsers require one click to allow automatic Hindi chime &amp; token announcements on the TV.
              </p>
            </div>
            <Button
              variant="primary"
              size="huge"
              data-testid="btn-enable-audio"
              onClick={handleEnableAudio}
              className="min-w-[260px]"
            >
              <SvgIcon name="volume" size={22} /> Enable Audio / आवाज़ चालू करें
            </Button>
            <button
              type="button"
              onClick={() => setOverlayDismissed(true)}
              className="cursor-pointer border-0 bg-transparent p-1 text-[13px] text-[#656d76] transition hover:text-[#c9d1d9]"
            >
              Continue muted (display only)
            </button>
          </div>
        )}
      </div>
    </PageShell>
  );
}
