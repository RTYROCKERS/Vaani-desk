import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PageShell } from "../components/layout/PageShell";
import { VoiceCommand } from "../components/voice/VoiceCommand";
import { useAuth } from "../context/AuthContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { opdName, useI18n } from "../i18n";
import { api, loadConfig } from "../services/api";
import type { OpdInfo, Visit } from "../types/api";

const STAGE_LABEL: Record<string, string> = {
  PRE_BOOKED: "Booked — check in at the counter",
  DRAFT: "Waiting at the counter",
  CONFIRMED: "Token issued",
  WAITING: "Waiting for the doctor",
  CALLING: "Your turn now",
  IN_CONSULT: "With the doctor",
  COMPLETED: "Visit finished",
  ABSENT: "Missed — ask at the counter",
  EXPIRED: "Booking lapsed",
  EMERGENCY: "Sent to emergency",
  DISCARDED: "Cancelled",
};

/** /home — the simplest screen in the app: greeting, (mic, phase 3), and three big tiles. Nothing else. */
export default function PatientHomePage() {
  const { t, lang } = useI18n();
  usePageMeta("My health desk");
  const { user } = useAuth();
  const navigate = useNavigate();
  const [visits, setVisits] = useState<Visit[] | null>(null);
  const [showVisits, setShowVisits] = useState(false);
  const [opds, setOpds] = useState<OpdInfo[]>([]);

  useEffect(() => {
    loadConfig().then((c) => setOpds(c.opds || [])).catch(() => {});
    api<Visit[]>("/api/me/visits").then(setVisits).catch(() => setVisits([]));
  }, []);

  const opdLabel = (code: string | null) => {
    const o = opds.find((x) => x.code === code);
    return o ? opdName(o, lang, t) : code || "";
  };

  const tile =
    "flex min-h-[112px] flex-col items-start justify-center gap-1 rounded-2xl border px-5 py-4 text-start no-underline transition";

  return (
    <PageShell title="My health desk">
      <main className="mx-auto flex w-full max-w-[560px] flex-col gap-4 px-4 py-6">
        <h1 data-testid="home-greeting" className="text-[24px] font-semibold leading-tight text-(--c-e6edf3)">
          {t("Namaste, {name}", { name: user?.name || "" })}{" "}
          <span dir="ltr" className="font-mono text-[15px] font-normal text-(--c-8b949e)">{user?.user_code}</span>
        </h1>

        <VoiceCommand
          page="home"
          big
          onIntent={(r) => {
            if (r.intent === "book") {
              const q = new URLSearchParams({ complaint: String(r.params.complaint || "") });
              if (r.params.member_id) q.set("for", String(r.params.member_id));
              navigate(`/web?${q.toString()}`);
            } else if (r.intent === "emergency") {
              navigate("/emergency");
            }
          }}
        />

        <Link
          to="/web"
          data-testid="tile-book"
          className={`${tile} border-(--c-4ca3a8)/40 bg-(--c-4ca3a8)/[0.12] hover:bg-(--c-4ca3a8)/20`}
        >
          <span className="text-[22px] font-semibold text-(--c-e6edf3)">{t("Book a visit")}</span>
          <span className="text-[15px] text-(--c-8b949e)">{t("For you or a family member")}</span>
        </Link>

        <button
          type="button"
          data-testid="tile-visits"
          aria-expanded={showVisits}
          onClick={() => setShowVisits((v) => !v)}
          className={`${tile} cursor-pointer border-(--c-ov)/[0.1] bg-(--c-161b22) hover:border-(--c-ov)/20`}
        >
          <span className="text-[22px] font-semibold text-(--c-e6edf3)">{t("My visits")}</span>
          <span className="text-[15px] text-(--c-8b949e)">
            {visits === null ? t("Loading…") : t("{n} bookings", { n: visits.length })}
          </span>
        </button>

        {showVisits && (
          <section data-testid="visits-list" className="flex flex-col gap-2.5">
            {visits && visits.length === 0 && (
              <p className="rounded-xl border border-dashed border-(--c-ov)/[0.14] px-4 py-5 text-center text-[16px] text-(--c-8b949e)">
                {t("No visits yet. Tap “Book a visit” to start.")}
              </p>
            )}
            {(visits || []).map((v) => {
              const body = (
                <>
                  <div className="flex w-full items-baseline justify-between gap-3">
                    <span className="text-[17px] font-semibold text-(--c-e6edf3)">
                      {v.patient_name || t("Patient")} · {opdLabel(v.opd_code)}
                    </span>
                    <span dir="ltr" className="font-mono text-[13px] text-(--c-8b949e)">{v.ref_code}</span>
                  </div>
                  <span className="text-[15px] text-(--c-c9d1d9)">
                    {t(STAGE_LABEL[v.stage] || v.stage)}
                    {v.token_number ? ` · ${t("Token {n}", { n: v.token_number })}` : ""}
                  </span>
                  <span className="text-[13px] text-(--c-656d76)">{v.service_date}</span>
                </>
              );
              return v.track_slug ? (
                <Link
                  key={v.ref_code}
                  to={`/track/${v.track_slug}`}
                  data-testid={`visit-${v.ref_code}`}
                  className="flex min-h-[72px] flex-col items-start gap-1 rounded-xl border border-(--c-ov)/[0.1] bg-(--c-12171e) px-4 py-3 no-underline hover:border-(--c-ov)/20"
                >
                  {body}
                </Link>
              ) : (
                <div key={v.ref_code} className="flex flex-col items-start gap-1 rounded-xl border border-(--c-ov)/[0.1] bg-(--c-12171e) px-4 py-3">
                  {body}
                </div>
              );
            })}
          </section>
        )}

        <Link
          to="/emergency"
          data-testid="tile-emergency"
          className={`${tile} border-(--c-a62020) bg-(--c-a62020) hover:bg-(--c-be2626)`}
        >
          <span className="text-[22px] font-bold text-(--c-fff2f2)">{t("Emergency")}</span>
          <span className="text-[15px] text-(--c-fff2f2)/90">{t("Call 108 or request an ambulance")}</span>
        </Link>
      </main>
    </PageShell>
  );
}
