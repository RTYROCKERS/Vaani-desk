import React, { useEffect, useRef, useState } from "react";
import { Button } from "../components/common/Button";
import { EmergencyOverlay } from "../components/common/EmergencyOverlay";
import { OpdDot } from "../components/common/OpdDot";
import { PageShell } from "../components/layout/PageShell";
import { OPD_COLORS } from "../constants/opd";
import { usePageMeta } from "../hooks/useBodyClass";
import { useWebSocket } from "../hooks/useWebSocket";
import { api, loadConfig } from "../services/api";
import type { FeatureFlags, WebOtpResponse, WebSubmitResponse } from "../types/api";

const GENDER_OPTIONS: Array<{ value: string; labelHi: string; labelEn: string }> = [
  { value: "F", labelHi: "महिला", labelEn: "Female" },
  { value: "M", labelHi: "पुरुष", labelEn: "Male" },
  { value: "O", labelHi: "अन्य", labelEn: "Other" },
];

const DURATION_OPTIONS: Array<{ value: string; labelHi: string; labelEn: string }> = [
  { value: "today", labelHi: "आज से", labelEn: "Since today" },
  { value: "2_3_days", labelHi: "2–3 दिन से", labelEn: "2–3 days" },
  { value: "week_plus", labelHi: "1 हफ्ते से ज़्यादा", labelEn: "Over a week" },
];

type WebStep = "phone" | "book" | "success";

export default function WebBookingPage() {
  usePageMeta("OPD Booking for Family", undefined, "en");
  useWebSocket("web");

  const [features, setFeatures] = useState<FeatureFlags>({});
  const [step, setStep] = useState<WebStep>("phone");

  const [phone, setPhone] = useState("");
  const [phoneErr, setPhoneErr] = useState<{ hi?: string; en: string } | null>(null);
  const [otpLoading, setOtpLoading] = useState(false);

  const [otpBanner, setOtpBanner] = useState("");
  const [otpBannerTone, setOtpBannerTone] = useState<"warn" | "ok">("warn");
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

  const requestOtp = async () => {
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10) {
      setPhoneErr({
        hi: "कृपया 10 अंकों का सही मोबाइल नंबर लिखें।",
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
      if (r.whatsapp_sent) {
        setOtpBannerTone("ok");
        setOtpBanner("आपके WhatsApp पर 4 अंकों का OTP भेजा गया है · 4-digit OTP sent to your WhatsApp.");
      } else if (demo) {
        setOtpBannerTone("warn");
        setOtpBanner(
          r.demo_note
            ? `${r.demo_note} Your OTP: ${demo}`
            : `Demo simulation — no SMS/WhatsApp sent. Your OTP: ${demo}`
        );
      } else if (features.sms_otp !== "live") {
        setOtpBannerTone("warn");
        setOtpBanner("Demo simulation — no SMS/WhatsApp sent. Ask the hospital help-desk for the OTP.");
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

    if (!/^\d{4}$/.test(trimmedOtp)) {
      setBookErr({
        hi: "कृपया 4 अंकों का ओटीपी लिखें।",
        en: "Please enter the 4-digit OTP.",
      });
      otpInputRef.current?.focus();
      return;
    }
    if (!trimmedName) {
      setBookErr({
        hi: "कृपया मरीज़ का नाम लिखें।",
        en: "Please enter the patient's name.",
      });
      nameInputRef.current?.focus();
      return;
    }
    if (!age.trim() || !Number.isFinite(parsedAge) || parsedAge < 0 || parsedAge > 120) {
      setBookErr({
        hi: "कृपया सही उम्र (0 से 120 साल) लिखें।",
        en: "Please enter a valid age (0–120 years).",
      });
      return;
    }
    if (trimmedComplaint.length < 2) {
      setBookErr({
        hi: "कृपया मरीज़ की तकलीफ़ लिखें।",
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
          otp: trimmedOtp,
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
          hi: "ओटीपी सही नहीं है या समय समाप्त हो गया है।",
          en: `OTP problem: ${err.message}`,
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
    setStep("phone");
    setOtp("");
    setLastDemoOtp("");
    setOtpBanner("");
    setBookErr(null);
  };

  const handleReset = () => {
    setPhone("");
    setPhoneErr(null);
    setStep("phone");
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
                <h1 className="text-[clamp(1.6rem,3.2vw,2.1rem)] font-semibold leading-tight tracking-[-0.02em] text-[#e6edf3]">
                  OPD booking for a family member
                </h1>
                <p className="text-[16px] leading-[1.7] text-[#c9d1d9]">
                  परिवार के सदस्य के लिए घर बैठे OPD बुकिंग करें।
                </p>
                <p className="text-[13.5px] leading-relaxed text-[#8b949e]">
                  Text-only pre-booking. No personal medical history is ever displayed on this page.
                </p>
              </div>

              <ol className="m-0 flex list-none flex-col gap-2.5 border-t border-white/[0.07] p-0 pt-4 text-[13.5px] text-[#8b949e]">
                <li className="flex items-baseline gap-2.5">
                  <span className="font-mono text-[12px] text-[#5bb3b8]">01</span>
                  <span>Verify mobile number via 4-digit OTP (1 booking / phone / OPD / day)</span>
                </li>
                <li className="flex items-baseline gap-2.5">
                  <span className="font-mono text-[12px] text-[#5bb3b8]">02</span>
                  <span>Enter patient details &amp; problem in Hindi or English</span>
                </li>
                <li className="flex items-baseline gap-2.5">
                  <span className="font-mono text-[12px] text-[#5bb3b8]">03</span>
                  <span>Receive reference slip, room directions &amp; live queue link</span>
                </li>
              </ol>

              {/* Calm life-safety callout */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e05d5d]/25 border-l-2 border-l-[#e05d5d] bg-[#e05d5d]/[0.07] px-4 py-3 text-[13px] text-[#f0b4b4]">
                <span>Chest pain, breathing trouble, fainting, or heavy bleeding?</span>
                <a href="tel:108" className="font-semibold text-white no-underline hover:underline">
                  Dial 108 →
                </a>
              </div>
            </div>

            <form
              onSubmit={handleOtpSubmit}
              noValidate
              data-testid="web-phone-form"
              className="flex flex-col gap-5 rounded-2xl border border-white/[0.08] bg-[#161b22] p-6 sm:p-7"
            >
              <div className="flex flex-col gap-1.5">
                <span className="font-mono text-[11.5px] font-semibold uppercase tracking-[0.08em] text-[#5bb3b8]">
                  Step 1 of 2
                </span>
                <h2 className="text-[18px] font-semibold text-[#e6edf3]">फ़ोन सत्यापन · Mobile verification</h2>
              </div>

              <div className="flex flex-col gap-2">
                <label htmlFor="phone" className="text-[13.5px] font-medium text-[#c9d1d9]">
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
                  className="flex flex-col gap-1.5 rounded-lg border border-[#e05d5d]/30 bg-[#e05d5d]/10 px-3.5 py-2.5 text-[#f09090]"
                >
                  {phoneErr.hi && (
                    <span className="text-[14px] font-medium leading-[1.6]">{phoneErr.hi}</span>
                  )}
                  <span className="text-[13px]">{phoneErr.en}</span>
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
                  {otpLoading ? "Sending…" : "Send OTP / ओटीपी भेजें →"}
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
                <span className="font-mono text-[12px] text-[#5bb3b8]">2/2</span>
                <h1 className="text-[20px] font-semibold text-[#e6edf3]">मरीज़ की जानकारी</h1>
                <span className="text-[13.5px] text-[#656d76]">Patient details</span>
              </div>

              <div className="flex items-center gap-3 text-[13px] text-[#8b949e]">
                <span className="font-mono text-[#c9d1d9]">{phone}</span>
                <button
                  type="button"
                  onClick={() => {
                    setStep("phone");
                    setBookErr(null);
                  }}
                  className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-[#5bb3b8] hover:underline"
                >
                  Change
                </button>
                <span className="text-white/15">·</span>
                <button
                  type="button"
                  disabled={otpLoading}
                  onClick={() => void requestOtp()}
                  className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-[#8b949e] hover:text-[#e6edf3] disabled:opacity-40"
                >
                  Resend OTP
                </button>
              </div>
            </div>

            <form
              onSubmit={handleBookSubmit}
              noValidate
              data-testid="web-book-form"
              className="flex flex-col gap-5 rounded-2xl border border-white/[0.08] bg-[#161b22] p-6"
            >
              {otpBanner && (
                <div
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-[13px] ${
                    otpBannerTone === "ok"
                      ? "border-[#46b980]/30 bg-[#46b980]/[0.08] text-[#8fd3ae]"
                      : "border-[#d8a648]/25 bg-[#d8a648]/[0.08] text-[#e5bc69]"
                  }`}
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
                      className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-[#f4d68c] underline"
                    >
                      Auto-fill
                    </button>
                  )}
                </div>
              )}

              {/* Row 1: Compact 4-digit OTP + Patient Name */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[140px_1fr]">
                <div>
                  <label htmlFor="otp" className="mb-1.5 block text-[13px] font-medium text-[#c9d1d9]">
                    4-digit OTP <span className="text-[#e05d5d]">*</span>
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

                <div>
                  <label htmlFor="name" className="mb-1.5 block text-[13px] font-medium text-[#c9d1d9]">
                    Patient name · मरीज़ का नाम <span className="text-[#e05d5d]">*</span>
                  </label>
                  <input
                    ref={nameInputRef}
                    id="name"
                    type="text"
                    maxLength={80}
                    required
                    data-testid="web-name"
                    placeholder="e.g. Sunita Devi"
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
                  <label htmlFor="age" className="mb-1.5 block text-[13px] font-medium text-[#c9d1d9]">
                    Age · उम्र <span className="text-[#e05d5d]">*</span>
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
                  <span className="mb-1.5 block text-[13px] font-medium text-[#c9d1d9]">
                    Gender · लिंग <span className="font-normal text-[#656d76]">(optional)</span>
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
                              ? "border-[#4ca3a8] bg-[#4ca3a8]/15 text-[#e6edf3]"
                              : "border-white/[0.08] bg-[#12171e] text-[#8b949e] hover:border-white/[0.16] hover:text-[#e6edf3]"
                          }`}
                        >
                          <span>{g.labelEn}</span>
                          <span className="hidden text-[11.5px] opacity-75 sm:inline">{g.labelHi}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Row 3: Complaint */}
              <div>
                <label htmlFor="complaint" className="mb-1.5 block text-[13px] font-medium text-[#c9d1d9]">
                  What is the problem? · तकलीफ़ हिंदी या English में लिखें <span className="text-[#e05d5d]">*</span>
                </label>
                <textarea
                  id="complaint"
                  maxLength={1000}
                  required
                  data-testid="web-complaint"
                  placeholder="e.g. Mother has had knee pain for 3 days / माँ को 3 दिन से घुटने में दर्द है"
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
                <span className="mb-1.5 block text-[13px] font-medium text-[#c9d1d9]">
                  Since when? · कब से? <span className="font-normal text-[#656d76]">(optional)</span>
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
                            ? "border-[#4ca3a8] bg-[#4ca3a8]/15 text-[#e6edf3]"
                            : "border-white/[0.08] bg-[#12171e] text-[#8b949e] hover:border-white/[0.16] hover:text-[#e6edf3]"
                        }`}
                      >
                        <span className="text-[13.5px] font-semibold leading-snug">{d.labelHi}</span>
                        <span className="text-[11.5px] opacity-80">{d.labelEn}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {bookErr && (
                <div
                  role="alert"
                  data-testid="web-error"
                  className="flex flex-col gap-1.5 rounded-lg border border-[#e05d5d]/30 bg-[#e05d5d]/10 px-4 py-3 text-[#f09090]"
                >
                  {bookErr.hi && (
                    <span className="text-[14px] font-medium leading-[1.6]">{bookErr.hi}</span>
                  )}
                  <span className="text-[13px]">{bookErr.en}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.07] pt-4">
                <p className="max-w-[320px] text-[12px] leading-relaxed text-[#656d76]">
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
                  {bookLoading ? "Booking…" : "Book OPD Slot / बुकिंग करें →"}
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
            className="mx-auto grid w-full max-w-[740px] grid-cols-1 items-center gap-6 rounded-2xl border border-t-4 border-white/[0.08] bg-[#161b22] p-6 sm:p-8 md:grid-cols-[1.2fr_240px]"
          >
            <div className="flex flex-col gap-5">
              <div className="inline-flex items-center gap-2 text-[13.5px] font-medium text-[#5ac48d]">
                <span className="h-2 w-2 rounded-full bg-[#46b980]" />
                <span>Pre-Booked · Check in at Counter</span>
              </div>

              <div
                data-testid="web-ref"
                style={{ color: ticketColor }}
                className="text-[3rem] font-bold leading-none tracking-tight tabular-nums"
              >
                {success.ref_code}
              </div>

              <div className="flex flex-col gap-2">
                <div className="text-[20px] font-semibold leading-snug text-[#e6edf3]">
                  {success.opd.name_hi}
                </div>
                <div className="text-[14.5px] text-[#8b949e]">{success.opd.name_en}</div>
              </div>

              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[#12171e] px-4 py-3 text-[14.5px] font-medium text-[#e6edf3]">
                <OpdDot code={success.opd.code} />
                <span>
                  कमरा / Room {success.opd.room_number} — {success.opd.wayfinding_hi}
                </span>
              </div>

              <p className="text-[13.5px] leading-relaxed text-[#8b949e]">
                Check in at the counter before{" "}
                <strong className="font-mono text-[#e6edf3]">
                  {String(success.checkin_cutoff_at).slice(11, 16)}
                </strong>{" "}
                today. {success.checkin_note}
              </p>

              {success.whatsapp_sent && (
                <div
                  data-testid="web-wa-sent"
                  className="flex flex-col gap-1.5 rounded-xl border border-[#46b980]/30 bg-[#46b980]/[0.08] px-4 py-3"
                >
                  <p className="text-[14px] font-medium leading-[1.65] text-[#8fd3ae]">
                    QR कोड और लाइव ट्रैकर लिंक आपके WhatsApp पर भेज दिया गया है।
                  </p>
                  <p className="text-[12.5px] text-[#8fd3ae]/85">
                    QR code &amp; live queue tracker link sent to your WhatsApp.
                  </p>
                </div>
              )}

              {success.whatsapp_status === "failed" && (
                <div className="flex flex-col gap-1.5 rounded-xl border border-[#d8a648]/25 bg-[#d8a648]/[0.08] px-4 py-3">
                  <p className="text-[13.5px] leading-[1.6] text-[#e5bc69]">
                    WhatsApp संदेश नहीं जा सका — कृपया स्क्रीन पर दिया QR कोड या लिंक इस्तेमाल करें।
                  </p>
                  <p className="text-[12.5px] text-[#e5bc69]/85">
                    WhatsApp delivery unavailable right now — use the QR code or live tracker link here.
                  </p>
                </div>
              )}
            </div>

            <div className="flex flex-col items-center gap-4 border-t border-white/[0.07] pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
              <img
                src={success.qr_svg}
                alt="QR code for the queue tracker"
                className="block h-[180px] w-[180px] rounded-xl bg-white p-2.5"
              />
              <a
                href={success.track_slug ? `/track/${success.track_slug}` : success.track_url}
                data-testid="web-track-link"
                className="inline-flex h-11 w-full items-center justify-center rounded-[10px] bg-[#4ca3a8] px-4 text-[14.5px] font-semibold text-[#081315] no-underline transition hover:bg-[#5bb3b8] hover:text-[#081315]"
              >
                Open Live Queue Tracker →
              </a>
              <Button variant="ghost" size="small" onClick={handleReset} className="w-full">
                Book for someone else
              </Button>
            </div>
          </section>
        )}
      </div>

      <EmergencyOverlay visible={blocked108} testId="web-108">
        <h1 className="text-[clamp(1.85rem,5.5vw,2.8rem)] font-bold tracking-tight text-white">
          Emergency Detected
        </h1>
        <div className="flex max-w-[680px] flex-col gap-4">
          <p className="text-[clamp(1.1rem,3vw,1.35rem)] leading-[1.7] text-[#fff2f2]">
            यह इमरजेंसी हो सकती है। कृपया तुरंत 108 डायल करें या नज़दीकी अस्पताल के इमरजेंसी वार्ड जाएँ।
          </p>
          <p className="text-[clamp(0.98rem,2.5vw,1.2rem)] leading-relaxed text-[#fff2f2]/90">
            Dial 108 or go to the nearest Hospital Emergency Ward immediately. No OPD booking was created.
          </p>
        </div>
        <a
          href="tel:108"
          data-testid="tel-108"
          className="inline-flex h-14 items-center justify-center rounded-xl bg-white px-7 text-[18px] font-bold text-[#8c1616] no-underline shadow-[0_8px_24px_rgba(0,0,0,0.3)]"
        >
          Call 108 Now
        </a>
        <button
          type="button"
          onClick={handleCloseBlock}
          className="inline-flex h-10 cursor-pointer items-center justify-center rounded-lg border border-white/40 bg-white/10 px-4 text-[14px] font-medium text-white"
        >
          Close &amp; Start Over
        </button>
      </EmergencyOverlay>
    </PageShell>
  );
}
