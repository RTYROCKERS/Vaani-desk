import { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { OpdDot } from "../components/common/OpdDot";
import { TrackPharmacyCard } from "../components/pharmacy/TrackPharmacyCard";
import { PageShell } from "../components/layout/PageShell";
import { OPD_COLORS } from "../constants/opd";
import { usePageMeta } from "../hooks/useBodyClass";
import { useDebouncedCallback } from "../hooks/useDebouncedCallback";
import { useWebSocket } from "../hooks/useWebSocket";
import { api } from "../services/api";
import type { TrackResponse } from "../types/api";

import { opdName, useI18n, wayfinding } from "../i18n";
const STATUS_META: Record<string, { dot: string; textCls: string; label: string }> = {
  IN_OPD: { dot: "bg-(--c-46b980)", textCls: "text-(--c-8fd3ae)", label: "Doctor in OPD" },
  ON_BREAK: { dot: "bg-(--c-d8a648)", textCls: "text-(--c-e5bc69)", label: "Doctor on break" },
  CLOSED: { dot: "bg-(--c-e05d5d)", textCls: "text-(--c-f08b8b)", label: "OPD closed" },
};

const STAGE_COPY: Record<string, string> = {
  WAITING: "Waiting in queue",
  CALLING: "Your token is being called — go to the room now",
  IN_CONSULT: "In consultation",
  ABSENT: "Marked absent — please tell the door attendant",
  COMPLETED: "Consultation completed",
  EXPIRED: "Token expired (end of day)",
  SCHEDULED: "Scheduled for tomorrow (priority)",
  REMOVED_EMERGENCY: "Please go to the Emergency ward immediately",
  PRE_BOOKED: "Booked — please check in at the registration counter",
  LAPSED: "Booking lapsed — please visit the registration counter",
  NOT_CHECKED_IN: "Please visit the registration counter",
};

export default function TrackPage() {
  const { t, lang } = useI18n();
  usePageMeta("Queue Tracker");

  const { slug: paramSlug } = useParams<{ slug?: string }>();
  const [searchParams] = useSearchParams();
  const slug = (paramSlug || searchParams.get("s") || "").trim();

  const [data, setData] = useState<TrackResponse | null>(null);
  const [errorKind, setErrorKind] = useState<"" | "missing" | "invalid" | "not_found">("");

  const fetchTrack = useCallback(async () => {
    if (!slug) {
      setData(null);
      setErrorKind("missing");
      return;
    }
    if (!/^[A-Za-z0-9_-]{8,32}$/.test(slug)) {
      setData(null);
      setErrorKind("invalid");
      return;
    }
    try {
      const res = await api<TrackResponse>(`/api/track/${slug}`);
      setErrorKind("");
      setData(res);
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 404) {
        setData(null);
        setErrorKind("not_found");
      }
    }
  }, [slug]);

  const debouncedLoad = useDebouncedCallback(fetchTrack, 800);

  useEffect(() => {
    void fetchTrack();
    const id = window.setInterval(() => void fetchTrack(), 60000);
    return () => window.clearInterval(id);
  }, [fetchTrack]);

  useWebSocket("track", {
    onOpen: debouncedLoad,
    onEvent: (e) => {
      if (e.type === "queue_update") debouncedLoad();
    },
  });

  const col = data ? OPD_COLORS[data.opd_code]?.color || "#4ca3a8" : "#4ca3a8";
  const borderColor = data?.stage === "REMOVED_EMERGENCY" ? "#a62020" : col;
  const statusMeta = (data && STATUS_META[data.doctor_status]) || {
    dot: "bg-(--c-656d76)",
    textCls: "text-(--c-8b949e)",
    label: data?.doctor_status || "",
  };
  const isTurn = data?.stage === "CALLING" || data?.stage === "IN_CONSULT";
  const aheadText =
    data?.patients_ahead === 0
      ? data.stage === "WAITING"
        ? t("You are next")
        : t("Your turn")
      : data?.patients_ahead === 1
        ? t("1 patient ahead of you")
        : t("{n} patients ahead of you", { n: data?.patients_ahead ?? "" });

  const stageKey = data ? STAGE_COPY[data.stage] || data.stage : null;

  return (
    <PageShell title="Queue tracker" showHome={false}>
      <main className="mx-auto flex min-h-[calc(100vh-48px)] max-w-[480px] flex-col justify-center px-4 py-8">
        <section
          data-testid="track-card"
          aria-live="polite"
          style={{ borderTopColor: borderColor }}
          className="flex flex-col gap-5 rounded-2xl border border-t-4 border-(--c-ov)/[0.08] bg-(--c-161b22) p-6 text-center sm:p-8"
        >
          {errorKind === "missing" ? (
            <div className="flex flex-col gap-3 py-4">
              <p className="text-[17px] font-semibold leading-[1.6] text-(--c-e6edf3)">
                {t("Scan the QR code on your slip to see your live queue")}
              </p>
              <p className="text-[14px] leading-relaxed text-(--c-8b949e)">
                {t("Scan the QR code printed on your hospital slip (or open your booking link) to see your live queue position.")}
              </p>
            </div>
          ) : errorKind === "invalid" || errorKind === "not_found" ? (
            <div className="flex flex-col gap-2 rounded-xl border border-(--c-e05d5d)/30 bg-(--c-e05d5d)/10 px-4 py-4 text-(--c-f09090)">
              <p className="text-[15px] font-semibold">
                {errorKind === "invalid" ? "Invalid tracker link." : "Tracker not found."}
              </p>
              <p className="text-[13px] text-(--c-f09090)/85">
                {t("Please scan the QR code on your OPD slip again or check at Counter 1.")}
              </p>
            </div>
          ) : !data ? (
            <p className="py-8 text-[14px] text-(--c-656d76)">{t("Loading live queue position…")}</p>
          ) : data.stage === "REMOVED_EMERGENCY" ? (
            <div role="alert" className="flex flex-col gap-3 rounded-xl bg-(--c-9e1b1b) px-5 py-6 text-white">
              <h2 className="text-[22px] font-bold text-white">{t("Emergency — Go to Casualty Now")}</h2>
              <p className="text-[16px] leading-[1.7] text-(--c-fff2f2)">
                {t(STAGE_COPY.REMOVED_EMERGENCY)}
              </p>
              <p data-testid="track-stage" className="text-[14.5px] text-(--c-ov)/90">
                {STAGE_COPY.REMOVED_EMERGENCY}
              </p>
            </div>
          ) : (
            <>
              {/* OPD Identity */}
              <div className="flex flex-col gap-1.5">
                <div className="text-[18px] font-semibold leading-snug text-(--c-e6edf3)">
                  {opdName(data, lang, t)}
                </div>
                {lang !== "en" && <div className="text-[13.5px] text-(--c-8b949e)">{data.opd_name_en}</div>}
              </div>

              {/* Token Number */}
              {data.token_number ? (
                <div
                  data-testid="track-token"
                  style={{ color: col }}
                  className="font-mono text-[clamp(3rem,14vw,4.4rem)] font-bold leading-none tracking-tight tabular-nums"
                >
                  Token {data.token_number}
                </div>
              ) : (
                <div className="text-[14px] font-semibold text-(--c-5bb3b8)">
                  {data.stage === "PRE_BOOKED" ? "Pre-Booked (Not Checked In)" : data.stage}
                </div>
              )}

              {/* Primary Focus: Patients Ahead */}
              {data.patients_ahead !== null && data.patients_ahead !== undefined && (
                <div
                  className={`rounded-xl border px-4 py-4 ${
                    isTurn
                      ? "border-(--c-46b980)/30 bg-(--c-46b980)/10"
                      : "border-(--c-4ca3a8)/25 bg-(--c-4ca3a8)/[0.08]"
                  }`}
                >
                  <div
                    data-testid="track-ahead"
                    className={`text-[clamp(1.35rem,5.5vw,1.9rem)] font-bold leading-snug ${
                      isTurn ? "text-(--c-5ac48d)" : "text-(--c-5bb3b8)"
                    }`}
                  >
                    {aheadText}
                  </div>
                </div>
              )}

              {/* Wayfinding Sign */}
              <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl bg-(--c-12171e) px-4 py-3 text-[15px] font-medium text-(--c-e6edf3)">
                <OpdDot code={data.opd_code} />
                <span>
                  {t("Room {room}", { room: data.room_number })} — {wayfinding(data.wayfinding_hi, lang, t)}
                </span>
                {data.doctor_name && <span className="w-full text-center">{t("Doctor")}: {data.doctor_name}</span>}
              </div>

              {/* Doctor Status & Stage */}
              <div className="flex flex-col items-center gap-2.5 pt-1">
                <div
                  data-testid="track-doctor-status"
                  className={`inline-flex items-center gap-2 text-[13.5px] font-medium ${statusMeta.textCls}`}
                >
                  <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
                  {t(statusMeta.label)}
                </div>

                {stageKey && (
                  <div data-testid="track-stage" className="flex flex-col gap-1.5">
                    <p className="text-[15.5px] font-medium leading-[1.65] text-(--c-e6edf3)">{t(stageKey)}</p>
                    {lang !== "en" && <p className="text-[13.5px] text-(--c-8b949e)">{stageKey}</p>}
                  </div>
                )}
              </div>

              {data.checkin_cutoff_at && (
                <p className="rounded-lg border border-(--c-ov)/[0.07] bg-(--c-12171e) px-4 py-3 text-[13.5px] text-(--c-c9d1d9)">
                  Check in at the counter before{" "}
                  <strong className="font-mono text-(--c-e6edf3)">
                    {String(data.checkin_cutoff_at).slice(11, 16)}
                  </strong>{" "}
                  today.
                </p>
              )}

              {data.referral && (
                <p
                  data-testid="track-referral"
                  className="rounded-lg border border-(--c-7ea9d1)/25 bg-(--c-7ea9d1)/[0.08] px-4 py-3 text-[13.5px] text-(--c-b5d3ec)"
                >
                  Referred {data.referral.from_opd} → {data.referral.to_opd}
                  {data.referral.next_day ? " (OPD closed: tomorrow, priority)" : ""} — no re-registration
                  needed.
                </p>
              )}

              {data.next_stops && data.next_stops.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-(--c-ov)/[0.07] pt-4 text-start">
                  <div className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-(--c-656d76)">
                    {t("Next stops after consultation")}
                  </div>
                  {data.next_stops.map((s) => (
                    <div
                      key={s}
                      className="rounded-lg border border-(--c-46b980)/25 bg-(--c-46b980)/10 px-3.5 py-2.5 text-[14px] font-medium text-(--c-8fd3ae)"
                    >
                      {s}
                    </div>
                  ))}
                </div>
              )}

              {data.pharmacy && <TrackPharmacyCard slug={slug} pharmacy={data.pharmacy} onChange={() => void fetchTrack()} />}

              <div className="border-t border-(--c-ov)/[0.06] pt-3 text-[12px] text-(--c-656d76)">
                {t("Updates automatically — no need to refresh")}
              </div>
            </>
          )}
        </section>

        <p className="mt-4 text-center text-[12.5px] leading-relaxed text-(--c-656d76)">
          {t("No medical details, no personal names, no medicines and no time estimates are shown on this page. Keep this link")}
          private.
        </p>
      </main>
    </PageShell>
  );
}
