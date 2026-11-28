import React, { useCallback, useEffect, useRef, useState } from "react";
import { Badge, type BadgeTone } from "../components/common/Badge";
import { Button } from "../components/common/Button";
import { EmergencyOverlay } from "../components/common/EmergencyOverlay";
import { SimPill } from "../components/common/FeatureBadge";
import { SvgIcon } from "../components/common/SvgIcon";
import { PageShell } from "../components/layout/PageShell";
import { useToast } from "../context/ToastContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useWebSocket } from "../hooks/useWebSocket";
import { api, loadConfig } from "../services/api";
import {
  beep,
  demoWav,
  micSupported,
  speak,
  startRecording,
  stopSpeaking,
  toWav16k,
  unlockAudio,
  type RecorderHandle,
} from "../services/audio";
import type {
  KioskSubmitResponse,
  KioskTranscribeResponse,
  PublicConfig,
  QuestionScript,
  ScriptQuestion,
} from "../types/api";
import { errText } from "../utils/format";

const CATEGORY_TO_OPD: Record<string, string> = {
  pet: "MED",
  chhati: "MED",
  haddi: "ORTHO",
  ent: "ENT",
  mahila: "GYN",
  baccha: "PAED",
  bukhar: "MED",
  other: "MED",
};
const SAFETY_IDS = new Set(["safety", "gyn_danger", "paed_danger"]);

type KioskStep =
  | "consent"
  | "noconsent"
  | "speak"
  | "question"
  | "demographics"
  | "readback"
  | "done"
  | "emergency";

const STEP_META: Record<KioskStep, { index: number; total: number; labelHi: string; labelEn: string }> = {
  consent: { index: 1, total: 4, labelHi: "सहमति", labelEn: "Consent" },
  noconsent: { index: 1, total: 4, labelHi: "काउंटर निर्देश", labelEn: "Counter guidance" },
  speak: { index: 2, total: 4, labelHi: "तकलीफ़", labelEn: "Describe problem" },
  question: { index: 3, total: 4, labelHi: "त्वरित सवाल", labelEn: "Quick questions" },
  demographics: { index: 4, total: 4, labelHi: "जानकारी", labelEn: "Patient details" },
  readback: { index: 4, total: 4, labelHi: "पुष्टि", labelEn: "Confirm" },
  done: { index: 4, total: 4, labelHi: "पूरा हुआ", labelEn: "Done" },
  emergency: { index: 0, total: 4, labelHi: "इमरजेंसी", labelEn: "Emergency" },
};

export default function KioskPage() {
  usePageMeta("OPD Kiosk — सहायता डेस्क", "kiosk", "hi");
  const toast = useToast();
  useWebSocket("kiosk");

  const [cfg, setCfg] = useState<PublicConfig | null>(null);
  const [script, setScript] = useState<QuestionScript | null>(null);
  const [step, setStep] = useState<KioskStep>("consent");

  // Patient state (always wiped on resetAll so zero PII leaks across walk-in patients)
  const [consent, setConsent] = useState(true);
  const [complaint, setComplaint] = useState("");
  const [audioRef, setAudioRef] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [queue, setQueue] = useState<ScriptQuestion[]>([]);
  const [qi, setQi] = useState(0);
  const [patientName, setPatientName] = useState("");
  const [patientAge, setPatientAge] = useState("");
  const [phone, setPhone] = useState("");

  // Voice recording & STT UI
  const [isRecording, setIsRecording] = useState(false);
  const [pttBusy, setPttBusy] = useState(false);
  const [pttLabel, setPttLabel] = useState(() =>
    micSupported() ? "दबाकर बोलें" : "Demo: बोलें"
  );
  const [sttBadge, setSttBadge] = useState<{ tone: BadgeTone; text: string } | null>(null);
  const [rfPreview, setRfPreview] = useState(false);
  const [speakError, setSpeakError] = useState<{ hi: string; en: string } | null>(null);
  const [demoError, setDemoError] = useState<{ hi: string; en: string } | null>(null);

  // Result states
  const [doneData, setDoneData] = useState<{
    refCode: string;
    textHi: string;
    textEn: string;
    duplicate: boolean;
  } | null>(null);
  const [emgData, setEmgData] = useState<{ textHi: string; textEn: string }>({
    textHi: "कृपया तुरंत इमरजेंसी वार्ड जाइए, यहाँ के स्टाफ आपकी मदद करेंगे।",
    textEn:
      "This may be an emergency. Please go to the Emergency Ward immediately — hospital staff here will help you.",
  });

  const recorderRef = useRef<RecorderHandle | null>(null);
  const downAtRef = useRef<number>(0);
  const complaintInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    Promise.all([loadConfig(), api<QuestionScript>("/api/scripts")])
      .then(([c, s]) => {
        setCfg(c);
        setScript(s);
      })
      .catch((e) => {
        toast(`Server unreachable — ${errText(e)}. Use the paper token book.`, "bad");
      });
    return () => {
      stopSpeaking();
    };
  }, [toast]);

  const goStep = useCallback((next: KioskStep) => {
    setStep(next);
    window.scrollTo(0, 0);
  }, []);

  const resetAll = useCallback(() => {
    stopSpeaking();
    recorderRef.current = null;
    setIsRecording(false);
    setPttBusy(false);
    setConsent(true);
    setComplaint("");
    setAudioRef(null);
    setAnswers({});
    setQueue([]);
    setQi(0);
    setPatientName("");
    setPatientAge("");
    setPhone("");
    setSttBadge(null);
    setRfPreview(false);
    setSpeakError(null);
    setDemoError(null);
    setDoneData(null);
    setPttLabel(micSupported() ? "दबाकर बोलें" : "Demo: बोलें");
  }, []);

  const enterSpeak = useCallback(
    (withConsent: boolean, preserveFeedback = false) => {
      setConsent(withConsent);
      setSpeakError(null);
      if (!preserveFeedback) {
        setSttBadge(null);
        setRfPreview(false);
        setPttLabel(micSupported() ? "दबाकर बोलें" : "Demo: बोलें");
      }
      goStep("speak");
    },
    [goStep]
  );

  const submitIntake = useCallback(
    async (overrides?: {
      transcript?: string;
      answers?: Record<string, string>;
      audioRef?: string | null;
      consent?: boolean;
    }) => {
      const finalConsent = overrides?.consent ?? consent;
      const finalTranscript = (overrides?.transcript ?? complaint).trim();
      const finalAnswers = overrides?.answers ?? answers;
      const finalAudioRef = finalConsent
        ? overrides?.audioRef !== undefined
          ? overrides.audioRef
          : audioRef
        : null;
      const ageNum = parseInt(patientAge, 10);

      const body = {
        transcript: finalTranscript,
        answers: finalAnswers,
        consent: finalConsent,
        audio_ref: finalAudioRef,
        patient_name: patientName.trim() || null,
        patient_age: Number.isFinite(ageNum) ? ageNum : null,
        phone: phone.trim() || null,
      };

      try {
        const r = await api<KioskSubmitResponse>("/api/kiosk/submit", { method: "POST", json: body });
        if (r.emergency) {
          const textHi =
            r.speak.text_hi || "कृपया तुरंत इमरजेंसी वार्ड जाइए, यहाँ के स्टाफ आपकी मदद करेंगे।";
          const textEn =
            r.speak.text_en ||
            "This may be an emergency. Please go to the Emergency Ward immediately — hospital staff here will help you.";
          setEmgData({ textHi, textEn });
          goStep("emergency");
          speak(textHi, { browserText: textHi }).then(() => speak(textHi));
          return;
        }
        setDoneData({
          refCode: r.ref_code,
          textHi: r.speak.text_hi || "",
          textEn:
            r.speak.text_en ||
            `Your details have been sent to the counter. Please go to Counter 1 and share reference number ${r.ref_code}.`,
          duplicate: Boolean(r.duplicate_warning),
        });
        goStep("done");
        speak(r.speak.text_hi);
      } catch (e: unknown) {
        const err = e as { code?: string; status?: number };
        if (err.code === "simulated_outage" || err.status === 0) {
          toast("SERVER OFFLINE — USE PAPER TOKEN BOOK. Send the patient to Counter 1.", "bad");
        } else if (err.code === "empty_intake") {
          toast("कृपया पहले तकलीफ़ बताएं या चुनें · Please describe or select the problem first", "bad");
          enterSpeak(finalConsent);
        } else {
          toast(errText(e), "bad");
        }
      }
    },
    [answers, audioRef, complaint, consent, enterSpeak, goStep, patientAge, patientName, phone, toast]
  );

  const transcribe = useCallback(
    async (blob: Blob) => {
      const form = new FormData();
      form.append("file", blob, blob.type.includes("wav") ? "audio.wav" : "audio.webm");
      form.append("consent", "true");
      setPttBusy(true);
      try {
        const r = await api<KioskTranscribeResponse>("/api/kiosk/transcribe", {
          method: "POST",
          form,
          timeout: 30000,
        });
        setAudioRef(r.audio_ref);
        setComplaint(r.transcript || "");
        setSpeakError(null);
        setSttBadge({
          tone: r.stt_ok ? (r.low_confidence ? "warn" : "ok") : "warn",
          text: r.stt_ok
            ? `Transcribed in ${(r.latency_ms / 1000).toFixed(1)}s · ${r.engine || ""}`
            : "आवाज़ साफ़ नहीं — काउंटर स्टाफ़ सुनेंगे · Audio unclear",
        });
        if (r.red_flag_preview) {
          setRfPreview(true);
          await submitIntake({ transcript: r.transcript || "", audioRef: r.audio_ref, consent: true });
        }
      } catch (e) {
        toast(errText(e), "bad");
      } finally {
        setPttBusy(false);
      }
    },
    [submitIntake, toast]
  );

  const stopAndSend = useCallback(async () => {
    const rec = recorderRef.current;
    if (!rec) return;
    recorderRef.current = null;
    setIsRecording(false);
    setPttLabel("भेज रहे हैं…");
    const blob = await rec.stop();
    let upload = blob;
    try {
      upload = await toWav16k(blob);
    } catch {
      /* fall back to original container */
    }
    await transcribe(upload);
    setPttLabel("दोबारा बोलें");
  }, [transcribe]);

  const handlePttPointerDown = async (e: React.PointerEvent) => {
    e.preventDefault();
    if (pttBusy) return;
    if (!micSupported()) {
      await transcribe(demoWav());
      return;
    }
    if (recorderRef.current) {
      await stopAndSend();
      return;
    }
    downAtRef.current = performance.now();
    stopSpeaking();
    try {
      beep();
      recorderRef.current = await startRecording();
      setIsRecording(true);
      setPttLabel("सुन रहे हैं… छोड़ें");
    } catch (err: unknown) {
      const name = (err as { name?: string })?.name;
      toast(
        name === "NotAllowedError"
          ? "Microphone permission denied — allow it in the browser, or type the complaint"
          : "Microphone not available — type the complaint instead",
        "bad"
      );
    }
  };

  const handlePttRelease = () => {
    if (recorderRef.current && performance.now() - downAtRef.current > 600) {
      void stopAndSend();
    }
  };

  const openQuestionAt = useCallback(
    (qList: ScriptQuestion[], index: number) => {
      if (!script || index >= qList.length) {
        goStep("demographics");
        speak("मरीज़ का नाम और उम्र बताइए।");
        return;
      }
      setQueue(qList);
      setQi(index);
      goStep("question");
      speak(qList[index].text_hi);
    },
    [goStep, script]
  );

  const buildQuestionQueue = useCallback(
    (ans: Record<string, string>): ScriptQuestion[] => {
      if (!script) return [];
      const base = [...script.questions];
      const cat = ans.category;
      if (cat && CATEGORY_TO_OPD[cat]) {
        const follow = (script.followups || {})[CATEGORY_TO_OPD[cat]] || [];
        return base.concat(follow);
      }
      return base;
    },
    [script]
  );

  const handleSpeakNext = () => {
    if (consent && !complaint.trim() && !audioRef) {
      setSpeakError({
        hi: "कृपया आगे बढ़ने से पहले बोलकर या लिखकर अपनी तकलीफ़ बताएं।",
        en: "Please speak or type your problem before continuing.",
      });
      complaintInputRef.current?.focus();
      return;
    }
    setSpeakError(null);
    const nextQueue = buildQuestionQueue(answers);
    openQuestionAt(nextQueue, 0);
  };

  const handleAnswer = (q: ScriptQuestion, code: string) => {
    stopSpeaking();
    let nextAnswers: Record<string, string> = { ...answers, [q.id]: code };

    let nextQueue = queue;
    if (q.id === "category") {
      // If category changed, clear only follow-up answers belonging to another category
      if (answers.category && answers.category !== code) {
        const cleaned: Record<string, string> = {};
        for (const [k, v] of Object.entries(nextAnswers)) {
          if (!k.includes("_")) cleaned[k] = v;
        }
        nextAnswers = cleaned;
      }
      const follow = (script?.followups || {})[CATEGORY_TO_OPD[code]] || [];
      nextQueue = queue.filter((x) => !x.id.includes("_")).concat(follow);
    }
    setAnswers(nextAnswers);
    if (SAFETY_IDS.has(q.id) && code === "yes") {
      void submitIntake({ answers: nextAnswers });
      return;
    }
    openQuestionAt(nextQueue, qi + 1);
  };

  const handleQuestionBack = () => {
    stopSpeaking();
    if (qi > 0) {
      openQuestionAt(queue, qi - 1);
    } else {
      enterSpeak(consent, true);
    }
  };

  const handleDemoNext = () => {
    const trimmedName = patientName.trim();
    const parsedAge = parseInt(patientAge.trim(), 10);
    const digitsPhone = phone.replace(/\D/g, "");

    if (!trimmedName) {
      setDemoError({
        hi: "कृपया आगे बढ़ने के लिए मरीज़ का नाम लिखें।",
        en: "Please enter the patient's name to continue.",
      });
      return;
    }
    if (!patientAge.trim() || !Number.isFinite(parsedAge) || parsedAge < 0 || parsedAge > 120) {
      setDemoError({
        hi: "कृपया मरीज़ की सही उम्र (0 से 120 साल) लिखें।",
        en: "Please enter a valid patient age (0–120 years).",
      });
      return;
    }
    if (phone.trim() && digitsPhone.length !== 10) {
      setDemoError({
        hi: "कृपया 10 अंकों का सही मोबाइल नंबर लिखें (या खाली छोड़ दें)।",
        en: "Please enter a valid 10-digit mobile number (or leave blank).",
      });
      return;
    }
    setDemoError(null);

    const cat = script?.questions[0]?.options.find((o) => o.code === answers.category);
    const dur = script?.questions[1]?.options.find((o) => o.code === answers.duration);
    const hiBits: string[] = [];
    if (complaint.trim()) hiBits.push(`आपने कहा: ${complaint.trim().slice(0, 140)}।`);
    if (cat) hiBits.push(`तकलीफ़: ${cat.label_hi}।`);
    if (dur) hiBits.push(`${dur.label_hi}।`);
    if (patientAge.trim()) hiBits.push(`उम्र ${patientAge.trim()} साल।`);

    goStep("readback");
    const hiSpeech = `${hiBits.join(" ") || "आपकी जानकारी मिल गई है।"} क्या यह सही है?`;
    speak(hiSpeech, { browserText: hiSpeech });
  };

  const meta = STEP_META[step];
  const progressPct = step === "done" ? 100 : Math.round((meta.index / meta.total) * 100);
  const ageNum = parseInt(patientAge, 10);
  const showAgeHint = Number.isFinite(ageNum) && ageNum >= 60;
  const currentQuestion = queue[qi];

  // Dynamic option grid sizing based on option count (no awkward stretched cards)
  const optCount = currentQuestion?.options.length || 0;
  const optionGridCls =
    optCount <= 2
      ? "mx-auto grid max-w-[500px] grid-cols-2 gap-4"
      : optCount <= 3
        ? "mx-auto grid max-w-[680px] grid-cols-1 gap-3.5 sm:grid-cols-3"
        : optCount === 4
          ? "mx-auto grid max-w-[640px] grid-cols-2 gap-3.5"
          : "grid grid-cols-2 gap-3 sm:grid-cols-4";

  const readbackRows: Array<{ label: string; primary: string; secondary?: string }> = [];
  if (patientName.trim()) {
    readbackRows.push({
      label: "नाम · Name",
      primary: patientName.trim(),
    });
  }
  if (complaint.trim()) {
    readbackRows.push({
      label: "आपके शब्द · You said",
      primary: `“${complaint.trim().slice(0, 160)}”`,
    });
  }
  const catOpt = script?.questions[0]?.options.find((o) => o.code === answers.category);
  if (catOpt) {
    readbackRows.push({
      label: "तकलीफ़ · Problem",
      primary: catOpt.label_hi,
      secondary: catOpt.label_en,
    });
  }
  const durOpt = script?.questions[1]?.options.find((o) => o.code === answers.duration);
  if (durOpt) {
    readbackRows.push({
      label: "अवधि · Duration",
      primary: durOpt.label_hi,
      secondary: durOpt.label_en,
    });
  }
  if (patientAge.trim()) {
    readbackRows.push({
      label: "उम्र · Age",
      primary: `उम्र ${patientAge.trim()} साल`,
      secondary: `Age ${patientAge.trim()} years`,
    });
  }

  return (
    <PageShell title="Kiosk · सहायता डेस्क">
      <div className="mx-auto flex min-h-[calc(100vh-48px)] max-w-[880px] flex-col px-4 py-6 sm:px-6 sm:py-8">
        {/* Quiet top progress strip — slim, never competes with the patient's main action */}
        {step !== "consent" && step !== "emergency" && (
          <div className="mb-6 space-y-2.5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-baseline gap-2.5">
                <span className="font-mono text-[12px] text-[#656d76] tabular-nums">
                  {meta.index}/{meta.total}
                </span>
                <span className="text-[14px] font-semibold text-[#e6edf3]">{meta.labelHi}</span>
                <span className="text-[13px] text-[#656d76]">{meta.labelEn}</span>
              </div>
              <button
                type="button"
                title="Start over for a new patient"
                onClick={() => {
                  resetAll();
                  goStep("consent");
                }}
                className="cursor-pointer border-0 bg-transparent px-1 py-0.5 text-[13px] font-medium text-[#8b949e] transition hover:text-[#e6edf3]"
              >
                ↺ नया मरीज़
              </button>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-[#4ca3a8] transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {/* Main Kiosk Stage — vertically centered so every step fits comfortably without scrolling */}
        <main className="flex flex-1 flex-col justify-center">
          {/* 0. WELCOME & CONSENT — Balanced 2-column landscape layout, human-proportioned choice cards */}
          {step === "consent" && (
            <section
              data-testid="step-consent"
              className="grid grid-cols-1 items-center gap-8 md:grid-cols-[1.15fr_1fr] md:gap-10"
            >
              <div className="flex flex-col gap-5">
                <div className="inline-flex items-center gap-2 text-[13px] font-medium text-[#5bb3b8]">
                  <SvgIcon name="shield" size={16} />
                  <span>SRN Aspatal · OPD सहायता डेस्क</span>
                </div>
                <h1 className="text-[clamp(1.75rem,3.6vw,2.35rem)] font-semibold leading-[1.3] tracking-[-0.02em] text-[#e6edf3]">
                  नमस्ते,
                  <br />
                  पंजीकरण में मदद के लिए तैयार हैं
                </h1>
                <div className="flex flex-col gap-4 pt-1">
                  <p className="text-[16.5px] leading-[1.7] text-[#c9d1d9]">
                    {script?.consent_hi ||
                      "आपकी आवाज़ और जानकारी सिर्फ इलाज के लिए रखी जाएगी, 30 दिन में डिलीट हो जाएगी।"}
                  </p>
                  <p className="text-[14px] leading-relaxed text-[#8b949e]">
                    {script?.consent_en ||
                      "Your voice and details are kept only for your treatment and automatically deleted after 30 days. You may also go directly to the counter without recording."}
                  </p>
                </div>
              </div>

              <div className="space-y-3.5">
                <button
                  type="button"
                  data-testid="btn-consent"
                  onClick={() => {
                    unlockAudio();
                    resetAll();
                    speak(
                      "आपकी आवाज़ और जानकारी सिर्फ इलाज के लिए रखी जाएगी, 30 दिन में डिलीट हो जाएगी। अपनी तकलीफ बताइए।"
                    );
                    enterSpeak(true);
                  }}
                  className="group flex w-full cursor-pointer items-center gap-4 rounded-2xl border border-[#4ca3a8] bg-[#4ca3a8] p-5 text-left text-[#081315] transition hover:bg-[#5bb3b8] active:translate-y-[1px]"
                >
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#081315]/12">
                    <SvgIcon name="mic" size={24} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[18px] font-bold leading-snug">हाँ, शुरू करें</span>
                    <span className="mt-1.5 block text-[13px] font-medium opacity-80">
                      Yes, start · Voice or assisted check-in
                    </span>
                  </span>
                  <span className="text-[20px] font-semibold transition group-hover:translate-x-0.5">→</span>
                </button>

                <button
                  type="button"
                  data-testid="btn-noconsent"
                  onClick={() => {
                    unlockAudio();
                    resetAll();
                    setConsent(false);
                    goStep("noconsent");
                    speak("कोई बात नहीं। कृपया सीधे काउंटर 1 पर जाएं।");
                  }}
                  className="group flex w-full cursor-pointer items-center gap-4 rounded-2xl border border-white/[0.1] bg-[#161b22] p-5 text-left text-[#e6edf3] transition hover:border-white/[0.2] hover:bg-[#1b222c] active:translate-y-[1px]"
                >
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] text-[#8b949e]">
                    <SvgIcon name="clipboard" size={22} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[16px] font-semibold leading-snug">
                      बिना रिकॉर्डिंग काउंटर जाएं
                    </span>
                    <span className="mt-1.5 block text-[13px] text-[#8b949e]">
                      Go directly to Counter 1 — care is never refused
                    </span>
                  </span>
                </button>
              </div>
            </section>
          )}

          {/* NO CONSENT — Calm, concise guidance */}
          {step === "noconsent" && (
            <section
              data-testid="step-noconsent"
              className="mx-auto w-full max-w-[520px] space-y-6 rounded-2xl border border-white/[0.08] bg-[#161b22] p-7 text-center"
            >
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#4ca3a8]/12 text-[#5bb3b8]">
                <SvgIcon name="clipboard" size={24} />
              </div>
              <div className="flex flex-col gap-3.5">
                <h1 className="text-[24px] font-semibold leading-snug text-[#e6edf3]">
                  कृपया सीधे काउंटर 1 पर जाएं
                </h1>
                <p className="text-[16px] leading-[1.7] text-[#c9d1d9]">
                  रिकॉर्डिंग के बिना भी आपका पूरा इलाज होगा।
                </p>
                <p className="text-[14px] leading-relaxed text-[#8b949e]">
                  Please go directly to Counter 1. You will receive full medical care even without voice
                  recording.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <Button
                  size="big"
                  data-testid="btn-tap-only"
                  onClick={() => enterSpeak(false)}
                >
                  सिर्फ बटन से भरें · Tap-only
                </Button>
                <Button
                  variant="primary"
                  size="big"
                  onClick={() => {
                    resetAll();
                    goStep("consent");
                  }}
                >
                  नया मरीज़ / New patient
                </Button>
              </div>
            </section>
          )}

          {/* 1. SPEAK / DESCRIBE COMPLAINT — Side-by-side Voice + Text workspace on tablet/desktop */}
          {step === "speak" && (
            <section data-testid="step-speak" className="w-full">
              <div
                className={
                  consent
                    ? "grid grid-cols-1 items-stretch gap-6 md:grid-cols-[290px_1fr]"
                    : "mx-auto max-w-[540px]"
                }
              >
                {/* Voice column */}
                {consent && (
                  <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-white/[0.08] bg-[#161b22] p-6 text-center">
                    <button
                      type="button"
                      disabled={pttBusy}
                      data-testid="btn-ptt"
                      aria-label="Push to talk"
                      onPointerDown={handlePttPointerDown}
                      onPointerUp={handlePttRelease}
                      onPointerLeave={handlePttRelease}
                      className={`flex h-[156px] w-[156px] cursor-pointer touch-none select-none flex-col items-center justify-center gap-2 rounded-full border-2 transition active:enabled:scale-[0.97] disabled:opacity-45 ${
                        isRecording
                          ? "animate-ptt-pulse border-[#e05d5d] bg-[#e05d5d]/15 text-[#e05d5d]"
                          : "border-[#4ca3a8] bg-[#1b222c] text-[#5bb3b8] shadow-[0_8px_24px_rgba(0,0,0,0.35)] hover:enabled:bg-[#222a36]"
                      }`}
                    >
                      <SvgIcon name="mic" size={40} stroke={1.75} />
                      <span
                        className={`px-3 text-[14px] font-semibold ${
                          isRecording ? "text-[#ffd4d4]" : "text-[#e6edf3]"
                        }`}
                      >
                        {pttLabel}
                      </span>
                    </button>

                    <div className="space-y-1.5">
                      <div className="text-[14.5px] font-medium text-[#c9d1d9]">बटन दबाकर बोलें</div>
                      <div className="text-[12.5px] text-[#656d76]">Hold to speak, release to send</div>
                    </div>

                    {sttBadge && (
                      <Badge tone={sttBadge.tone} data-testid="stt-badge" className="max-w-full whitespace-normal text-center">
                        {sttBadge.text}
                      </Badge>
                    )}
                  </div>
                )}

                {/* Transcript / Volunteer entry column */}
                <div className="flex flex-col justify-between gap-5 rounded-2xl border border-white/[0.08] bg-[#161b22] p-6">
                  <div className="space-y-4">
                    <div className="flex flex-col gap-2">
                      <h1 className="text-[22px] font-semibold text-[#e6edf3]">
                        अपनी तकलीफ बताइए
                      </h1>
                      <p className="text-[14px] leading-relaxed text-[#8b949e]">
                        {consent
                          ? "आवाज़ यहाँ लिखकर दिखेगी — या वॉलंटियर सीधे टाइप कर सकते हैं"
                          : "तकलीफ लिखें या सीधे अगले सवालों पर जाएं · Type complaint or continue to tap questions"}
                      </p>
                    </div>

                    <div>
                      <label htmlFor="complaint" className="sr-only">
                        Complaint (Hindi or English)
                      </label>
                      <textarea
                        ref={complaintInputRef}
                        id="complaint"
                        data-testid="kiosk-complaint"
                        value={complaint}
                        onChange={(e) => {
                          setComplaint(e.target.value);
                          if (speakError) setSpeakError(null);
                        }}
                        placeholder="जैसे: घुटने में तीन दिन से दर्द है · e.g. Knee pain for 3 days"
                        className="vaani-input min-h-[128px] resize-y text-[16px] leading-relaxed"
                      />
                    </div>

                    {speakError && (
                      <div
                        role="alert"
                        data-testid="kiosk-speak-error"
                        className="flex flex-col gap-1.5 rounded-lg border border-[#d8a648]/35 bg-[#d8a648]/10 px-4 py-3 text-[#f0ca78]"
                      >
                        <span className="text-[14.5px] font-medium leading-[1.6]">{speakError.hi}</span>
                        <span className="text-[13px] opacity-85">{speakError.en}</span>
                      </div>
                    )}

                    {rfPreview && (
                      <div className="rounded-lg border border-[#e05d5d]/30 bg-[#e05d5d]/12 px-4 py-2.5 text-[13.5px] font-medium text-[#f09090]">
                        आपातकालीन लक्षण मिले — तुरंत जाँच की जा रही है · Red-flag symptoms detected.
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
                    <span className="text-[12.5px] text-[#656d76]">
                      हिंदी या English दोनों समझेगा
                    </span>
                    <Button
                      variant="primary"
                      size="big"
                      data-testid="btn-speak-next"
                      onClick={handleSpeakNext}
                      className="min-w-[160px]"
                    >
                      आगे बढ़ें / Next →
                    </Button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 2. CLOSED-ENDED QUESTIONS — Focused prompt + well-proportioned tactile tiles */}
          {step === "question" && currentQuestion && (
            <section data-testid="step-question" className="w-full space-y-6">
              <div className="flex items-center justify-between gap-3">
                <Button variant="ghost" size="small" onClick={handleQuestionBack}>
                  ← पिछला / Back
                </Button>
                <span className="font-mono text-[13px] text-[#8b949e] tabular-nums">
                  प्रश्न {qi + 1} / {queue.length}
                </span>
                <Button variant="ghost" size="small" onClick={() => speak(currentQuestion.text_hi)}>
                  <SvgIcon name="volume" size={15} /> दोबारा सुनें
                </Button>
              </div>

              <div className="flex flex-col gap-3 text-center">
                <h1 className="text-[clamp(1.45rem,3.4vw,1.95rem)] font-semibold leading-snug text-[#e6edf3]">
                  {currentQuestion.text_hi}
                </h1>
                {currentQuestion.text_en && (
                  <p className="text-[15px] leading-relaxed text-[#8b949e]">{currentQuestion.text_en}</p>
                )}
              </div>

              <div className={optionGridCls}>
                {currentQuestion.options.map((o) => {
                  const isSelected = answers[currentQuestion.id] === o.code;
                  return (
                    <button
                      key={o.code}
                      type="button"
                      aria-pressed={isSelected}
                      data-testid={`opt-${currentQuestion.id}-${o.code}`}
                      onClick={() => handleAnswer(currentQuestion, o.code)}
                      className={`relative flex min-h-[118px] cursor-pointer flex-col items-center justify-center gap-2.5 rounded-2xl border px-4 py-4 text-center transition active:scale-[0.98] ${
                        isSelected
                          ? "border-[#4ca3a8] bg-[#4ca3a8]/15 text-[#e6edf3] ring-1 ring-[#4ca3a8]/40"
                          : "border-white/[0.09] bg-[#161b22] text-[#e6edf3] hover:border-[#4ca3a8] hover:bg-[#1b252c]"
                      }`}
                    >
                      {isSelected && (
                        <span className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-full bg-[#4ca3a8] px-2 py-0.5 text-[11px] font-bold text-[#081315]">
                          ✓ चुना गया
                        </span>
                      )}
                      <span className="text-[#5bb3b8]" aria-hidden="true">
                        <SvgIcon name={o.icon || "other"} size={28} stroke={1.75} />
                      </span>
                      <span className="flex flex-col gap-1">
                        <span className="block text-[16px] font-semibold leading-snug">{o.label_hi}</span>
                        <span className="block text-[12.5px] text-[#8b949e]">{o.label_en}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              {answers[currentQuestion.id] && (
                <div className="flex justify-end pt-1">
                  <Button
                    variant="primary"
                    size="default"
                    onClick={() => handleAnswer(currentQuestion, answers[currentQuestion.id])}
                  >
                    यही रखें और आगे बढ़ें / Keep &amp; Next →
                  </Button>
                </div>
              )}
            </section>
          )}

          {/* 3. DEMOGRAPHICS — Crisp, proportional form (Age narrower than Phone!) */}
          {step === "demographics" && (
            <section
              data-testid="step-demographics"
              className="mx-auto w-full max-w-[540px] space-y-6 rounded-2xl border border-white/[0.08] bg-[#161b22] p-6 sm:p-7"
            >
              <div className="flex flex-col gap-2">
                <h1 className="text-[22px] font-semibold text-[#e6edf3]">
                  मरीज़ की जानकारी
                </h1>
                <p className="text-[14px] leading-relaxed text-[#8b949e]">
                  Patient details · Name &amp; age required (age 60+ suggests Priority lane)
                </p>
              </div>

              <div className="space-y-4">
                <div>
                  <label htmlFor="p-name" className="mb-1.5 block text-[13.5px] font-medium text-[#c9d1d9]">
                    नाम / Name <span className="text-[#e05d5d]">*</span>
                  </label>
                  <input
                    id="p-name"
                    type="text"
                    required
                    data-testid="kiosk-name"
                    autoComplete="off"
                    maxLength={80}
                    placeholder="e.g. Ramkali Devi"
                    value={patientName}
                    onChange={(e) => {
                      setPatientName(e.target.value);
                      if (demoError) setDemoError(null);
                    }}
                    className="vaani-input h-11 text-[16px]"
                  />
                </div>

                <div className="grid grid-cols-[120px_1fr] gap-3.5">
                  <div>
                    <label htmlFor="p-age" className="mb-1.5 block text-[13.5px] font-medium text-[#c9d1d9]">
                      उम्र / Age <span className="text-[#e05d5d]">*</span>
                    </label>
                    <input
                      id="p-age"
                      type="number"
                      required
                      data-testid="kiosk-age"
                      min={0}
                      max={120}
                      inputMode="numeric"
                      placeholder="62"
                      value={patientAge}
                      onChange={(e) => {
                        setPatientAge(e.target.value);
                        if (demoError) setDemoError(null);
                      }}
                      className="vaani-input h-11 text-[16px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="p-phone" className="mb-1.5 block text-[13.5px] font-medium text-[#c9d1d9]">
                      फ़ोन (वैकल्पिक) / Phone
                    </label>
                    <input
                      id="p-phone"
                      type="tel"
                      data-testid="kiosk-phone"
                      inputMode="tel"
                      maxLength={14}
                      placeholder="10-digit mobile"
                      value={phone}
                      onChange={(e) => {
                        setPhone(e.target.value);
                        if (demoError) setDemoError(null);
                      }}
                      className="vaani-input h-11 text-[16px]"
                    />
                  </div>
                </div>
              </div>

              {demoError && (
                <div
                  role="alert"
                  data-testid="kiosk-demo-error"
                  className="flex flex-col gap-1.5 rounded-lg border border-[#d8a648]/35 bg-[#d8a648]/10 px-4 py-3 text-[#f0ca78]"
                >
                  <span className="text-[14.5px] font-medium leading-[1.6]">{demoError.hi}</span>
                  <span className="text-[13px] opacity-85">{demoError.en}</span>
                </div>
              )}

              {showAgeHint && (
                <div className="flex items-center gap-2 rounded-lg border border-[#4ca3a8]/25 bg-[#4ca3a8]/10 px-3.5 py-2.5 text-[13.5px] text-[#9ad5d8]">
                  <span>★</span>
                  <span>Senior citizen (60+) — Priority lane will be suggested at the counter.</span>
                </div>
              )}

              <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
                <Button
                  variant="ghost"
                  size="default"
                  onClick={() => openQuestionAt(queue, Math.max(0, queue.length - 1))}
                >
                  ← पिछला
                </Button>
                <Button
                  variant="primary"
                  size="big"
                  data-testid="btn-demo-next"
                  onClick={handleDemoNext}
                  className="min-w-[160px]"
                >
                  आगे बढ़ें / Review →
                </Button>
              </div>
            </section>
          )}

          {/* 4. READ-BACK — Clean scannable confirmation card + balanced side-by-side controls */}
          {step === "readback" && (
            <section
              data-testid="step-readback"
              className="mx-auto w-full max-w-[560px] space-y-6 rounded-2xl border border-white/[0.08] bg-[#161b22] p-6 sm:p-7"
            >
              <div className="flex flex-col gap-2">
                <h1 className="text-[22px] font-semibold text-[#e6edf3]">
                  क्या यह जानकारी सही है?
                </h1>
                <p className="text-[14px] leading-relaxed text-[#8b949e]">
                  Is this correct? Confirm to send your draft directly to Counter 1.
                </p>
              </div>

              <div
                data-testid="readback-text"
                className="divide-y divide-white/[0.07] rounded-xl border border-white/[0.06] bg-[#12171e] px-4"
              >
                {!readbackRows.length ? (
                  <div className="flex flex-col gap-2.5 py-4">
                    <p className="text-[16px] leading-[1.65] text-[#e6edf3]">आपकी जानकारी मिल गई है।</p>
                    <p className="text-[13.5px] text-[#8b949e]">Your details have been captured.</p>
                  </div>
                ) : (
                  readbackRows.map((row) => (
                    <div key={row.label} className="py-3.5">
                      <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#656d76]">
                        {row.label}
                      </div>
                      <div className="text-[16.5px] font-semibold leading-snug text-[#e6edf3]">
                        {row.primary}
                      </div>
                      {row.secondary && (
                        <div className="mt-1.5 text-[13px] text-[#8b949e]">{row.secondary}</div>
                      )}
                    </div>
                  ))
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <Button
                  variant="ghost"
                  size="big"
                  onClick={() => {
                    enterSpeak(consent, true);
                  }}
                >
                  ↺ सुधारें / Edit
                </Button>
                <Button
                  variant="primary"
                  size="big"
                  data-testid="btn-submit"
                  onClick={() => void submitIntake()}
                  className="min-w-[220px]"
                >
                  <SvgIcon name="check" size={18} />
                  सही है — काउंटर भेजें
                </Button>
              </div>
            </section>
          )}

          {/* 5. DONE — Crisp hospital reference ticket */}
          {step === "done" && doneData && (
            <section
              data-testid="step-done"
              className="mx-auto w-full max-w-[460px] overflow-hidden rounded-2xl border border-white/[0.09] bg-[#161b22] text-center"
            >
              <div className="h-1.5 w-full bg-[#4ca3a8]" />
              <div className="space-y-5 p-7">
                <div className="space-y-2">
                  <div className="text-[14px] font-medium text-[#5ac48d]">
                    ✓ काउंटर 1 पर जानकारी भेज दी गई है
                  </div>
                  <div className="text-[13px] text-[#8b949e]">
                    Your reference number · आपका रेफ़रेंस नंबर
                  </div>
                </div>

                <div
                  data-testid="ref-number"
                  className="rounded-xl bg-[#12171e] py-5 text-[clamp(3.2rem,12vw,4.5rem)] font-bold leading-none tracking-tight text-[#5bb3b8] tabular-nums"
                >
                  {doneData.refCode}
                </div>

                <div className="flex flex-col gap-3.5">
                  <p className="text-[16.5px] leading-[1.7] text-[#e6edf3]">{doneData.textHi}</p>
                  <p className="text-[14px] leading-relaxed text-[#8b949e]">{doneData.textEn}</p>
                </div>

                {doneData.duplicate && (
                  <p className="m-0 rounded-lg border border-[#d8a648]/30 bg-[#d8a648]/10 px-3.5 py-2.5 text-[13px] text-[#e5bc69]">
                    Same patient already registered today — counter clerk will verify.
                  </p>
                )}

                <div className="pt-2">
                  <Button
                    variant="primary"
                    size="big"
                    data-testid="btn-new"
                    onClick={() => {
                      resetAll();
                      goStep("consent");
                    }}
                    className="min-w-[220px]"
                  >
                    नया मरीज़ / New patient
                  </Button>
                </div>
              </div>
            </section>
          )}
        </main>

        {/* Subtle footer sim status (stays out of the patient's line of sight) */}
        <footer className="mt-6 flex flex-wrap items-center justify-center gap-2">
          <SimPill features={cfg?.features} featureKey="stt" what="Speech-to-text" />
          <SimPill features={cfg?.features} featureKey="tts" what="Voice" />
        </footer>
      </div>

      {/* Emergency takeover */}
      <EmergencyOverlay visible={step === "emergency"} testId="kiosk-emergency">
        <div className="animate-flash" aria-hidden="true">
          <SvgIcon name="alert" size={68} stroke={2} />
        </div>
        <h1 className="text-[clamp(1.85rem,5.5vw,2.8rem)] font-bold tracking-tight text-white">
          यह इमरजेंसी हो सकती है · Emergency Detected
        </h1>
        <div className="flex max-w-[680px] flex-col gap-4">
          <p className="text-[clamp(1.1rem,3vw,1.35rem)] leading-[1.7] text-[#fff2f2]">
            {emgData.textHi}
          </p>
          <p className="text-[clamp(0.98rem,2.5vw,1.2rem)] leading-relaxed text-[#fff2f2]/90">
            {emgData.textEn}
          </p>
        </div>
        <p className="text-[13.5px] opacity-85">
          Counter staff have received an immediate Casualty Alert. No OPD token was created.
        </p>
        <button
          type="button"
          onClick={() => {
            resetAll();
            goStep("consent");
          }}
          className="mt-2 inline-flex h-12 cursor-pointer items-center justify-center rounded-xl border-0 bg-white px-7 text-[15.5px] font-bold text-[#8c1616] shadow-[0_8px_24px_rgba(0,0,0,0.3)]"
        >
          नया मरीज़ / New patient
        </button>
      </EmergencyOverlay>
    </PageShell>
  );
}
