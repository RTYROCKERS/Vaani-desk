import { useCallback, useEffect, useRef, useState } from "react";
import { appUrl, BASE_URL } from "../utils/base";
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
  ensureMic,
  listen,
  micSupported,
  prefetchSpeech,
  releaseMic,
  speak,
  stopSpeaking,
  toWav16k,
  unlockAudio,
} from "../services/audio";
import type {
  KioskAnswerResponse,
  KioskSubmitResponse,
  KioskTranscribeResponse,
  KioskUnderstanding,
  PatientOpdInfo,
  PublicConfig,
  QuestionScript,
  ScriptQuestion,
} from "../types/api";
import { errText } from "../utils/format";

/**
 * /kiosk — VOICE-FIRST help desk. After one tap ("हाँ, शुरू करें") the kiosk talks and listens by itself:
 *   complaint → (department + duration understood from the patient's own words) → only the questions that are
 *   still open → name/age → read-back "सही है?" → reference ticket with the suggested department.
 * Every step still has big buttons / text boxes so a volunteer (or the patient) can tap instead. Any tap or
 * typing interrupts the voice loop at once, and a newer prompt always cancels an older one (no stale audio).
 */

const CATEGORY_TO_OPD: Record<string, string | undefined> = {
  pet: "MED",
  chhati: "MED",
  haddi: "ORTHO",
  ent: "ENT",
  mahila: "GYN",
  baccha: "PAED",
  bukhar: "MED",
  other: undefined, // "something else": no department implied — the patient's words decide
};
const SAFETY_IDS = new Set(["safety", "gyn_danger", "paed_danger"]);
const AUTO_RESET_MS = 60_000;

const P = {
  consent: "आपकी आवाज़ सिर्फ इलाज के लिए रखी जाएगी, 30 दिन में डिलीट हो जाएगी।",
  askComplaint: "अपनी तकलीफ बताइए। बीप के बाद बोलिए।",
  notHeard: "माफ़ कीजिए, आवाज़ नहीं आई। अपनी तकलीफ फिर से बोलिए।",
  notUnderstood: "माफ़ कीजिए, समझ नहीं आया।",
  answerHint: "जवाब बोलिए, या स्क्रीन पर बटन दबाइए।",
  askNameAge: "मरीज़ का नाम और उम्र बताइए।",
  askAge: "उम्र कितने साल है?",
  isCorrect: "क्या यह सही है? हाँ या नहीं बोलिए।",
  restart: "ठीक है, फिर से बताइए।",
  noConsent: "कोई बात नहीं। कृपया सीधे काउंटर 1 पर जाएं।",
};

type KioskStep = "consent" | "noconsent" | "speak" | "question" | "demographics" | "readback" | "done" | "emergency";
type VoiceState = "idle" | "speaking" | "listening" | "thinking";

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

interface Draft {
  consent: boolean;
  complaint: string;
  audioRef: string | null;
  understanding: KioskUnderstanding | null;
  answers: Record<string, string>;
  queue: ScriptQuestion[];
  qi: number;
  name: string;
  age: string;
  phone: string;
}

const emptyDraft = (): Draft => ({
  consent: true,
  complaint: "",
  audioRef: null,
  understanding: null,
  answers: {},
  queue: [],
  qi: 0,
  name: "",
  age: "",
  phone: "",
});

async function asWav(blob: Blob): Promise<Blob> {
  try {
    return await toWav16k(blob);
  } catch {
    return blob;
  }
}

export default function KioskPage() {
  usePageMeta("OPD Kiosk — सहायता डेस्क", "kiosk", "hi");
  const toast = useToast();
  useWebSocket("kiosk");

  const [cfg, setCfg] = useState<PublicConfig | null>(null);
  const [script, setScript] = useState<QuestionScript | null>(null);
  const [step, setStep] = useState<KioskStep>("consent");
  const [draft, setDraftState] = useState<Draft>(emptyDraft);
  const [voice, setVoice] = useState<VoiceState>("idle");
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState("");
  const [hint, setHint] = useState<{ hi: string; en: string } | null>(null);
  const [sttBadge, setSttBadge] = useState<{ tone: BadgeTone; text: string } | null>(null);
  const [micDenied, setMicDenied] = useState(false);
  const [formError, setFormError] = useState<{ hi: string; en: string } | null>(null);
  const [doneData, setDoneData] = useState<{
    refCode: string;
    textHi: string;
    textEn: string;
    duplicate: boolean;
    opd: PatientOpdInfo | null;
  } | null>(null);
  const [emgData, setEmgData] = useState({
    textHi: "कृपया तुरंत इमरजेंसी वार्ड जाइए, यहाँ के स्टाफ आपकी मदद करेंगे।",
    textEn: "This may be an emergency. Please go to the Emergency Ward immediately — hospital staff here will help you.",
  });

  // The voice loop is async; it reads the latest draft from a ref and stops as soon as the session changes.
  const draftRef = useRef<Draft>(draft);
  const sessionRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const resetTimer = useRef<number | null>(null);
  const scriptRef = useRef<QuestionScript | null>(null);
  scriptRef.current = script;

  const setDraft = useCallback((patch: Partial<Draft>) => {
    draftRef.current = { ...draftRef.current, ...patch };
    setDraftState(draftRef.current);
  }, []);

  const voiceOn = draft.consent && micSupported() && !micDenied;
  // In demo mode STT is simulated, so spoken ANSWERS cannot be understood — questions are tapped instead.
  const sttLive = Boolean(cfg && cfg.features?.stt !== "demo_simulation");
  const voiceOnRef = useRef(voiceOn);
  voiceOnRef.current = voiceOn;
  const answersByVoiceRef = useRef(false);
  answersByVoiceRef.current = voiceOn && sttLive;

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register(appUrl("/sw.js"), { scope: BASE_URL }).catch(() => {});
    }
    Promise.all([loadConfig(), api<QuestionScript>("/api/scripts")])
      .then(([c, s]) => {
        setCfg(c);
        setScript(s);
        // fixed prompts are fetched now, so they play instantly later
        const qs = [...s.questions, ...Object.values(s.followups || {}).flat()];
        prefetchSpeech([P.consent + " " + P.askComplaint, P.askComplaint, P.notHeard, P.answerHint,
          P.askNameAge, P.askAge, P.isCorrect, ...qs.map((q) => q.text_hi)]);
      })
      .catch((e) => toast(`Server unreachable — ${errText(e)}. Use the paper token book.`, "bad"));
    return () => {
      sessionRef.current++;
      abortRef.current?.abort();
      stopSpeaking();
      releaseMic();
      if (resetTimer.current) window.clearTimeout(resetTimer.current);
    };
  }, [toast]);

  // ------------------------------------------------------------------------------------------ voice helpers

  const alive = (s: number) => sessionRef.current === s;

  /** Stop talking/listening right now (a tap, typing, or a new patient). Returns the new session id. */
  const interrupt = useCallback((): number => {
    sessionRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    stopSpeaking();
    setVoice("idle");
    setLevel(0);
    return sessionRef.current;
  }, []);

  const say = useCallback(async (s: number, text: string): Promise<boolean> => {
    if (!alive(s)) return false;
    setVoice("speaking");
    const r = await speak(text);
    if (alive(s)) setVoice("idle");
    return alive(s) && r !== "cancelled";
  }, []);

  const hear = useCallback(async (s: number, opts: { waitMs?: number; maxMs?: number } = {}): Promise<Blob | null> => {
    if (!alive(s) || !voiceOnRef.current) return null;
    const ctl = new AbortController();
    abortRef.current = ctl;
    setVoice("listening");
    beep(); // "बीप के बाद बोलिए" — the cue to start talking
    await new Promise((r) => window.setTimeout(r, 280));
    if (!alive(s)) return null;
    try {
      const blob = await listen({ signal: ctl.signal, onLevel: setLevel, waitForSpeechMs: opts.waitMs ?? 7000,
        maxMs: opts.maxMs ?? 15000 });
      return alive(s) ? blob : null;
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name === "NotAllowedError" || name === "NotFoundError" || name === "NotReadableError") {
        setMicDenied(true);
        setHint({ hi: "माइक नहीं मिला — कृपया लिखें या बटन दबाएं।", en: "Microphone unavailable — please type or tap." });
      }
      return null;
    } finally {
      if (abortRef.current === ctl) abortRef.current = null;
      if (alive(s)) {
        setVoice("idle");
        setLevel(0);
      }
    }
  }, []);

  const goStep = useCallback((next: KioskStep) => {
    setStep(next);
    window.scrollTo(0, 0);
  }, []);

  const resetAll = useCallback(() => {
    interrupt();
    releaseMic();
    if (resetTimer.current) window.clearTimeout(resetTimer.current);
    resetTimer.current = null;
    draftRef.current = emptyDraft();
    setDraftState(draftRef.current);
    setHeard("");
    setHint(null);
    setSttBadge(null);
    setFormError(null);
    setDoneData(null);
  }, [interrupt]);

  const newPatient = useCallback(() => {
    resetAll();
    goStep("consent");
  }, [goStep, resetAll]);

  // ------------------------------------------------------------------------------------------ submit

  const submitIntake = useCallback(
    async (s: number, extra?: { transcript?: string; answers?: Record<string, string> }) => {
      const d = draftRef.current;
      const ageNum = parseInt(d.age, 10);
      const body = {
        transcript: (extra?.transcript ?? d.complaint).trim(),
        answers: extra?.answers ?? d.answers,
        consent: d.consent,
        audio_ref: d.consent ? d.audioRef : null,
        patient_name: d.name.trim() || null,
        patient_age: Number.isFinite(ageNum) ? ageNum : null,
        phone: d.phone.trim() || null,
      };
      setVoice("thinking");
      try {
        const r = await api<KioskSubmitResponse>("/api/kiosk/submit", { method: "POST", json: body });
        if (!alive(s)) return;
        setVoice("idle");
        if (r.emergency) {
          const textHi = r.speak.text_hi || emgData.textHi;
          const textEn = r.speak.text_en || emgData.textEn;
          setEmgData({ textHi, textEn });
          goStep("emergency");
          if (await say(s, textHi)) await say(s, textHi);
          return;
        }
        setDoneData({
          refCode: r.ref_code,
          textHi: r.speak.text_hi || "",
          textEn: r.speak.text_en || `Please go to Counter 1 and share reference number ${r.ref_code}.`,
          duplicate: Boolean(r.duplicate_warning),
          opd: r.suggested_opd || null,
        });
        goStep("done");
        releaseMic();
        resetTimer.current = window.setTimeout(() => {
          if (alive(s)) newPatient();
        }, AUTO_RESET_MS);
        await say(s, r.speak.text_hi || "");
      } catch (e: unknown) {
        if (alive(s)) setVoice("idle");
        const err = e as { code?: string; status?: number };
        if (err.code === "simulated_outage" || err.status === 0) {
          toast("SERVER OFFLINE — USE PAPER TOKEN BOOK. Send the patient to Counter 1.", "bad");
        } else if (err.code === "empty_intake") {
          toast("कृपया पहले तकलीफ़ बताएं या चुनें · Please describe or select the problem first", "bad");
          goStep("speak");
        } else {
          toast(errText(e), "bad");
        }
      }
    },
    [emgData.textEn, emgData.textHi, goStep, newPatient, say, toast]
  );

  // ------------------------------------------------------------------------------------------ questions

  const buildQueue = useCallback((answers: Record<string, string>, u: KioskUnderstanding | null): ScriptQuestion[] => {
    const sc = scriptRef.current;
    if (!sc) return [];
    const byId = Object.fromEntries(sc.questions.map((q) => [q.id, q]));
    const out: ScriptQuestion[] = [];
    if (!answers.category && byId.category) out.push(byId.category);
    if (!answers.duration && byId.duration) out.push(byId.duration);
    if (byId.safety) out.push(byId.safety);
    const opd = u?.opd_code || CATEGORY_TO_OPD[answers.category || ""];
    if (opd) out.push(...((sc.followups || {})[opd] || []));
    return out;
  }, []);

  const askAnswer = useCallback(
    async (s: number, qid: string, blob: Blob): Promise<KioskAnswerResponse | null> => {
      const form = new FormData();
      const wav = await asWav(blob);
      form.append("file", wav, wav.type.includes("wav") ? "answer.wav" : "answer.webm");
      form.append("question_id", qid);
      form.append("consent", "true");
      if (!alive(s)) return null;
      setVoice("thinking");
      try {
        const r = await api<KioskAnswerResponse>("/api/kiosk/answer", { method: "POST", form, timeout: 30000 });
        if (!alive(s)) return null;
        setVoice("idle");
        if (r.transcript) setHeard(r.transcript);
        return r;
      } catch (e) {
        if (alive(s)) {
          setVoice("idle");
          toast(errText(e), "bad");
        }
        return null;
      }
    },
    [toast]
  );

  // forward declarations (the steps call each other)
  const runDemographicsRef = useRef<(s: number, listenNow?: boolean) => Promise<void>>(async () => {});
  const runQuestionRef = useRef<
    (s: number, queue: ScriptQuestion[], i: number, listenNow?: boolean, preface?: string) => Promise<void>
  >(
    async () => {}
  );

  const applyAnswer = useCallback(
    async (s: number, q: ScriptQuestion, code: string) => {
      const d = draftRef.current;
      let answers = { ...d.answers, [q.id]: code };
      let queue = d.queue;
      if (q.id === "category") {
        // a new category replaces the department follow-ups that are still to come
        answers = Object.fromEntries(Object.entries(answers).filter(([k]) => !k.includes("_")));
        const sc = scriptRef.current;
        const head = queue.slice(0, d.qi + 1).filter((x) => !x.id.includes("_"));
        const rest = queue.slice(d.qi + 1).filter((x) => !x.id.includes("_"));
        const opd = d.understanding?.opd_code || CATEGORY_TO_OPD[code];
        queue = [...head, ...rest, ...(opd ? (sc?.followups || {})[opd] || [] : [])];
      }
      setDraft({ answers, queue });
      setHint(null);
      if (SAFETY_IDS.has(q.id) && code === "yes") {
        await submitIntake(s, { answers });
        return;
      }
      await runQuestionRef.current(s, queue, queue.indexOf(q) + 1);
    },
    [setDraft, submitIntake]
  );

  const runQuestion = useCallback(
    async (s: number, queue: ScriptQuestion[], i: number, listenNow = false, preface = "") => {
      if (!alive(s)) return;
      if (i >= queue.length) {
        await runDemographicsRef.current(s);
        return;
      }
      const q = queue[i];
      setDraft({ queue, qi: i });
      setHeard("");
      setHint(null);
      goStep("question"); // the screen changes at once; speech follows (never wait for audio to show it)
      if (preface && !(await say(s, preface))) return;
      if (!listenNow && !(await say(s, q.text_hi))) return;
      if (!answersByVoiceRef.current) return; // tap-only / demo: wait for a button
      for (let attempt = 0; attempt < 2; attempt++) {
        const blob = await hear(s, { waitMs: 6000, maxMs: 9000 });
        if (!alive(s)) return;
        if (blob) {
          const r = await askAnswer(s, q.id, blob);
          if (!alive(s) || !r) return;
          if (r.red_flag) {
            await submitIntake(s, { transcript: `${draftRef.current.complaint} ${r.transcript}`.trim() });
            return;
          }
          if (r.code) {
            await applyAnswer(s, q, r.code);
            return;
          }
          if (attempt === 0 && !(await say(s, `${P.notUnderstood} ${q.text_hi}`))) return;
        } else if (attempt === 0 && !(await say(s, P.answerHint))) {
          return;
        }
      }
      setHint({ hi: "कृपया नीचे दिए बटन में से चुनें, या माइक दबाकर बोलें।", en: "Tap an answer below, or press the mic and speak." });
    },
    [applyAnswer, askAnswer, goStep, hear, say, setDraft, submitIntake]
  );
  runQuestionRef.current = runQuestion;

  // ------------------------------------------------------------------------------------------ read-back

  const readbackSpeech = useCallback(() => {
    const d = draftRef.current;
    const sc = scriptRef.current;
    const cat = sc?.questions.find((q) => q.id === "category")?.options.find((o) => o.code === d.answers.category);
    const dur = sc?.questions.find((q) => q.id === "duration")?.options.find((o) => o.code === d.answers.duration);
    const bits: string[] = [];
    if (d.name.trim()) bits.push(`नाम ${d.name.trim()}।`);
    if (d.complaint.trim()) bits.push(`तकलीफ: ${d.complaint.trim().slice(0, 120)}।`);
    else if (cat) bits.push(`तकलीफ: ${cat.label_hi}।`);
    if (dur) bits.push(`${dur.label_hi}।`);
    if (d.age.trim()) bits.push(`उम्र ${d.age.trim()} साल।`);
    return `${bits.join(" ") || "आपकी जानकारी मिल गई है।"} ${P.isCorrect}`;
  }, []);

  const runComplaintRef = useRef<(s: number, opts?: { prompt?: string; attempt?: number }) => Promise<void>>(
    async () => {}
  );

  const runReadback = useCallback(
    async (s: number, listenNow = false) => {
      if (!alive(s)) return;
      setHeard("");
      setHint(null);
      goStep("readback");
      if (!listenNow && !(await say(s, readbackSpeech()))) return;
      if (!answersByVoiceRef.current) return;
      for (let attempt = 0; attempt < 2; attempt++) {
        const blob = await hear(s, { waitMs: 6000, maxMs: 6000 });
        if (!alive(s)) return;
        const r = blob ? await askAnswer(s, "confirm", blob) : null;
        if (!alive(s)) return;
        if (r?.code === "yes") {
          await submitIntake(s);
          return;
        }
        if (r?.code === "no") {
          setDraft({ complaint: "", audioRef: null, understanding: null, answers: {}, queue: [], qi: 0 });
          goStep("speak");
          await runComplaintRef.current(s, { prompt: P.restart });
          return;
        }
        if (attempt === 0 && !(await say(s, P.isCorrect))) return;
      }
      setHint({ hi: "“सही है” या “सुधारें” दबाएँ।", en: "Tap “Correct” or “Edit”." });
    },
    [askAnswer, goStep, hear, readbackSpeech, say, setDraft, submitIntake]
  );

  // ------------------------------------------------------------------------------------------ name / age

  const runDemographics = useCallback(
    async (s: number, listenNow = false) => {
      if (!alive(s)) return;
      setHeard("");
      setHint(null);
      setFormError(null);
      goStep("demographics");
      const d0 = draftRef.current;
      if (!listenNow && d0.name.trim() && d0.age.trim()) {
        await runReadback(s);
        return;
      }
      if (!listenNow && !(await say(s, P.askNameAge))) return;
      if (!answersByVoiceRef.current) return;
      for (let attempt = 0; attempt < 3; attempt++) {
        const needAgeOnly = Boolean(draftRef.current.name.trim()) && !draftRef.current.age.trim();
        const blob = await hear(s, { waitMs: 7000, maxMs: 10000 });
        if (!alive(s)) return;
        const r = blob ? await askAnswer(s, "demographics", blob) : null;
        if (!alive(s)) return;
        if (r) {
          const patch: Partial<Draft> = {};
          if (r.name && !needAgeOnly) patch.name = r.name;
          if (r.age !== null && r.age !== undefined) patch.age = String(r.age);
          setDraft(patch);
        }
        const d = draftRef.current;
        if (d.age.trim() && (d.name.trim() || attempt >= 1)) {
          await runReadback(s);
          return;
        }
        if (attempt < 2 && !(await say(s, d.name.trim() ? P.askAge : P.askNameAge))) return;
      }
      setHint({ hi: "कृपया नाम और उम्र लिखें — या काउंटर पर बताएं।", en: "Please type the name and age, or tell the counter." });
    },
    [askAnswer, goStep, hear, runReadback, say, setDraft]
  );
  runDemographicsRef.current = runDemographics;

  // ------------------------------------------------------------------------------------------ complaint

  /** Complaint known (spoken or typed): pre-fill what the words already answer, then ask only the rest. */
  const afterComplaint = useCallback(
    async (s: number, text: string, u: KioskUnderstanding | null) => {
      if (!alive(s)) return;
      const answers = { ...draftRef.current.answers };
      if (u?.category && !answers.category) answers.category = u.category;
      if (u?.duration && !answers.duration) answers.duration = u.duration;
      const queue = buildQueue(answers, u);
      setDraft({ complaint: text, understanding: u, answers, queue, qi: 0 });
      const preface = u?.opd && u.confident ? `आपकी बात के हिसाब से यह ${u.opd.opd_name_hi} का मामला लगता है।` : "";
      await runQuestion(s, queue, 0, false, preface);
    },
    [buildQueue, runQuestion, say, setDraft]
  );

  const processComplaintAudio = useCallback(
    async (s: number, blob: Blob): Promise<"ok" | "empty" | "stop"> => {
      const form = new FormData();
      const wav = await asWav(blob);
      form.append("file", wav, wav.type.includes("wav") ? "audio.wav" : "audio.webm");
      form.append("consent", "true");
      if (!alive(s)) return "stop";
      setVoice("thinking");
      try {
        const r = await api<KioskTranscribeResponse>("/api/kiosk/transcribe", { method: "POST", form, timeout: 30000 });
        if (!alive(s)) return "stop";
        setVoice("idle");
        setDraft({ audioRef: r.audio_ref, complaint: r.transcript || "" });
        setHeard(r.transcript || "");
        setSttBadge({
          tone: r.stt_ok ? (r.low_confidence ? "warn" : "ok") : "warn",
          text: r.stt_ok
            ? `Transcribed in ${(r.latency_ms / 1000).toFixed(1)}s · ${r.engine || ""}`
            : "आवाज़ साफ़ नहीं — काउंटर स्टाफ़ सुनेंगे · Audio unclear",
        });
        if (r.red_flag_preview) {
          await submitIntake(s, { transcript: r.transcript || "" });
          return "stop";
        }
        if (!r.transcript) return "empty";
        await afterComplaint(s, r.transcript, r.understanding || null);
        return "ok";
      } catch (e) {
        if (alive(s)) {
          setVoice("idle");
          toast(errText(e), "bad");
        }
        return "stop";
      }
    },
    [afterComplaint, setDraft, submitIntake, toast]
  );

  const runComplaint = useCallback(
    async (s: number, opts: { prompt?: string; attempt?: number } = {}) => {
      if (!alive(s)) return;
      const attempt = opts.attempt ?? 0;
      setHint(null);
      if (opts.prompt && !(await say(s, opts.prompt))) return;
      if (!voiceOnRef.current) return;
      const blob = micSupported() ? await hear(s) : demoWav();
      if (!alive(s)) return;
      const res = blob ? await processComplaintAudio(s, blob) : "empty";
      if (res !== "empty" || !alive(s)) return;
      if (attempt < 1) {
        await runComplaintRef.current(s, { prompt: P.notHeard, attempt: attempt + 1 });
        return;
      }
      setHint({ hi: "माइक दबाकर फिर से बोलें, या नीचे लिखें।", en: "Press the mic and speak again, or type below." });
    },
    [hear, processComplaintAudio, say]
  );
  runComplaintRef.current = runComplaint;

  // ------------------------------------------------------------------------------------------ taps & typing

  const startVoice = () => {
    unlockAudio(); // inside the tap: allows audio playback later (iOS/Safari)
    resetAll();
    const s = sessionRef.current;
    setDraft({ consent: true });
    goStep("speak");
    if (micSupported()) {
      ensureMic().catch(() => {
        setMicDenied(true);
        setHint({ hi: "माइक की अनुमति नहीं मिली — कृपया लिखें।", en: "Microphone not allowed — please type." });
      });
    }
    void runComplaint(s, { prompt: `${P.consent} ${P.askComplaint}` });
  };

  const micAgain = () => {
    const s = interrupt();
    if (micDenied) setMicDenied(false);
    const d = draftRef.current;
    // the mic means "I want to speak now": listen straight away (no prompt repeat)
    if (step === "speak") void runComplaint(s);
    else if (step === "question") void runQuestion(s, d.queue, d.qi, true);
    else if (step === "demographics") void runDemographics(s, true);
    else if (step === "readback") void runReadback(s, true);
  };

  const repeatPrompt = () => {
    const s = interrupt();
    const d = draftRef.current;
    if (step === "question") void runQuestion(s, d.queue, d.qi);
    else if (step === "readback") void runReadback(s);
    else if (step === "demographics") void runDemographics(s);
    else void runComplaint(s, { prompt: P.askComplaint });
  };

  const typedComplaintNext = async () => {
    const s = interrupt();
    const text = draftRef.current.complaint.trim();
    if (!text && !draftRef.current.audioRef) {
      if (!draftRef.current.consent) {
        await afterComplaint(s, "", null); // tap-only: go straight to the buttons
        return;
      }
      setFormError({ hi: "कृपया बोलकर या लिखकर अपनी तकलीफ़ बताएं।", en: "Please speak or type your problem first." });
      return;
    }
    setFormError(null);
    let u: KioskUnderstanding | null = null;
    try {
      u = await api<KioskUnderstanding>("/api/kiosk/understand", { method: "POST", json: { text } });
    } catch {
      u = null;
    }
    if (!alive(s)) return;
    if (u?.red_flag) {
      await submitIntake(s, { transcript: text });
      return;
    }
    await afterComplaint(s, text, u);
  };

  const tapAnswer = (q: ScriptQuestion, code: string) => {
    const s = interrupt();
    void applyAnswer(s, q, code);
  };

  const questionBack = () => {
    const s = interrupt();
    const d = draftRef.current;
    if (d.qi > 0) void runQuestion(s, d.queue, d.qi - 1);
    else goStep("speak");
  };

  const demographicsNext = () => {
    const s = interrupt();
    const d = draftRef.current;
    const age = parseInt(d.age.trim(), 10);
    if (!d.age.trim() || !Number.isFinite(age) || age < 0 || age > 120) {
      setFormError({ hi: "कृपया मरीज़ की सही उम्र (0 से 120 साल) लिखें।", en: "Please enter a valid age (0–120 years)." });
      return;
    }
    if (d.phone.trim() && d.phone.replace(/\D/g, "").length !== 10) {
      setFormError({ hi: "10 अंकों का मोबाइल नंबर लिखें (या खाली छोड़ दें)।", en: "Enter a 10-digit mobile (or leave blank)." });
      return;
    }
    setFormError(null);
    void runReadback(s);
  };

  // ------------------------------------------------------------------------------------------ render

  const meta = STEP_META[step];
  const progressPct = step === "done" ? 100 : Math.round((meta.index / meta.total) * 100);
  const currentQuestion = draft.queue[draft.qi];
  const ageNum = parseInt(draft.age, 10);
  const optCount = currentQuestion?.options.length || 0;
  const optionGridCls =
    optCount <= 2
      ? "mx-auto grid max-w-[500px] grid-cols-2 gap-4"
      : optCount <= 3
        ? "mx-auto grid max-w-[680px] grid-cols-1 gap-3.5 sm:grid-cols-3"
        : optCount === 4
          ? "mx-auto grid max-w-[640px] grid-cols-2 gap-3.5"
          : "grid grid-cols-2 gap-3 sm:grid-cols-4";

  const catOpt = script?.questions.find((q) => q.id === "category")?.options.find((o) => o.code === draft.answers.category);
  const durOpt = script?.questions.find((q) => q.id === "duration")?.options.find((o) => o.code === draft.answers.duration);
  const opdGuess = draft.understanding?.confident ? draft.understanding.opd : null;
  const readbackRows: Array<{ label: string; primary: string; secondary?: string }> = [];
  if (draft.name.trim()) readbackRows.push({ label: "नाम · Name", primary: draft.name.trim() });
  if (draft.complaint.trim())
    readbackRows.push({ label: "आपके शब्द · You said", primary: `“${draft.complaint.trim().slice(0, 160)}”` });
  if (opdGuess)
    readbackRows.push({ label: "विभाग · Department", primary: opdGuess.opd_name_hi, secondary: `${opdGuess.opd_name_en} · Room ${opdGuess.room_number}` });
  if (catOpt) readbackRows.push({ label: "तकलीफ़ · Problem", primary: catOpt.label_hi, secondary: catOpt.label_en });
  if (durOpt) readbackRows.push({ label: "अवधि · Duration", primary: durOpt.label_hi, secondary: durOpt.label_en });
  if (draft.age.trim())
    readbackRows.push({ label: "उम्र · Age", primary: `उम्र ${draft.age.trim()} साल`, secondary: `Age ${draft.age.trim()} years` });

  const voicePanel = (compact = false) =>
    draft.consent ? (
      <VoicePanel
        state={voice}
        level={level}
        heard={heard}
        compact={compact}
        disabled={!micSupported()}
        onMic={micAgain}
        onStop={() => interrupt()}
      />
    ) : null;

  const hintBox = hint && (
    <div
      role="status"
      data-testid="kiosk-hint"
      className="flex flex-col gap-1 rounded-lg border border-[#4ca3a8]/30 bg-[#4ca3a8]/10 px-4 py-3 text-[#9ad5d8]"
    >
      <span className="text-[15px] font-medium leading-[1.6]">{hint.hi}</span>
      <span className="text-[13px] opacity-85">{hint.en}</span>
    </div>
  );
  const errorBox = formError && (
    <div
      role="alert"
      data-testid="kiosk-form-error"
      className="flex flex-col gap-1.5 rounded-lg border border-[#d8a648]/35 bg-[#d8a648]/10 px-4 py-3 text-[#f0ca78]"
    >
      <span className="text-[14.5px] font-medium leading-[1.6]">{formError.hi}</span>
      <span className="text-[13px] opacity-85">{formError.en}</span>
    </div>
  );

  return (
    <PageShell title="Kiosk · सहायता डेस्क">
      <div className="mx-auto flex min-h-[calc(100vh-48px)] max-w-[880px] flex-col px-4 py-6 sm:px-6 sm:py-8">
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
                onClick={newPatient}
                className="cursor-pointer border-0 bg-transparent px-1 py-0.5 text-[13px] font-medium text-[#8b949e] transition hover:text-[#e6edf3]"
              >
                ↺ नया मरीज़
              </button>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div className="h-full rounded-full bg-[#4ca3a8] transition-all duration-300" style={{ width: `${progressPct}%` }} />
            </div>
          </div>
        )}

        <main className="flex flex-1 flex-col justify-center">
          {/* 0. WELCOME — one tap starts the voice conversation */}
          {step === "consent" && (
            <section data-testid="step-consent" className="grid grid-cols-1 items-center gap-8 md:grid-cols-[1.15fr_1fr] md:gap-10">
              <div className="flex flex-col gap-5">
                <div className="inline-flex items-center gap-2 text-[13px] font-medium text-[#5bb3b8]">
                  <SvgIcon name="shield" size={16} />
                  <span>SRN Aspatal · OPD सहायता डेस्क</span>
                </div>
                <h1 className="text-[clamp(1.75rem,3.6vw,2.35rem)] font-semibold leading-[1.3] tracking-[-0.02em] text-[#e6edf3]">
                  नमस्ते,
                  <br />
                  बोलकर पंजीकरण करें
                </h1>
                <div className="flex flex-col gap-4 pt-1">
                  <p className="text-[16.5px] leading-[1.7] text-[#c9d1d9]">
                    एक बार बटन दबाइए — फिर सब कुछ बोलकर। मशीन आपसे सवाल पूछेगी और आपकी बात सुनेगी।
                  </p>
                  <p className="text-[14px] leading-relaxed text-[#8b949e]">
                    Tap once, then just talk — the kiosk asks and listens. {script?.consent_en ||
                      "Your voice is kept only for your treatment and deleted after 30 days."}
                  </p>
                </div>
              </div>
              <div className="space-y-3.5">
                <button
                  type="button"
                  data-testid="btn-consent"
                  onClick={startVoice}
                  className="group flex w-full cursor-pointer items-center gap-4 rounded-2xl border border-[#4ca3a8] bg-[#4ca3a8] p-5 text-left text-[#081315] transition hover:bg-[#5bb3b8] active:translate-y-[1px]"
                >
                  <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[#081315]/12">
                    <SvgIcon name="mic" size={28} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[19px] font-bold leading-snug">हाँ, शुरू करें — बोलिए</span>
                    <span className="mt-1.5 block text-[13px] font-medium opacity-80">Yes, start · Voice check-in</span>
                  </span>
                  <span className="text-[20px] font-semibold transition group-hover:translate-x-0.5">→</span>
                </button>
                <button
                  type="button"
                  data-testid="btn-noconsent"
                  onClick={() => {
                    unlockAudio();
                    resetAll();
                    setDraft({ consent: false });
                    goStep("noconsent");
                    void say(sessionRef.current, P.noConsent);
                  }}
                  className="group flex w-full cursor-pointer items-center gap-4 rounded-2xl border border-white/[0.1] bg-[#161b22] p-5 text-left text-[#e6edf3] transition hover:border-white/[0.2] hover:bg-[#1b222c] active:translate-y-[1px]"
                >
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] text-[#8b949e]">
                    <SvgIcon name="clipboard" size={22} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[16px] font-semibold leading-snug">बिना रिकॉर्डिंग काउंटर जाएं</span>
                    <span className="mt-1.5 block text-[13px] text-[#8b949e]">Go directly to Counter 1 — care is never refused</span>
                  </span>
                </button>
              </div>
            </section>
          )}

          {step === "noconsent" && (
            <section data-testid="step-noconsent" className="mx-auto w-full max-w-[520px] space-y-6 rounded-2xl border border-white/[0.08] bg-[#161b22] p-7 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#4ca3a8]/12 text-[#5bb3b8]">
                <SvgIcon name="clipboard" size={24} />
              </div>
              <div className="flex flex-col gap-3.5">
                <h1 className="text-[24px] font-semibold leading-snug text-[#e6edf3]">कृपया सीधे काउंटर 1 पर जाएं</h1>
                <p className="text-[16px] leading-[1.7] text-[#c9d1d9]">रिकॉर्डिंग के बिना भी आपका पूरा इलाज होगा।</p>
                <p className="text-[14px] leading-relaxed text-[#8b949e]">
                  Please go directly to Counter 1. You will receive full medical care even without voice recording.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <Button size="big" data-testid="btn-tap-only" onClick={() => goStep("speak")}>
                  सिर्फ बटन से भरें · Tap-only
                </Button>
                <Button variant="primary" size="big" onClick={newPatient}>
                  नया मरीज़ / New patient
                </Button>
              </div>
            </section>
          )}

          {/* 1. COMPLAINT — voice first; typing is optional */}
          {step === "speak" && (
            <section data-testid="step-speak" className="w-full">
              <div className={draft.consent ? "grid grid-cols-1 items-stretch gap-6 md:grid-cols-[300px_1fr]" : "mx-auto max-w-[540px]"}>
                {voicePanel()}
                <div className="flex flex-col justify-between gap-5 rounded-2xl border border-white/[0.08] bg-[#161b22] p-6">
                  <div className="space-y-4">
                    <div className="flex flex-col gap-2">
                      <h1 className="text-[24px] font-semibold text-[#e6edf3]">अपनी तकलीफ बताइए</h1>
                      <p className="text-[14px] leading-relaxed text-[#8b949e]">
                        {draft.consent
                          ? "बस बोलिए — जैसे “मेरे कान में दो दिन से दर्द है”। लिखना ज़रूरी नहीं · Just speak; typing is optional"
                          : "तकलीफ लिखें या सीधे अगले सवालों पर जाएं · Type the complaint or continue to the buttons"}
                      </p>
                    </div>
                    <div>
                      <label htmlFor="complaint" className="sr-only">Complaint (Hindi or English)</label>
                      <textarea
                        id="complaint"
                        data-testid="kiosk-complaint"
                        value={draft.complaint}
                        onFocus={() => {
                          if (voice === "listening" || voice === "speaking") interrupt();
                        }}
                        onChange={(e) => {
                          setDraft({ complaint: e.target.value, understanding: null });
                          if (formError) setFormError(null);
                        }}
                        placeholder="जैसे: घुटने में तीन दिन से दर्द है · e.g. Ear pain for 2 days"
                        className="vaani-input min-h-[110px] resize-y text-[16px] leading-relaxed"
                      />
                    </div>
                    {sttBadge && (
                      <Badge tone={sttBadge.tone} data-testid="stt-badge" className="max-w-full whitespace-normal text-center">
                        {sttBadge.text}
                      </Badge>
                    )}
                    {hintBox}
                    {errorBox}
                  </div>
                  <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
                    <span className="text-[12.5px] text-[#656d76]">हिंदी या English दोनों समझेगा</span>
                    <Button variant="primary" size="big" data-testid="btn-speak-next" onClick={() => void typedComplaintNext()} className="min-w-[160px]">
                      आगे बढ़ें / Next →
                    </Button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 2. QUESTIONS — asked aloud, answered by voice; buttons are the fallback */}
          {step === "question" && currentQuestion && (
            <section data-testid="step-question" className="w-full space-y-6">
              <div className="flex items-center justify-between gap-3">
                <Button variant="ghost" size="small" onClick={questionBack}>← पिछला / Back</Button>
                <span className="font-mono text-[13px] text-[#8b949e] tabular-nums">
                  प्रश्न {draft.qi + 1} / {draft.queue.length}
                </span>
                <Button variant="ghost" size="small" data-testid="btn-repeat" onClick={repeatPrompt}>
                  <SvgIcon name="volume" size={15} /> दोबारा सुनें
                </Button>
              </div>
              {opdGuess && draft.qi === 0 && (
                <div data-testid="opd-guess" className="mx-auto flex max-w-[560px] items-center justify-center gap-2 rounded-full border border-[#4ca3a8]/30 bg-[#4ca3a8]/10 px-4 py-2 text-[14px] text-[#9ad5d8]">
                  <SvgIcon name="check" size={15} />
                  <span>
                    आपकी बात से: <b>{opdGuess.opd_name_hi}</b> · {opdGuess.opd_name_en}
                  </span>
                </div>
              )}
              <div className="flex flex-col gap-3 text-center">
                <h1 className="text-[clamp(1.5rem,3.6vw,2.05rem)] font-semibold leading-snug text-[#e6edf3]">{currentQuestion.text_hi}</h1>
                {currentQuestion.text_en && <p className="text-[15px] leading-relaxed text-[#8b949e]">{currentQuestion.text_en}</p>}
              </div>
              {voicePanel(true)}
              {hintBox}
              <div className={optionGridCls}>
                {currentQuestion.options.map((o) => {
                  const isSelected = draft.answers[currentQuestion.id] === o.code;
                  return (
                    <button
                      key={o.code}
                      type="button"
                      aria-pressed={isSelected}
                      data-testid={`opt-${currentQuestion.id}-${o.code}`}
                      onClick={() => tapAnswer(currentQuestion, o.code)}
                      className={`relative flex min-h-[104px] cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border px-4 py-4 text-center transition active:scale-[0.98] ${
                        isSelected
                          ? "border-[#4ca3a8] bg-[#4ca3a8]/15 text-[#e6edf3] ring-1 ring-[#4ca3a8]/40"
                          : "border-white/[0.09] bg-[#161b22] text-[#e6edf3] hover:border-[#4ca3a8] hover:bg-[#1b252c]"
                      }`}
                    >
                      <span className="text-[#5bb3b8]" aria-hidden="true">
                        <SvgIcon name={o.icon || "other"} size={26} stroke={1.75} />
                      </span>
                      <span className="flex flex-col gap-1">
                        <span className="block text-[16px] font-semibold leading-snug">{o.label_hi}</span>
                        <span className="block text-[12.5px] text-[#8b949e]">{o.label_en}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* 3. NAME / AGE — spoken; the fields fill themselves and stay editable */}
          {step === "demographics" && (
            <section data-testid="step-demographics" className="mx-auto w-full max-w-[560px] space-y-5 rounded-2xl border border-white/[0.08] bg-[#161b22] p-6 sm:p-7">
              <div className="flex flex-col gap-2">
                <h1 className="text-[24px] font-semibold text-[#e6edf3]">मरीज़ का नाम और उम्र बताइए</h1>
                <p className="text-[14px] leading-relaxed text-[#8b949e]">
                  जैसे “मेरा नाम कमला देवी है, उम्र 62 साल” · Say the name and age — or type them
                </p>
              </div>
              {voicePanel(true)}
              {hintBox}
              <div className="space-y-4">
                <div>
                  <label htmlFor="p-name" className="mb-1.5 block text-[13.5px] font-medium text-[#c9d1d9]">नाम / Name</label>
                  <input
                    id="p-name"
                    type="text"
                    data-testid="kiosk-name"
                    autoComplete="off"
                    maxLength={80}
                    placeholder="e.g. Ramkali Devi"
                    value={draft.name}
                    onFocus={() => voice !== "idle" && interrupt()}
                    onChange={(e) => setDraft({ name: e.target.value })}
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
                      data-testid="kiosk-age"
                      min={0}
                      max={120}
                      inputMode="numeric"
                      placeholder="62"
                      value={draft.age}
                      onFocus={() => voice !== "idle" && interrupt()}
                      onChange={(e) => setDraft({ age: e.target.value })}
                      className="vaani-input h-11 text-[16px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="p-phone" className="mb-1.5 block text-[13.5px] font-medium text-[#c9d1d9]">फ़ोन (वैकल्पिक) / Phone</label>
                    <input
                      id="p-phone"
                      type="tel"
                      data-testid="kiosk-phone"
                      inputMode="tel"
                      maxLength={14}
                      placeholder="10-digit mobile"
                      value={draft.phone}
                      onFocus={() => voice !== "idle" && interrupt()}
                      onChange={(e) => setDraft({ phone: e.target.value })}
                      className="vaani-input h-11 text-[16px]"
                    />
                  </div>
                </div>
              </div>
              {errorBox}
              {Number.isFinite(ageNum) && ageNum >= 60 && (
                <div className="flex items-center gap-2 rounded-lg border border-[#4ca3a8]/25 bg-[#4ca3a8]/10 px-3.5 py-2.5 text-[13.5px] text-[#9ad5d8]">
                  <span>★</span>
                  <span>Senior citizen (60+) — Priority lane will be suggested at the counter.</span>
                </div>
              )}
              <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
                <Button
                  variant="ghost"
                  onClick={() => {
                    const s = interrupt();
                    const d = draftRef.current;
                    if (d.queue.length) void runQuestion(s, d.queue, d.queue.length - 1);
                    else goStep("speak");
                  }}
                >
                  ← पिछला
                </Button>
                <Button variant="primary" size="big" data-testid="btn-demo-next" onClick={demographicsNext} className="min-w-[160px]">
                  आगे बढ़ें / Review →
                </Button>
              </div>
            </section>
          )}

          {/* 4. READ-BACK — "सही है?" answered by voice (हाँ / नहीं) or by the two buttons */}
          {step === "readback" && (
            <section data-testid="step-readback" className="mx-auto w-full max-w-[580px] space-y-5 rounded-2xl border border-white/[0.08] bg-[#161b22] p-6 sm:p-7">
              <div className="flex flex-col gap-2">
                <h1 className="text-[24px] font-semibold text-[#e6edf3]">क्या यह जानकारी सही है?</h1>
                <p className="text-[14px] leading-relaxed text-[#8b949e]">Say “हाँ” to send it to Counter 1, or “नहीं” to start again.</p>
              </div>
              {voicePanel(true)}
              {hintBox}
              <div data-testid="readback-text" className="divide-y divide-white/[0.07] rounded-xl border border-white/[0.06] bg-[#12171e] px-4">
                {!readbackRows.length ? (
                  <div className="flex flex-col gap-2.5 py-4">
                    <p className="text-[16px] leading-[1.65] text-[#e6edf3]">आपकी जानकारी मिल गई है।</p>
                    <p className="text-[13.5px] text-[#8b949e]">Your details have been captured.</p>
                  </div>
                ) : (
                  readbackRows.map((row) => (
                    <div key={row.label} className="py-3.5">
                      <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#656d76]">{row.label}</div>
                      <div className="text-[16.5px] font-semibold leading-snug text-[#e6edf3]">{row.primary}</div>
                      {row.secondary && <div className="mt-1.5 text-[13px] text-[#8b949e]">{row.secondary}</div>}
                    </div>
                  ))
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <Button
                  variant="ghost"
                  size="big"
                  onClick={() => {
                    interrupt();
                    goStep("speak");
                  }}
                >
                  ↺ सुधारें / Edit
                </Button>
                <Button
                  variant="primary"
                  size="big"
                  data-testid="btn-submit"
                  onClick={() => void submitIntake(interrupt())}
                  className="min-w-[220px]"
                >
                  <SvgIcon name="check" size={18} />
                  सही है — काउंटर भेजें
                </Button>
              </div>
            </section>
          )}

          {/* 5. DONE — reference ticket + the department the patient's words point to */}
          {step === "done" && doneData && (
            <section data-testid="step-done" className="mx-auto w-full max-w-[480px] overflow-hidden rounded-2xl border border-white/[0.09] bg-[#161b22] text-center">
              <div className="h-1.5 w-full bg-[#4ca3a8]" />
              <div className="space-y-5 p-7">
                <div className="space-y-2">
                  <div className="text-[14px] font-medium text-[#5ac48d]">✓ काउंटर 1 पर जानकारी भेज दी गई है</div>
                  <div className="text-[13px] text-[#8b949e]">Your reference number · आपका रेफ़रेंस नंबर</div>
                </div>
                <div
                  data-testid="ref-number"
                  className="rounded-xl bg-[#12171e] py-5 text-[clamp(3.2rem,12vw,4.5rem)] font-bold leading-none tracking-tight text-[#5bb3b8] tabular-nums"
                >
                  {doneData.refCode}
                </div>
                {doneData.opd && (
                  <div data-testid="done-opd" className="space-y-1 rounded-xl border border-[#4ca3a8]/30 bg-[#4ca3a8]/10 px-4 py-3">
                    <div className="text-[12px] uppercase tracking-[0.06em] text-[#8b949e]">संभावित विभाग · Likely department</div>
                    <div className="text-[19px] font-semibold text-[#e6edf3]">
                      {doneData.opd.opd_name_hi} · {doneData.opd.opd_name_en}
                    </div>
                    <div className="text-[14px] text-[#9ad5d8]">कमरा / Room {doneData.opd.room_number}</div>
                    {doneData.opd.wayfinding_hi && <div className="text-[13px] text-[#8b949e]">{doneData.opd.wayfinding_hi}</div>}
                  </div>
                )}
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
                  <Button variant="primary" size="big" data-testid="btn-new" onClick={newPatient} className="min-w-[220px]">
                    नया मरीज़ / New patient
                  </Button>
                  <div className="mt-2 text-[12px] text-[#656d76]">Screen resets automatically for the next patient</div>
                </div>
              </div>
            </section>
          )}
        </main>

        <footer className="mt-6 flex flex-wrap items-center justify-center gap-2">
          <SimPill features={cfg?.features} featureKey="stt" what="Speech-to-text" />
          <SimPill features={cfg?.features} featureKey="tts" what="Voice" />
        </footer>
      </div>

      <EmergencyOverlay visible={step === "emergency"} testId="kiosk-emergency">
        <div className="animate-flash" aria-hidden="true">
          <SvgIcon name="alert" size={68} stroke={2} />
        </div>
        <h1 className="text-[clamp(1.85rem,5.5vw,2.8rem)] font-bold tracking-tight text-white">यह इमरजेंसी हो सकती है · Emergency Detected</h1>
        <div className="flex max-w-[680px] flex-col gap-4">
          <p className="text-[clamp(1.1rem,3vw,1.35rem)] leading-[1.7] text-[#fff2f2]">{emgData.textHi}</p>
          <p className="text-[clamp(0.98rem,2.5vw,1.2rem)] leading-relaxed text-[#fff2f2]/90">{emgData.textEn}</p>
        </div>
        <p className="text-[13.5px] opacity-85">Counter staff have received an immediate Casualty Alert. No OPD token was created.</p>
        <button
          type="button"
          onClick={newPatient}
          className="mt-2 inline-flex h-12 cursor-pointer items-center justify-center rounded-xl border-0 bg-white px-7 text-[15.5px] font-bold text-[#8c1616] shadow-[0_8px_24px_rgba(0,0,0,0.3)]"
        >
          नया मरीज़ / New patient
        </button>
      </EmergencyOverlay>
    </PageShell>
  );
}

/** Big voice status: speaking / listening (with level ring) / understanding; tap to speak again or to stop. */
function VoicePanel({
  state,
  level,
  heard,
  compact,
  disabled,
  onMic,
  onStop,
}: {
  state: VoiceState;
  level: number;
  heard: string;
  compact: boolean;
  disabled: boolean;
  onMic: () => void;
  onStop: () => void;
}) {
  const label = {
    speaking: { hi: "बोल रहा हूँ… (दबाकर बीच में बोलें)", en: "Speaking — tap to answer now" },
    listening: { hi: "सुन रहा हूँ — बोलिए", en: "Listening — please speak" },
    thinking: { hi: "समझ रहा हूँ…", en: "Understanding…" },
    idle: { hi: "माइक दबाकर बोलें", en: "Tap the mic to speak" },
  }[state];
  const size = compact ? 92 : 150;
  const ring = state === "listening" ? 6 + Math.round(level * 26) : 0;
  return (
    <div
      data-testid="voice-panel"
      data-state={state}
      className={`flex items-center gap-4 rounded-2xl border border-white/[0.08] bg-[#161b22] ${
        compact ? "mx-auto max-w-[560px] flex-row p-4 text-left" : "flex-col justify-center p-6 text-center"
      }`}
    >
      <button
        type="button"
        data-testid="btn-ptt"
        aria-label={label.en}
        disabled={disabled || state === "thinking"}
        onClick={state === "listening" ? onStop : onMic}
        style={{ width: size, height: size, boxShadow: ring ? `0 0 0 ${ring}px rgba(224,93,93,0.18)` : undefined }}
        className={`flex shrink-0 cursor-pointer select-none items-center justify-center rounded-full border-2 transition active:enabled:scale-[0.97] disabled:opacity-45 ${
          state === "listening"
            ? "border-[#e05d5d] bg-[#e05d5d]/15 text-[#e05d5d]"
            : state === "speaking"
              ? "animate-pulse border-[#4ca3a8] bg-[#4ca3a8]/12 text-[#5bb3b8]"
              : "border-[#4ca3a8] bg-[#1b222c] text-[#5bb3b8] hover:enabled:bg-[#222a36]"
        }`}
      >
        <SvgIcon name={state === "speaking" ? "volume" : "mic"} size={compact ? 30 : 44} stroke={1.75} />
      </button>
      <div className="min-w-0 space-y-1.5">
        <div className="text-[16px] font-semibold text-[#e6edf3]" data-testid="voice-label">{label.hi}</div>
        <div className="text-[12.5px] text-[#8b949e]">{label.en}</div>
        {heard && (
          <div data-testid="voice-heard" className="text-[13.5px] italic text-[#9ad5d8]">
            आपने कहा: “{heard.slice(0, 120)}”
          </div>
        )}
      </div>
    </div>
  );
}
