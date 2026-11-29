import React, { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { Button } from "../components/common/Button";
import { EmergencyOverlay } from "../components/common/EmergencyOverlay";
import { AmbulanceLink } from "../components/emergency/Call108";
import { OpdDot } from "../components/common/OpdDot";
import { PageShell } from "../components/layout/PageShell";
import { OPD_COLORS } from "../constants/opd";
import { usePageMeta } from "../hooks/useBodyClass";
import { useWebSocket } from "../hooks/useWebSocket";
import { api, loadConfig } from "../services/api";
import type { FamilyMember, FeatureFlags, WebOtpResponse, WebSubmitResponse } from "../types/api";

import { opdName, useI18n, wayfinding } from "../i18n";
const GENDER_OPTIONS: Array<{ value: string; labelEn: string }> = [
  { value: "F", labelEn: "Female" },
  { value: "M", labelEn: "Male" },
  { value: "O", labelEn: "Other" },
];

const DURATION_OPTIONS: Array<{ value: string; labelEn: string }> = [
  { value: "today", labelEn: "Since today" },
  { value: "2_3_days", labelEn: "2–3 days" },
  { value: "week_plus", labelEn: "More than a week" },
];

type WebStep = "phone" | "book" | "success";

export default function WebBookingPage() {
  const { t, lang } = useI18n();
  usePageMeta("OPD Booking for Family");
  useWebSocket("web");

  const [features, setFeatures] = useState<FeatureFlags>({});
  const { user, ready: authReady, refresh: refreshUser } = useAuth();
  // a logged-in patient account books for its household: phone verified at registration, no OTP step
  const client = user?.role === "CLIENT" ? user : null;
  const [params] = useSearchParams();
  const [step, setStep] = useState<WebStep>("phone");
  const [memberId, setMemberId] = useState<number | "me" | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newMember, setNewMember] = useState({ name: "", age: "", gender: "" });

  const [phone, setPhone] = useState("");
  const [phoneErr, setPhoneErr] = useState<{ hi?: string; en: string } | null>(null);
  const [otpLoading, setOtpLoading] = useState(false);

  const [otpBanner, setOtpBanner] = useState("");
  const [otpBannerTone, setOtpBannerTone] = useState<"ok" | "warn">("warn");
  const [lastDemoOtp, setLastDemoOtp] = useState("");
  const [otp, setOtp] = useState("");
  const [name, setName] = useState("");
  const [age, setAge] = useState("");
  const [gender, setGender] = useState("");
  const [complaint, setComplaint] = useState("");
  const [duration, setDuration] = useState("");
  const [bookErr, setBookErr] = useState<{ hi?: string; en: string } | null>(null);
  const [bookLoading, setBookLoading] = useState(false);

  const [success, setSuccess] = useState<WebSubmitResponse | null>(null);
  const [blocked108, setBlocked108] = useState(false);

  const otpInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    loadConfig()
      .then((c) => setFeatures(c.features || {}))
      .catch(() => {});
  }, []);

  const pickMember = (id: number | "me", list: FamilyMember[] = client?.family || []) => {
    setMemberId(id);
    if (id === "me") {
      setName(client?.name || "");
      setAge("");
      setGender("");
      return;
    }
    const m = list.find((x) => x.id === id);
    if (m) {
      setName(m.name);
      setAge(m.age === null || m.age === undefined ? "" : String(m.age));
      setGender(m.gender || "");
    }
  };

  // logged in: straight to the details step, prefilled (voice "book for Ravi, ear pain" passes ?for= & ?complaint=)
  useEffect(() => {
    if (!authReady || !client || step !== "phone") return;
    setPhone(client.phone || "");
    setStep("book");
    const forId = Number(params.get("for"));
    pickMember(forId && (client.family || []).some((m) => m.id === forId) ? forId : "me");
    const c = params.get("complaint");
    if (c) setComplaint(c.slice(0, 1000));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, client]);

  const addMember = async () => {
    const parsed = parseInt(newMember.age, 10);
    if (!newMember.name.trim()) return;
    try {
      const m = await api<FamilyMember>("/api/me/family", {
        method: "POST",
        json: {
          name: newMember.name.trim(),
          age: Number.isFinite(parsed) ? parsed : null,
          gender: newMember.gender || null,
        },
      });
      await refreshUser();
      setAddOpen(false);
      setNewMember({ name: "", age: "", gender: "" });
      pickMember(m.id, [...(client?.family || []), m]);
    } catch (e: unknown) {
      setBookErr({ en: (e as { message?: string })?.message || "Could not save" });
    }
  };

  const requestOtp = async () => {
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10) {
      setPhoneErr({
        en: "Please enter a valid 10-digit Indian mobile number.",
      });
      return;
    }
    setPhoneErr(null);
    setBookErr(null);
    setOtpLoading(true);
    try {
      const r = await api<WebOtpResponse>("/api/web/otp/request", {
        method: "POST",
        json: { phone },
      });
      const demo = r.demo_otp || "";
      setLastDemoOtp(demo);
      setOtpBannerTone(r.whatsapp_sent ? "ok" : "warn");
      if (r.whatsapp_sent) {
        setOtpBanner(t("A 4-digit OTP has been sent to your WhatsApp."));
      } else if (demo) {
        setOtpBanner(
          features.sms_otp === "live"
            ? t("WhatsApp delivery failed — using demo OTP. Your OTP: {otp}", { otp: demo })
            : t("Demo simulation — no SMS/WhatsApp sent. Your OTP: {otp}", { otp: demo })
        );
      } else if (features.sms_otp !== "live") {
        setOtpBanner(t("Demo simulation — no SMS/WhatsApp sent. Ask the hospital help-desk for the OTP."));
      } else {
        setOtpBanner("");
      }
      setStep("book");
      window.setTimeout(() => otpInputRef.current?.focus(), 30);
    } catch (e: unknown) {
      setPhoneErr({ en: (e as { message?: string })?.message || "Could not send OTP" });
    } finally {
      setOtpLoading(false);
    }
  };

  const handleOtpSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    await requestOtp();
  };

  const handleBookSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const trimmedOtp = otp.trim();
    const trimmedName = name.trim();
    const parsedAge = parseInt(age.trim(), 10);
    const trimmedComplaint = complaint.trim();

    if (!client && !/^\d{4}$/.test(trimmedOtp)) {
      setBookErr({
        en: "Please enter the 4-digit OTP.",
      });
      otpInputRef.current?.focus();
      return;
    }
    if (!trimmedName) {
      setBookErr({
        en: "Please enter the patient's name.",
      });
      nameInputRef.current?.focus();
      return;
    }
    if (!age.trim() || !Number.isFinite(parsedAge) || parsedAge < 0 || parsedAge > 120) {
      setBookErr({
        en: "Please enter a valid age (0–120 years).",
      });
      return;
    }
    if (trimmedComplaint.length < 2) {
      setBookErr({
        en: "Please describe the patient's problem.",
      });
      return;
    }

    setBookErr(null);
    setBookLoading(true);
    const answers: Record<string, string> = {};
    if (duration) answers.duration = duration;

    try {
      const r = await api<WebSubmitResponse>("/api/web/submit", {
        method: "POST",
        json: {
          phone,
          otp: client ? null : trimmedOtp,
          patient_name: trimmedName,
          patient_age: parsedAge,
          gender: gender || null,
          complaint: trimmedComplaint,
          answers,
        },
      });
      if (r.result === "108_BLOCK") {
        setBlocked108(true);
        return;
      }
      setSuccess(r);
      setStep("success");
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string };
      if (err.code === "invalid_otp") {
        setBookErr({
          en: "The OTP is wrong or has expired.",
        });
      } else {
        setBookErr({ en: err.message || "Could not complete booking" });
      }
    } finally {
      setBookLoading(false);
    }
  };

  const handleCloseBlock = () => {
    setBlocked108(false);
    setStep(client ? "book" : "phone");
    setOtp("");
    setLastDemoOtp("");
    setOtpBanner("");
    setBookErr(null);
  };

  const handleReset = () => {
    setPhone(client?.phone || "");
    setPhoneErr(null);
    setStep(client ? "book" : "phone");
    setMemberId(client ? "me" : null);
    setOtpBanner("");
    setLastDemoOtp("");
    setOtp("");
    setName("");
    setAge("");
    setGender("");
    setComplaint("");
    setDuration("");
    setBookErr(null);
    setSuccess(null);
    setBlocked108(false);
  };

  const ticketColor = (success && OPD_COLORS[success.opd.code]?.color) || "#4ca3a8";

  return (
    <PageShell title="Family booking">
      <div className="mx-auto flex min-h-[calc(100vh-48px)] max-w-[860px] flex-col justify-center px-4 py-7 sm:px-6 sm:py-9">
        {/* STEP 1: PHONE VERIFICATION — Clean 2-column intro + verification card */}
        {step === "phone" && (
          <div className="grid grid-cols-1 items-center gap-8 md:grid-cols-[1.1fr_1fr] md:gap-10">
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-2.5">
                <h1 className="text-[clamp(1.6rem,3.2vw,2.1rem)] font-semibold leading-tight tracking-[-0.02em] text-(--c-e6edf3)">
                  {t("OPD booking for a family member")}
                </h1>
                <p className="text-[16px] leading-[1.7] text-(--c-c9d1d9)">
                  {t("Book an OPD visit for a family member from home.")}
                </p>
                <p className="text-[13.5px] leading-relaxed text-(--c-8b949e)">
                  {t("Text-only pre-booking. No personal medical history is ever displayed on this page.")}
                </p>
              </div>

              <ol className="m-0 flex list-none flex-col gap-2.5 border-t border-(--c-ov)/[0.07] p-0 pt-4 text-[13.5px] text-(--c-8b949e)">
                <li className="flex items-baseline gap-2.5">
                  <span className="font-mono text-[12px] text-(--c-5bb3b8)">01</span>
                  <span>{t("Verify mobile number via 4-digit OTP")}</span>
                </li>
                <li className="flex items-baseline gap-2.5">
                  <span className="font-mono text-[12px] text-(--c-5bb3b8)">02</span>
                  <span>{t("Enter patient details & problem in Hindi or English")}</span>
                </li>
                <li className="flex items-baseline gap-2.5">
                  <span className="font-mono text-[12px] text-(--c-5bb3b8)">03</span>
                  <span>{t("Receive reference slip, room directions & live queue link")}</span>
                </li>
              </ol>

              {/* Calm life-safety callout */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-(--c-e05d5d)/25 border-l-2 border-l-(--c-e05d5d) bg-(--c-e05d5d)/[0.07] px-4 py-3 text-[13px] text-(--c-f0b4b4)">
                <span>{t("Chest pain, breathing trouble, fainting, or heavy bleeding?")}</span>
                <a href="tel:108" className="font-semibold text-white no-underline hover:underline">
                  {t("Dial 108")} →
                </a>
              </div>
            </div>

            <form
              onSubmit={handleOtpSubmit}
              noValidate
              data-testid="web-phone-form"
              className="flex flex-col gap-5 rounded-2xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-6 sm:p-7"
            >
              <div className="flex flex-col gap-1.5">
                <span className="font-mono text-[11.5px] font-semibold uppercase tracking-[0.08em] text-(--c-5bb3b8)">
                  {t("Step 1 of 2")}
                </span>
                <h2 className="text-[18px] font-semibold text-(--c-e6edf3)">{t("Mobile verification")}</h2>
              </div>

              <div className="flex flex-col gap-2">
                <label htmlFor="phone" className="text-[13.5px] font-medium text-(--c-c9d1d9)">
                  10-digit Indian mobile number
                </label>
                <input
                  id="phone"
                  type="tel"
                  inputMode="tel"
                  maxLength={14}
                  required
                  autoComplete="tel"
                  data-testid="web-phone"
                  placeholder="98765 43210"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    if (phoneErr) setPhoneErr(null);
                  }}
                  className="vaani-input h-11 text-[16px]"
                />
              </div>

              {phoneErr && (
                <div
                  role="alert"
                  className="flex flex-col gap-1.5 rounded-lg border border-(--c-e05d5d)/30 bg-(--c-e05d5d)/10 px-3.5 py-2.5 text-(--c-f09090)"
                >
                  <span className="text-[14px] font-medium leading-[1.6]">{t(phoneErr.en)}</span>
                </div>
              )}

              <div className="flex justify-end pt-1">
                <Button
                  type="submit"
                  variant="primary"
                  size="big"
                  disabled={otpLoading}
                  data-testid="web-otp-btn"
                  className="min-w-[180px]"
                >
                  {otpLoading ? t("Sending…") : `${t("Send OTP")} →`}
                </Button>
              </div>
            </form>
          </div>
        )}

        {/* STEP 2: PATIENT DETAILS — Single focused card, zero duplicate Step 1 clutter */}
        {step === "book" && (
          <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4">
            {/* Slim step header + verified phone summary */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-baseline gap-2.5">
                <span className="font-mono text-[12px] text-(--c-5bb3b8)">2/2</span>
                <h1 className="text-[20px] font-semibold text-(--c-e6edf3)">{t("Patient details")}</h1>
                <span className="text-[13.5px] text-(--c-656d76)">{t("Patient details")}</span>
              </div>

              {client ? (
                <span data-testid="web-verified" className="text-[13px] text-(--c-8fd3ae)">
                  ✓ {t("Booking as {code}", { code: client.user_code })} ·{" "}
                  <span dir="ltr" className="font-mono">{phone}</span>
                </span>
              ) : (
              <div className="flex items-center gap-3 text-[13px] text-(--c-8b949e)">
                <span className="font-mono text-(--c-c9d1d9)">{phone}</span>
                <button
                  type="button"
                  onClick={() => {
                    setStep("phone");
                    setBookErr(null);
                  }}
                  className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-(--c-5bb3b8) hover:underline"
                >
                  Change
                </button>
                <span className="text-(--c-ov)/15">·</span>
                <button
                  type="button"
                  disabled={otpLoading}
                  onClick={() => void requestOtp()}
                  className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-(--c-8b949e) hover:text-(--c-e6edf3) disabled:opacity-40"
                >
                  {t("Resend OTP")}
                </button>
              </div>
              )}
            </div>

            {client && (
              <section data-testid="family-picker" className="flex flex-col gap-2.5">
                <span className="text-[14px] font-medium text-(--c-c9d1d9)">{t("Who is the visit for?")}</span>
                <div className="flex flex-wrap gap-2">
                  {[{ id: "me" as const, label: t("Me ({name})", { name: client.name }) },
                    ...(client.family || []).map((m) => ({ id: m.id, label: m.name }))].map((m) => (
                    <button
                      key={String(m.id)}
                      type="button"
                      data-testid={`member-${m.id}`}
                      aria-pressed={memberId === m.id}
                      onClick={() => pickMember(m.id)}
                      className={`min-h-11 cursor-pointer rounded-full border px-4 text-[15px] font-medium ${
                        memberId === m.id
                          ? "border-(--c-4ca3a8) bg-(--c-4ca3a8)/15 text-(--c-e6edf3)"
                          : "border-(--c-ov)/[0.1] bg-(--c-12171e) text-(--c-8b949e)"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    data-testid="member-add"
                    onClick={() => setAddOpen((v) => !v)}
                    className="min-h-11 cursor-pointer rounded-full border border-dashed border-(--c-ov)/[0.2] bg-transparent px-4 text-[15px] text-(--c-5bb3b8)"
                  >
                    + {t("Add family member")}
                  </button>
                </div>
                {addOpen && (
                  <div className="grid grid-cols-1 gap-2 rounded-xl border border-(--c-ov)/[0.08] bg-(--c-12171e) p-3 sm:grid-cols-[1fr_90px_auto]">
                    <input
                      aria-label={t("Name")}
                      data-testid="member-name"
                      placeholder={t("Name")}
                      maxLength={80}
                      value={newMember.name}
                      onChange={(e) => setNewMember({ ...newMember, name: e.target.value })}
                      className="vaani-input h-11"
                    />
                    <input
                      aria-label={t("Age")}
                      data-testid="member-age"
                      placeholder={t("Age")}
                      type="number"
                      min={0}
                      max={120}
                      value={newMember.age}
                      onChange={(e) => setNewMember({ ...newMember, age: e.target.value })}
                      className="vaani-input h-11"
                    />
                    <Button variant="primary" size="big" data-testid="member-save" onClick={() => void addMember()}>
                      {t("Save")}
                    </Button>
                  </div>
                )}
              </section>
            )}

            <form
              onSubmit={handleBookSubmit}
              noValidate
              data-testid="web-book-form"
              className="flex flex-col gap-5 rounded-2xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-6"
            >
              {otpBanner && (
                <div
                  className={
                    otpBannerTone === "ok"
                      ? "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-(--c-46b980)/30 bg-(--c-46b980)/[0.08] px-4 py-3 text-[13px] text-(--c-8fd3ae)"
                      : "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-(--c-d8a648)/25 bg-(--c-d8a648)/[0.08] px-4 py-3 text-[13px] text-(--c-e5bc69)"
                  }
                >
                  <span data-testid="otp-banner">{otpBanner}</span>
                  {lastDemoOtp && (
                    <button
                      type="button"
                      onClick={() => {
                        setOtp(lastDemoOtp);
                        if (bookErr) setBookErr(null);
                        nameInputRef.current?.focus();
                      }}
                      className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-(--c-f4d68c) underline"
                    >
                      Auto-fill
                    </button>
                  )}
                </div>
              )}

              {/* Row 1: Compact 4-digit OTP + Patient Name */}
              <div className={`grid grid-cols-1 gap-4 ${client ? "" : "sm:grid-cols-[140px_1fr]"}`}>
                {!client && (
                <div>
                  <label htmlFor="otp" className="mb-1.5 block text-[13px] font-medium text-(--c-c9d1d9)">
                    4-digit OTP <span className="text-(--c-e05d5d)">*</span>
                  </label>
                  <input
                    ref={otpInputRef}
                    id="otp"
                    inputMode="numeric"
                    pattern="\d{4}"
                    maxLength={4}
                    required
                    data-testid="web-otp"
                    placeholder="0000"
                    value={otp}
                    onChange={(e) => {
                      setOtp(e.target.value);
                      if (bookErr) setBookErr(null);
                    }}
                    className="vaani-input h-10 font-mono text-[16px] tracking-[0.2em]"
                  />
                </div>
                )}

                <div>
                  <label htmlFor="name" className="mb-1.5 block text-[13px] font-medium text-(--c-c9d1d9)">
                    {t("Patient name")} <span className="text-(--c-e05d5d)">*</span>
                  </label>
                  <input
                    ref={nameInputRef}
                    id="name"
                    type="text"
                    maxLength={80}
                    required
                    data-testid="web-name"
                    placeholder={t("e.g. Sunita Devi")}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (bookErr) setBookErr(null);
                    }}
                    className="vaani-input h-10"
                  />
                </div>
              </div>

              {/* Row 2: Compact Age + Tactile Gender selector */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[110px_1fr]">
                <div>
                  <label htmlFor="age" className="mb-1.5 block text-[13px] font-medium text-(--c-c9d1d9)">
                    {t("Age")} <span className="text-(--c-e05d5d)">*</span>
                  </label>
                  <input
                    id="age"
                    type="number"
                    min={0}
                    max={120}
                    required
                    data-testid="web-age"
                    placeholder="58"
                    value={age}
                    onChange={(e) => {
                      setAge(e.target.value);
                      if (bookErr) setBookErr(null);
                    }}
                    className="vaani-input h-10"
                  />
                </div>

                <div>
                  <span className="mb-1.5 block text-[13px] font-medium text-(--c-c9d1d9)">
                    {t("Gender")} <span className="font-normal text-(--c-656d76)">{t("(optional)")}</span>
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {GENDER_OPTIONS.map((g) => {
                      const active = gender === g.value;
                      return (
                        <button
                          key={g.value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setGender(active ? "" : g.value)}
                          className={`flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-lg border text-[13px] font-medium transition ${
                            active
                              ? "border-(--c-4ca3a8) bg-(--c-4ca3a8)/15 text-(--c-e6edf3)"
                              : "border-(--c-ov)/[0.08] bg-(--c-12171e) text-(--c-8b949e) hover:border-(--c-ov)/[0.16] hover:text-(--c-e6edf3)"
                          }`}
                        >
                          <span>{t(g.labelEn)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Row 3: Complaint */}
              <div>
                <label htmlFor="complaint" className="mb-1.5 block text-[13px] font-medium text-(--c-c9d1d9)">
                  {t("What is the problem? Write in any language")} <span className="text-(--c-e05d5d)">*</span>
                </label>
                <textarea
                  id="complaint"
                  maxLength={1000}
                  required
                  data-testid="web-complaint"
                  placeholder={t("e.g. Mother has had knee pain for 3 days")}
                  value={complaint}
                  onChange={(e) => {
                    setComplaint(e.target.value);
                    if (bookErr) setBookErr(null);
                  }}
                  className="vaani-input min-h-[96px] resize-y leading-relaxed"
                />
              </div>

              {/* Row 4: Tactile Duration pills (no unnecessary dropdown!) */}
              <div>
                <span className="mb-1.5 block text-[13px] font-medium text-(--c-c9d1d9)">
                  {t("Since when?")} <span className="font-normal text-(--c-656d76)">{t("(optional)")}</span>
                </span>
                <div className="grid grid-cols-3 gap-2.5">
                  {DURATION_OPTIONS.map((d) => {
                    const active = duration === d.value;
                    return (
                      <button
                        key={d.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setDuration(active ? "" : d.value)}
                        className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border px-3 py-2.5 text-center transition ${
                          active
                            ? "border-(--c-4ca3a8) bg-(--c-4ca3a8)/15 text-(--c-e6edf3)"
                            : "border-(--c-ov)/[0.08] bg-(--c-12171e) text-(--c-8b949e) hover:border-(--c-ov)/[0.16] hover:text-(--c-e6edf3)"
                        }`}
                      >
                        <span className="text-[13.5px] font-semibold leading-snug">{t(d.labelEn)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {bookErr && (
                <div
                  role="alert"
                  data-testid="web-error"
                  className="flex flex-col gap-1.5 rounded-lg border border-(--c-e05d5d)/30 bg-(--c-e05d5d)/10 px-4 py-3 text-(--c-f09090)"
                >
                  <span className="text-[14px] font-medium leading-[1.6]">{t(bookErr.en)}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-(--c-ov)/[0.07] pt-4">
                <p className="max-w-[320px] text-[12px] leading-relaxed text-(--c-656d76)">
                  Check in at the registration counter before the cutoff time; unchecked bookings lapse.
                </p>
                <Button
                  type="submit"
                  variant="primary"
                  size="big"
                  disabled={bookLoading}
                  data-testid="web-submit"
                  className="min-w-[190px]"
                >
                  {bookLoading ? t("Booking…") : `${t("Book OPD slot")} →`}
                </Button>
              </div>
            </form>
          </div>
        )}

        {/* STEP 3: SUCCESS BOARDING PASS — 2-column balanced ticket */}
        {step === "success" && success && (
          <section
            data-testid="web-success"
            style={{ borderTopColor: ticketColor }}
            className="mx-auto grid w-full max-w-[740px] grid-cols-1 items-center gap-6 rounded-2xl border border-t-4 border-(--c-ov)/[0.08] bg-(--c-161b22) p-6 sm:p-8 md:grid-cols-[1.2fr_240px]"
          >
            <div className="flex flex-col gap-5">
              <div className="inline-flex items-center gap-2 text-[13.5px] font-medium text-(--c-5ac48d)">
                <span className="h-2 w-2 rounded-full bg-(--c-46b980)" />
                <span>{t("Pre-Booked · Check in at Counter")}</span>
              </div>

              <div
                data-testid="web-ref"
                style={{ color: ticketColor }}
                className="text-[3rem] font-bold leading-none tracking-tight tabular-nums"
              >
                {success.ref_code}
              </div>

              <div className="flex flex-col gap-2">
                <div className="text-[20px] font-semibold leading-snug text-(--c-e6edf3)">
                  {opdName(success.opd, lang, t)}
                </div>
                {lang !== "en" && <div className="text-[14.5px] text-(--c-8b949e)">{success.opd.name_en}</div>}
              </div>

              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-(--c-12171e) px-4 py-3 text-[14.5px] font-medium text-(--c-e6edf3)">
                <OpdDot code={success.opd.code} />
                <span>
                  {t("Room {room}", { room: success.opd.room_number })} — {wayfinding(success.opd.wayfinding_hi, lang, t)}
                </span>
              </div>

              <p className="text-[13.5px] leading-relaxed text-(--c-8b949e)">
                Check in at the counter before{" "}
                <strong className="font-mono text-(--c-e6edf3)">
                  {String(success.checkin_cutoff_at).slice(11, 16)}
                </strong>{" "}
                today. {success.checkin_note}
              </p>

              {success.whatsapp_sent && (
                <p
                  data-testid="web-wa-sent"
                  className="rounded-xl border border-(--c-46b980)/30 bg-(--c-46b980)/[0.08] px-4 py-3 text-[13.5px] leading-[1.6] text-(--c-8fd3ae)"
                >
                  {t("QR code & live queue tracker link sent to your WhatsApp.")}
                </p>
              )}
              {success.whatsapp_status === "failed" && (
                <p className="rounded-xl border border-(--c-d8a648)/25 bg-(--c-d8a648)/[0.08] px-4 py-3 text-[13.5px] leading-[1.6] text-(--c-e5bc69)">
                  {t("WhatsApp delivery unavailable right now — use the QR code or live tracker link here.")}
                </p>
              )}
            </div>

            <div className="flex flex-col items-center gap-4 border-t border-(--c-ov)/[0.07] pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
              <img
                src={success.qr_svg}
                alt={t("QR code for the queue tracker")}
                className="block h-[180px] w-[180px] rounded-xl bg-white p-2.5"
              />
              <a
                href={success.track_url}
                data-testid="web-track-link"
                className="inline-flex h-11 w-full items-center justify-center rounded-[10px] bg-(--c-4ca3a8) px-4 text-[14.5px] font-semibold text-(--c-081315) no-underline transition hover:bg-(--c-5bb3b8) hover:text-(--c-081315)"
              >
                {t("Open Live Queue Tracker")} →
              </a>
              <Button variant="ghost" size="small" onClick={handleReset} className="w-full">
                {t("Book for someone else")}
              </Button>
            </div>
          </section>
        )}
      </div>

      <EmergencyOverlay visible={blocked108} testId="web-108">
        <h1 className="text-[clamp(1.85rem,5.5vw,2.8rem)] font-bold tracking-tight text-white">
          {t("Emergency Detected")}
        </h1>
        <div className="flex max-w-[680px] flex-col gap-4">
          <p className="text-[clamp(1.1rem,3vw,1.35rem)] leading-[1.7] text-(--c-fff2f2)">
            {t("This may be an emergency. Please dial 108 now or go to the nearest hospital emergency ward.")}
          </p>
          <p className="text-[clamp(0.98rem,2.5vw,1.2rem)] leading-relaxed text-(--c-fff2f2)/90">
            {t("Dial 108 or go to the nearest Hospital Emergency Ward immediately. No OPD booking was created.")}
          </p>
        </div>
        <a
          href="tel:108"
          data-testid="tel-108"
          className="inline-flex h-14 items-center justify-center rounded-xl bg-white px-7 text-[18px] font-bold text-(--c-8c1616) no-underline shadow-[0_8px_24px_rgba(0,0,0,0.3)]"
        >
          {t("Call 108 Now")}
        </a>
        <AmbulanceLink name={name} phone={phone} />
        <button
          type="button"
          onClick={handleCloseBlock}
          className="inline-flex h-10 cursor-pointer items-center justify-center rounded-lg border border-(--c-ov)/40 bg-(--c-ov)/10 px-4 text-[14px] font-medium text-white"
        >
          Close &amp; Start Over
        </button>
      </EmergencyOverlay>
    </PageShell>
  );
}
