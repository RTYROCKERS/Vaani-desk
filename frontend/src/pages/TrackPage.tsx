import { useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { OpdDot } from "../components/common/OpdDot";
import { TrackPharmacyCard } from "../components/pharmacy/TrackPharmacyCard";
import { PageShell } from "../components/layout/PageShell";
import { OPD_COLORS } from "../constants/opd";
import { usePageMeta } from "../hooks/useBodyClass";
import { useDebouncedCallback } from "../hooks/useDebouncedCallback";
import { useWebSocket } from "../hooks/useWebSocket";
import { api } from "../services/api";
import type { TrackResponse } from "../types/api";

const STATUS_META: Record<string, { dot: string; textCls: string; label: string }> = {
  IN_OPD: { dot: "bg-[#46b980]", textCls: "text-[#8fd3ae]", label: "Doctor in OPD · डॉक्टर मौजूद" },
  ON_BREAK: { dot: "bg-[#d8a648]", textCls: "text-[#e5bc69]", label: "Doctor on Break · डॉक्टर ब्रेक पर" },
  CLOSED: { dot: "bg-[#e05d5d]", textCls: "text-[#f08b8b]", label: "OPD closed · बंद" },
};

const STAGE_COPY: Record<string, { hi?: string; en: string }> = {
  WAITING: { hi: "कृपया प्रतीक्षा करें", en: "Waiting in queue" },
  CALLING: {
    hi: "आपका टोकन बुलाया जा रहा है — अभी कमरे में जाएं",
    en: "Your token is being called — go to the room now",
  },
  IN_CONSULT: { hi: "डॉक्टर के साथ जाँच जारी है", en: "In consultation" },
  ABSENT: {
    hi: "अनुपस्थित दर्ज — कृपया कमरे के बाहर सहायक से मिलें",
    en: "Marked absent — please tell the door attendant",
  },
  COMPLETED: { hi: "जाँच पूरी हुई", en: "Consultation completed" },
  EXPIRED: { en: "Token expired (end of day)" },
  SCHEDULED: { hi: "कल के लिए प्राथमिकता तय की गई है", en: "Scheduled for tomorrow (priority)" },
  REMOVED_EMERGENCY: {
    hi: "कृपया तुरंत इमरजेंसी वार्ड जाइए।",
    en: "Please go to the Emergency ward immediately",
  },
  PRE_BOOKED: {
    hi: "प्री-बुकिंग हो चुकी है — कृपया पंजीकरण काउंटर पर चेक-इन करें",
    en: "Booked — please check in at the registration counter",
  },
  LAPSED: {
    hi: "बुकिंग समय समाप्त — कृपया पंजीकरण काउंटर पर मिलें",
    en: "Booking lapsed — please visit the registration counter",
  },
  NOT_CHECKED_IN: { en: "Please visit the registration counter" },
};

export default function TrackPage() {
  usePageMeta("Queue Tracker", undefined, "hi");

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
    dot: "bg-[#656d76]",
    textCls: "text-[#8b949e]",
    label: data?.doctor_status || "",
  };
  const isTurn = data?.stage === "CALLING" || data?.stage === "IN_CONSULT";
  const aheadText =
    data?.patients_ahead === 0
      ? data.stage === "WAITING"
        ? "You are next · आप अगले हैं"
        : "Your turn · आपकी बारी"
      : `${data?.patients_ahead} ${data?.patients_ahead === 1 ? "patient" : "patients"} ahead of you`;

  const stageInfo = data ? STAGE_COPY[data.stage] || { en: data.stage } : null;

  return (
    <PageShell title="Queue tracker" showHome={false}>
      <main className="mx-auto flex min-h-[calc(100vh-48px)] max-w-[480px] flex-col justify-center px-4 py-8">
        <section
          data-testid="track-card"
          aria-live="polite"
          style={{ borderTopColor: borderColor }}
          className="flex flex-col gap-5 rounded-2xl border border-t-4 border-white/[0.08] bg-[#161b22] p-6 text-center sm:p-8"
        >
          {errorKind === "missing" ? (
            <div className="flex flex-col gap-3 py-4">
              <p className="text-[17px] font-semibold leading-[1.6] text-[#e6edf3]">
                अपनी लाइव कतार देखने के लिए पर्ची का QR कोड स्कैन करें
              </p>
              <p className="text-[14px] leading-relaxed text-[#8b949e]">
                Scan the QR code printed on your hospital slip (or open your booking link) to see live queue
                position.
              </p>
            </div>
          ) : errorKind === "invalid" || errorKind === "not_found" ? (
            <div className="flex flex-col gap-2 rounded-xl border border-[#e05d5d]/30 bg-[#e05d5d]/10 px-4 py-4 text-[#f09090]">
              <p className="text-[15px] font-semibold">
                {errorKind === "invalid" ? "Invalid tracker link." : "Tracker not found."}
              </p>
              <p className="text-[13px] text-[#f09090]/85">
                Please scan the QR code on your OPD slip again or check at Counter 1.
              </p>
            </div>
          ) : !data ? (
            <p className="py-8 text-[14px] text-[#656d76]">Loading live queue position…</p>
          ) : data.stage === "REMOVED_EMERGENCY" ? (
            <div role="alert" className="flex flex-col gap-3 rounded-xl bg-[#9e1b1b] px-5 py-6 text-white">
              <h2 className="text-[22px] font-bold text-white">Emergency — Go to Casualty Now</h2>
              <p className="text-[16px] leading-[1.7] text-[#fff2f2]">
                {STAGE_COPY.REMOVED_EMERGENCY.hi}
              </p>
              <p data-testid="track-stage" className="text-[14.5px] text-white/90">
                {STAGE_COPY.REMOVED_EMERGENCY.en}
              </p>
            </div>
          ) : (
            <>
              {/* OPD Identity */}
              <div className="flex flex-col gap-1.5">
                <div className="text-[18px] font-semibold leading-snug text-[#e6edf3]">
                  {data.opd_name_hi}
                </div>
                <div className="text-[13.5px] text-[#8b949e]">{data.opd_name_en}</div>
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
                <div className="text-[14px] font-semibold text-[#5bb3b8]">
                  {data.stage === "PRE_BOOKED" ? "Pre-Booked (Not Checked In)" : data.stage}
                </div>
              )}

              {/* Primary Focus: Patients Ahead */}
              {data.patients_ahead !== null && data.patients_ahead !== undefined && (
                <div
                  className={`rounded-xl border px-4 py-4 ${
                    isTurn
                      ? "border-[#46b980]/30 bg-[#46b980]/10"
                      : "border-[#4ca3a8]/25 bg-[#4ca3a8]/[0.08]"
                  }`}
                >
                  <div
                    data-testid="track-ahead"
                    className={`text-[clamp(1.35rem,5.5vw,1.9rem)] font-bold leading-snug ${
                      isTurn ? "text-[#5ac48d]" : "text-[#5bb3b8]"
                    }`}
                  >
                    {aheadText}
                  </div>
                </div>
              )}

              {/* Wayfinding Sign */}
              <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl bg-[#12171e] px-4 py-3 text-[15px] font-medium text-[#e6edf3]">
                <OpdDot code={data.opd_code} />
                <span>
                  कमरा / Room {data.room_number} — {data.wayfinding_hi}
                </span>
              </div>

              {/* Doctor Status & Stage */}
              <div className="flex flex-col items-center gap-2.5 pt-1">
                <div
                  data-testid="track-doctor-status"
                  className={`inline-flex items-center gap-2 text-[13.5px] font-medium ${statusMeta.textCls}`}
                >
                  <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
                  {statusMeta.label}
                </div>

                {stageInfo && (
                  <div data-testid="track-stage" className="flex flex-col gap-1.5">
                    {stageInfo.hi && (
                      <p className="text-[15.5px] font-medium leading-[1.65] text-[#e6edf3]">
                        {stageInfo.hi}
                      </p>
                    )}
                    <p className="text-[13.5px] text-[#8b949e]">{stageInfo.en}</p>
                  </div>
                )}
              </div>

              {data.checkin_cutoff_at && (
                <p className="rounded-lg border border-white/[0.07] bg-[#12171e] px-4 py-3 text-[13.5px] text-[#c9d1d9]">
                  Check in at the counter before{" "}
                  <strong className="font-mono text-[#e6edf3]">
                    {String(data.checkin_cutoff_at).slice(11, 16)}
                  </strong>{" "}
                  today.
                </p>
              )}

              {data.referral && (
                <p
                  data-testid="track-referral"
                  className="rounded-lg border border-[#7ea9d1]/25 bg-[#7ea9d1]/[0.08] px-4 py-3 text-[13.5px] text-[#b5d3ec]"
                >
                  Referred {data.referral.from_opd} → {data.referral.to_opd}
                  {data.referral.next_day ? " (OPD closed: tomorrow, priority)" : ""} — no re-registration
                  needed.
                </p>
              )}

              {data.next_stops && data.next_stops.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-white/[0.07] pt-4 text-left">
                  <div className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-[#656d76]">
                    Next stops after consultation
                  </div>
                  {data.next_stops.map((s) => (
                    <div
                      key={s}
                      className="rounded-lg border border-[#46b980]/25 bg-[#46b980]/10 px-3.5 py-2.5 text-[14px] font-medium text-[#8fd3ae]"
                    >
                      {s}
                    </div>
                  ))}
                </div>
              )}

              {data.pharmacy && <TrackPharmacyCard slug={slug} pharmacy={data.pharmacy} onChange={() => void fetchTrack()} />}

              <Link
                to={`/emergency?token=${encodeURIComponent(slug)}`}
                data-testid="track-emergency-dial"
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[#e05d5d]/40 bg-[#a62020] px-4 py-2 text-[14px] font-bold text-white no-underline hover:bg-[#be2626]"
              >
                Emergency Dial · Request ambulance
              </Link>

              <div className="border-t border-white/[0.06] pt-3 text-[12px] text-[#656d76]">
                Updates automatically — no need to refresh
              </div>
            </>
          )}
        </section>

        <p className="mt-4 text-center text-[12.5px] leading-relaxed text-[#656d76]">
          No medical details, no personal names, no medicines and no time estimates are shown on this page. Keep this link
          private.
        </p>
      </main>
    </PageShell>
  );
}
