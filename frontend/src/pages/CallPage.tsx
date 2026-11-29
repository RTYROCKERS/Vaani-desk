import { useCallback, useEffect, useRef, useState } from "react";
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
  dtmfTone,
  micSupported,
  speak,
  startRecording,
  stopSpeaking,
  prefetchSpeech,
  toWav8k,
  unlockAudio,
  type RecorderHandle,
} from "../services/audio";
import type { CallAudioResponse, CallDtmfResponse, PublicConfig, SpeakBlock } from "../types/api";
import { errText } from "../utils/format";

const IVR_CHOICES: Array<{ digit: string; labelHi: string; labelEn: string }> = [
  { digit: "1", labelHi: "सही है, बुक करें", labelEn: "Confirm booking" },
  { digit: "2", labelHi: "दोबारा बोलें", labelEn: "Speak again" },
  { digit: "0", labelHi: "स्टाफ़ से बात करें", labelEn: "Request staff callback" },
];

const CONSENT_EN = "Your voice is kept only for treatment and deleted after 30 days.";
const ASK_EN = "After the beep, state your problem and age, then tap Mic again.";
const CONSENT_HI = "आपकी आवाज़ सिर्फ इलाज के लिए रखी जाएगी और 30 दिन में डिलीट हो जाएगी।";
const ASK_HI = "बीप के बाद अपनी तकलीफ़ और उम्र बताइए, फिर माइक बटन दोबारा दबाइए।";

interface ScreenMessage {
  id: number;
  kind: "ivr" | "me" | "sys";
  text: string;
  subText?: string;
  trackUrl?: string;
}

interface CallOutcome {
  kind: "PRE_BOOKED" | "ESCALATED";
  refCode: string;
  cutoff?: string;
  trackUrl?: string;
}

interface ActiveCallSession {
  intakeId: number | null;
  token: string | null;
  expect: string[];
  t0: number;
  rec: RecorderHandle | null;
  busy: boolean;
  intro: boolean;
  timer: number | null;
}

let msgId = 1;

export default function CallPage() {
  usePageMeta("OPD Phone IVR Simulator", "call-body", "hi");
  const toast = useToast();
  useWebSocket("call");

  const [cfg, setCfg] = useState<PublicConfig | null>(null);
  const [timerText, setTimerText] = useState("00:00");
  const [stateText, setStateText] = useState("Ready to call");
  const [messages, setMessages] = useState<ScreenMessage[]>([
    {
      id: msgId++,
      kind: "sys",
      text: "कॉल शुरू करने के लिए हरा बटन दबाएँ",
      subText: "Tap Call to connect to the hospital voice helpline.",
    },
  ]);

  const [caller, setCaller] = useState("98765 43210");
  const [age, setAge] = useState("");
  const [consent, setConsent] = useState(true);
  const [setupError, setSetupError] = useState<{ hi: string; en: string } | null>(null);

  const [inCall, setInCall] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [expectedKeys, setExpectedKeys] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [emgModal, setEmgModal] = useState<{ visible: boolean; hi: string; en: string }>({
    visible: false,
    hi: "यह इमरजेंसी हो सकती है। कृपया फ़ोन रखकर तुरंत 108 डायल करें या नज़दीकी इमरजेंसी जाएँ।",
    en: "This may be an emergency. Please hang up and dial 108 immediately or go to the nearest Emergency Ward.",
  });

  const callRef = useRef<ActiveCallSession | null>(null);
  const cfgRef = useRef<PublicConfig | null>(null);
  const callerRef = useRef(caller);
  const ageRef = useRef(age);
  const consentRef = useRef(consent);
  const screenRef = useRef<HTMLDivElement | null>(null);

  callerRef.current = caller;
  ageRef.current = age;
  consentRef.current = consent;
  cfgRef.current = cfg;

  useEffect(() => {
    loadConfig()
      .then((c) => {
        setCfg(c);
        prefetchSpeech([c.call_opening_hi]); // the greeting is ready before the caller presses Dial
      })
      .catch(() => setStateText("Server unreachable"));
    return () => {
      const c = callRef.current;
      if (c?.timer) window.clearInterval(c.timer);
      if (c?.rec) void c.rec.stop();
      callRef.current = null;
      stopSpeaking();
    };
  }, []);

  useEffect(() => {
    const el = screenRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const appendLog = useCallback(
    (kind: "ivr" | "me" | "sys", text: string, subText?: string, trackUrl?: string) => {
      setMessages((prev) => [...prev, { id: msgId++, kind, text, subText, trackUrl }]);
    },
    []
  );

  const ivr = useCallback(
    async (hiText: string, enText?: string) => {
      appendLog("ivr", `IVR: ${hiText}`, enText);
      await speak(hiText || enText);
    },
    [appendLog]
  );

  const sayOf = (sp: SpeakBlock): [string, string] => [sp.text_hi || sp.text_en || "", sp.text_en || ""];

  const hangup = useCallback((msg = "Call ended") => {
    const c = callRef.current;
    if (!c) return;
    if (c.timer !== null) window.clearInterval(c.timer);
    if (c.rec) void c.rec.stop();
    callRef.current = null;
    stopSpeaking();
    setExpectedKeys([]);
    setInCall(false);
    setMicEnabled(false);
    setIsRecording(false);
    setStateText(msg);
  }, []);

  const readyToRecord = useCallback(() => {
    if (!callRef.current) return;
    beep();
    setMicEnabled(true);
    setExpectedKeys([]);
    setStateText(micSupported() ? "Tap Mic to speak" : "No mic: tap Mic to send demo audio");
  }, []);

  const upload = useCallback(
    async (blob: Blob) => {
      const c = callRef.current;
      if (!c) return;
      c.busy = true;
      setMicEnabled(false);
      setStateText("Processing…");

      const f = new FormData();
      f.append("file", blob, "call.wav");
      f.append("consent", consentRef.current ? "true" : "false");
      if (callerRef.current.trim()) f.append("caller_number", callerRef.current.trim());
      if (ageRef.current.trim()) f.append("age", ageRef.current.trim());
      if (c.intakeId && c.token) {
        f.append("intake_id", String(c.intakeId));
        f.append("call_token", c.token);
      }

      try {
        const r = await api<CallAudioResponse>("/api/call/audio", {
          method: "POST",
          form: f,
          timeout: 30000,
        });
        c.intakeId = r.intake_id;
        c.token = r.call_token;

        if (r.emergency) {
          const hi =
            r.speak.text_hi || "यह इमरजेंसी हो सकती है। कृपया फ़ोन रखकर तुरंत 108 डायल करें।";
          const en =
            r.speak.text_en || "This may be an emergency. Please hang up and dial 108 immediately.";
          appendLog("ivr", `IVR: ${hi}`, en);
          setEmgModal({ visible: true, hi, en });
          setStateText("EMERGENCY — dial 108");
          c.busy = false;
          if ((await speak(hi)) !== "cancelled") await speak(hi); // repeat once unless the caller hung up
          hangup("Call ended — directed to 108 (no OPD slot booked)");
          return;
        }

        appendLog("me", `Heard: "${r.transcript || "…"}"${r.engine ? ` (${r.engine})` : ""}`);
        const expect = r.expect_dtmf || ["1", "2", "0"];
        c.expect = expect;
        setExpectedKeys(expect);
        setStateText("Press 1 / 2 / 0 (barge-in enabled)");
        c.busy = false;
        const [hi, en] = sayOf(r.speak);
        await ivr(hi, en);
      } catch (e: unknown) {
        const err = e as { code?: string; message?: string };
        if (err.code === "simulated_outage" || err.code === "network_error") {
          const msg =
            err.code === "simulated_outage"
              ? "Server offline (simulated outage)"
              : /in time/.test(err.message || "")
                ? "Server too slow (speech recognition timed out)"
                : "Server unreachable";
          await ivr(
            "माफ़ कीजिए, सिस्टम अभी बंद है। कृपया काउंटर पर आइए या 108 डायल कीजिए।",
            "Sorry, the system is currently offline. Please visit the counter or dial 108."
          );
          hangup(msg);
        } else {
          toast(errText(e), "bad");
          readyToRecord();
        }
      } finally {
        if (callRef.current) callRef.current.busy = false;
      }
    },
    [appendLog, hangup, ivr, readyToRecord, toast]
  );

  const handleDial = async () => {
    if (callRef.current) return;

    const trimmedAge = age.trim();
    if (trimmedAge) {
      const n = parseInt(trimmedAge, 10);
      if (!Number.isFinite(n) || n < 0 || n > 120) {
        setSetupError({
          hi: "कृपया सही उम्र (0 से 120 साल) लिखें।",
          en: "Please enter a valid age (0–120 years) or leave it blank.",
        });
        return;
      }
    }
    setSetupError(null);
    setOutcome(null);

    unlockAudio();
    const session: ActiveCallSession = {
      intakeId: null,
      token: null,
      expect: [],
      t0: Date.now(),
      rec: null,
      busy: false,
      intro: true,
      timer: null,
    };
    callRef.current = session;
    setMessages([]);
    setInCall(true);
    setMicEnabled(true);
    setTimerText("00:00");

    session.timer = window.setInterval(() => {
      const s = Math.floor((Date.now() - session.t0) / 1000);
      setTimerText(
        `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
      );
    }, 500);

    setStateText("Connected — tap Mic any time to speak");
    const c = cfgRef.current;
    const openingHi =
      c?.call_opening_hi ||
      "नमस्ते, ओ पी डी सेवा में स्वागत है। अगर यह इमरजेंसी है तो कृपया अभी 108 डायल करें।";
    const openingEn =
      c?.call_opening_en ||
      "Welcome to OPD service. If this is an emergency, please dial 108 immediately.";

    await ivr(openingHi, openingEn);
    if (callRef.current !== session || !session.intro) return;
    await ivr(`${CONSENT_HI} ${ASK_HI}`, `${CONSENT_EN} ${ASK_EN}`);
    if (callRef.current !== session || !session.intro) return;
    session.intro = false;
    readyToRecord();
  };

  const handleMic = async () => {
    const c = callRef.current;
    if (!c || c.busy) return;
    c.intro = false;
    stopSpeaking();
    if (!micSupported()) {
      await upload(demoWav());
      return;
    }
    if (!c.rec) {
      try {
        c.rec = await startRecording();
        setIsRecording(true);
        setStateText("Recording… tap Mic to stop");
      } catch (e: unknown) {
        const why =
          (e as { name?: string })?.name === "NotAllowedError"
            ? "Microphone permission denied"
            : "No microphone available";
        toast(`${why} — sending demo audio instead`, "bad");
        await upload(demoWav());
      }
      return;
    }
    const rec = c.rec;
    c.rec = null;
    setIsRecording(false);
    const blob = await rec.stop();
    let wav: Blob;
    try {
      wav = await toWav8k(blob);
      appendLog("sys", `Downsampled to 8 kHz WAV (${Math.round(wav.size / 1024)} KB)`);
    } catch {
      wav = blob;
      appendLog("sys", "Could not decode locally — sending original recording");
    }
    await upload(wav);
  };

  const handlePress = useCallback(
    async (k: string) => {
      dtmfTone(k);
      const c = callRef.current;
      if (!c) return;
      appendLog("me", `[${k}]`);
      if (c.busy) {
        appendLog("sys", "(processing — please wait)");
        return;
      }
      if (!c.expect.length) {
        appendLog("sys", c.rec ? "(recording — tap Mic to stop first)" : "(speak first: tap Mic)");
        return;
      }
      stopSpeaking();
      if (!c.expect.includes(k)) {
        await ivr("कृपया 1, 2 या 0 दबाइए।", "Please press 1, 2, or 0.");
        return;
      }
      c.busy = true;
      c.expect = [];
      setExpectedKeys([]);
      try {
        const r = await api<CallDtmfResponse>("/api/call/dtmf", {
          method: "POST",
          json: { intake_id: c.intakeId, call_token: c.token, digit: k },
        });
        if (r.status === "PRE_BOOKED" && r.ref_code) {
          const cutoff = r.checkin_cutoff_at ? String(r.checkin_cutoff_at).slice(11, 16) : undefined;
          appendLog(
            "sys",
            `Booked ${r.ref_code} — check in at the counter before ${cutoff || "cutoff"}`
          );
          if (r.track_url) {
            appendLog("sys", "Tracker: ", undefined, r.track_url);
          }
          setOutcome({
            kind: "PRE_BOOKED",
            refCode: r.ref_code,
            cutoff,
            trackUrl: r.track_url,
          });
          setStateText(`Booked ${r.ref_code}`);
        } else if (r.status === "ESCALATED" && r.ref_code) {
          setOutcome({ kind: "ESCALATED", refCode: r.ref_code });
          setStateText(`Escalated ${r.ref_code} — staff callback`);
        }
        c.busy = false;
        if (r.record_again) setMicEnabled(true);
        const [hi, en] = sayOf(r.speak);
        await ivr(hi, en);
        if (r.hangup) {
          hangup("Call ended");
          return;
        }
        if (r.record_again && callRef.current === c && !c.rec && !c.busy) {
          readyToRecord();
        }
      } catch (e) {
        toast(errText(e), "bad");
        c.expect = ["1", "2", "0"];
        setExpectedKeys(["1", "2", "0"]);
      } finally {
        if (callRef.current) callRef.current.busy = false;
      }
    },
    [appendLog, hangup, ivr, readyToRecord, toast]
  );

  // Keyboard 1 / 2 / 0 support during IVR confirmation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (["1", "2", "0"].includes(e.key) && (e.target as HTMLElement)?.tagName !== "INPUT") {
        void handlePress(e.key);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [handlePress]);

  const phaseIndex = outcome ? 3 : expectedKeys.length > 0 ? 2 : inCall ? 1 : 0;
  const awaitingDtmf = expectedKeys.length > 0;

  return (
    <PageShell title="Phone IVR simulator">
      <div className="mx-auto flex min-h-[calc(100vh-48px)] max-w-[960px] flex-col justify-center px-4 py-6 sm:px-6 sm:py-8">
        <div className="grid grid-cols-1 items-stretch gap-6 md:grid-cols-[340px_1fr]">
          {/* LEFT: Purposeful Call Controller (ZERO dead buttons — only Call/Mic/End + real 1/2/0 IVR actions) */}
          <aside
            data-testid="phone"
            className="flex flex-col justify-between gap-6 rounded-2xl border border-white/[0.1] bg-[#161b22] p-6"
          >
            {/* Helpline Header + Timer */}
            <div className="flex flex-col items-center gap-1.5 text-center">
              <div className="text-[16px] font-semibold tracking-tight text-[#e6edf3]">
                SRN Aspatal OPD
              </div>
              <div className="text-[12px] text-[#656d76]">Helpline IVR · 8 kHz narrowband</div>
              <div
                data-testid="call-timer"
                className="mt-2 font-mono text-[32px] font-semibold leading-none tracking-wider text-[#e6edf3] tabular-nums"
              >
                {timerText}
              </div>
              <div className="mt-2 inline-flex items-center gap-2 text-[12.5px] font-medium">
                <span
                  className={`h-2 w-2 rounded-full ${
                    isRecording
                      ? "animate-flash bg-[#e05d5d]"
                      : inCall
                        ? "bg-[#46b980]"
                        : "bg-white/20"
                  }`}
                />
                <span data-testid="call-state" className={inCall ? "text-[#5bb3b8]" : "text-[#8b949e]"}>
                  {stateText}
                </span>
              </div>
            </div>

            {/* Primary Call Dock */}
            <div className="flex items-start justify-around border-y border-white/[0.07] py-5">
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  disabled={!micEnabled}
                  data-testid="btn-mic"
                  aria-label="Record"
                  onClick={() => void handleMic()}
                  className={`inline-flex h-14 w-14 cursor-pointer items-center justify-center rounded-full border-0 transition hover:enabled:brightness-110 active:enabled:scale-95 disabled:cursor-not-allowed disabled:opacity-30 ${
                    isRecording
                      ? "rec animate-flash bg-[#a62020] text-white shadow-[0_0_0_8px_rgba(224,93,93,0.25)]"
                      : "bg-[#4ca3a8] text-[#081315]"
                  }`}
                >
                  <SvgIcon name="mic" size={22} />
                </button>
                <span className="text-[12px] font-medium text-[#8b949e]">
                  {isRecording ? "Stop" : "Mic"}
                </span>
              </div>

              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  disabled={inCall}
                  data-testid="btn-dial"
                  aria-label="Call"
                  onClick={() => void handleDial()}
                  className="inline-flex h-14 w-14 cursor-pointer items-center justify-center rounded-full border-0 bg-[#2f8f5e] text-white transition hover:enabled:brightness-110 active:enabled:scale-95 disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <SvgIcon name="phone" size={22} />
                </button>
                <span className="text-[12px] font-medium text-[#8b949e]">Call</span>
              </div>

              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  disabled={!inCall}
                  data-testid="btn-hang"
                  aria-label="Hang up"
                  onClick={() => hangup()}
                  className="inline-flex h-14 w-14 cursor-pointer items-center justify-center rounded-full border-0 bg-[#a62020] text-white transition hover:enabled:brightness-110 active:enabled:scale-95 disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <SvgIcon name="phone-off" size={22} />
                </button>
                <span className="text-[12px] font-medium text-[#8b949e]">End</span>
              </div>
            </div>

            {/* Real IVR DTMF Choices (ONLY 1 / 2 / 0 — every key does real work!) */}
            <div data-testid="keypad" onPointerDown={() => unlockAudio()} className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between text-[11.5px] font-semibold uppercase tracking-[0.07em] text-[#656d76]">
                <span>IVR Response Keys</span>
                <span className="font-mono font-normal lowercase text-[#656d76]">keys 1 · 2 · 0</span>
              </div>

              {IVR_CHOICES.map((ch) => {
                const active = expectedKeys.includes(ch.digit);
                return (
                  <button
                    key={ch.digit}
                    type="button"
                    disabled={!awaitingDtmf}
                    data-key={ch.digit}
                    data-testid={`key-${ch.digit}`}
                    onClick={() => void handlePress(ch.digit)}
                    className={`flex w-full cursor-pointer items-center gap-3.5 rounded-xl border px-3.5 py-3 text-left transition active:enabled:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40 ${
                      active
                        ? ch.digit === "1"
                          ? "border-[#4ca3a8] bg-[#4ca3a8]/15 text-[#e6edf3] hover:bg-[#4ca3a8]/22"
                          : "border-white/[0.14] bg-[#1c222b] text-[#e6edf3] hover:border-[#4ca3a8]"
                        : "border-white/[0.06] bg-[#12171e] text-[#8b949e]"
                    }`}
                  >
                    <kbd
                      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-[15px] font-bold ${
                        active && ch.digit === "1"
                          ? "bg-[#4ca3a8] text-[#081315]"
                          : active
                            ? "bg-white/[0.1] text-[#e6edf3]"
                            : "bg-white/[0.05] text-[#656d76]"
                      }`}
                    >
                      {ch.digit}
                    </kbd>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-[14.5px] font-semibold leading-snug">{ch.labelHi}</span>
                      <span className="text-[12px] text-[#8b949e]">{ch.labelEn}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* RIGHT: Caller Context + Spacious Bilingual Transcript + Booking Outcome */}
          <section className="flex flex-col gap-4">
            <div className="flex flex-col gap-4 rounded-2xl border border-white/[0.08] bg-[#161b22] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
                <div className="flex flex-col gap-1">
                  <h1 className="text-[17px] font-semibold text-[#e6edf3]">
                    फ़ोन IVR बुकिंग · Phone Helpline
                  </h1>
                  <p className="text-[12.5px] text-[#8b949e]">
                    Barge-in enabled — speak or press <span className="font-mono text-[#c9d1d9]">1 / 2 / 0</span> even while IVR is talking
                  </p>
                </div>

                {/* Quiet 3-stage call indicator */}
                <div className="flex items-center gap-2 text-[12px]">
                  {[
                    [1, "Speak"],
                    [2, "Confirm"],
                    [3, "Booked"],
                  ].map(([n, lbl]) => {
                    const num = Number(n);
                    const done = phaseIndex > num || (phaseIndex === 3 && num === 3);
                    const active = phaseIndex === num && phaseIndex < 3;
                    return (
                      <span
                        key={lbl}
                        className={`inline-flex items-center gap-1.5 font-medium ${
                          done
                            ? "text-[#5ac48d]"
                            : active
                              ? "text-[#5bb3b8]"
                              : "text-[#656d76]"
                        }`}
                      >
                        <span
                          className={`inline-flex h-5 w-5 items-center justify-center rounded-full font-mono text-[11px] ${
                            done
                              ? "bg-[#46b980]/20 text-[#5ac48d]"
                              : active
                                ? "bg-[#4ca3a8] text-[#081315]"
                                : "bg-white/[0.06] text-[#656d76]"
                          }`}
                        >
                          {done ? "✓" : num}
                        </span>
                        <span>{lbl}</span>
                      </span>
                    );
                  })}
                </div>
              </div>

              {!inCall ? (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_110px]">
                    <div>
                      <label htmlFor="caller" className="mb-1 block text-[12.5px] font-medium text-[#8b949e]">
                        Caller number (demo)
                      </label>
                      <input
                        id="caller"
                        type="tel"
                        maxLength={14}
                        value={caller}
                        onChange={(e) => {
                          setCaller(e.target.value);
                          if (setupError) setSetupError(null);
                        }}
                        className="vaani-input h-9 text-[14px]"
                      />
                    </div>
                    <div>
                      <label htmlFor="age" className="mb-1 block text-[12.5px] font-medium text-[#8b949e]">
                        Age (opt.)
                      </label>
                      <input
                        id="age"
                        type="number"
                        min={0}
                        max={120}
                        placeholder="62"
                        value={age}
                        onChange={(e) => {
                          setAge(e.target.value);
                          if (setupError) setSetupError(null);
                        }}
                        className="vaani-input h-9 text-[14px]"
                      />
                    </div>
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-[#8b949e]">
                    <input
                      type="checkbox"
                      checked={consent}
                      onChange={(e) => setConsent(e.target.checked)}
                      className="h-4 w-4 cursor-pointer accent-[#4ca3a8]"
                    />
                    Allow voice recording (30-day auto-delete)
                  </label>

                  {setupError && (
                    <div
                      role="alert"
                      className="flex flex-col gap-1.5 rounded-lg border border-[#d8a648]/35 bg-[#d8a648]/10 px-3.5 py-2.5 text-[#f0ca78]"
                    >
                      <span className="text-[13.5px] font-medium leading-[1.6]">{setupError.hi}</span>
                      <span className="text-[12.5px] opacity-85">{setupError.en}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[#8b949e]">
                  <span>
                    Caller: <strong className="font-mono text-[#e6edf3]">{caller || "Anonymous"}</strong>
                  </span>
                  {age.trim() && (
                    <span>
                      Age: <strong className="text-[#e6edf3]">{age.trim()}</strong>
                    </span>
                  )}
                  <span>
                    Recording: <strong className="text-[#e6edf3]">{consent ? "Allowed" : "Off"}</strong>
                  </span>
                </div>
              )}
            </div>

            {/* Live Transcript Window */}
            <div className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#161b22]">
              <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.07em] text-[#656d76]">
                  Live IVR Transcript
                </span>
                <span className="text-[12px] text-[#656d76]">
                  {micSupported()
                    ? "8 kHz telephone bandpass WAV"
                    : "Demo audio mode (no mic)"}
                </span>
              </div>

              <div
                ref={screenRef}
                aria-live="polite"
                data-testid="call-screen"
                className="flex max-h-[340px] min-h-[240px] flex-1 flex-col gap-3 overflow-auto bg-[#0f1318] p-4"
              >
                {messages.map((m) => (
                  <div
                    key={m.id}
                    className={`flex max-w-[90%] flex-col gap-2 rounded-xl ${
                      m.kind === "ivr"
                        ? "self-start border border-white/[0.06] bg-[#161b22] px-4 py-3 text-[#e6edf3]"
                        : m.kind === "me"
                          ? "self-end bg-[#4ca3a8]/16 px-4 py-2.5 text-[#d5f2f4]"
                          : "self-center px-2 py-1 text-center text-[12.5px] text-[#8b949e]"
                    }`}
                  >
                    <p className={m.kind === "ivr" ? "text-[15px] leading-[1.7]" : "text-[14px] leading-relaxed"}>
                      {m.text}
                      {m.trackUrl && (
                        <a
                          href={m.trackUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ml-1 font-semibold text-[#5bb3b8] underline"
                        >
                          open queue tracker
                        </a>
                      )}
                    </p>
                    {m.subText && (
                      <p className="text-[13px] leading-relaxed text-[#8b949e]">{m.subText}</p>
                    )}
                  </div>
                ))}
              </div>

              {/* Dedicated Booking / Escalation Outcome Card */}
              {outcome && (
                <div
                  className={`flex flex-wrap items-center justify-between gap-3 border-t px-5 py-4 ${
                    outcome.kind === "PRE_BOOKED"
                      ? "border-[#46b980]/25 bg-[#46b980]/[0.08]"
                      : "border-[#d8a648]/25 bg-[#d8a648]/[0.08]"
                  }`}
                >
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-mono text-[16px] font-bold ${
                          outcome.kind === "PRE_BOOKED" ? "text-[#5ac48d]" : "text-[#e5bc69]"
                        }`}
                      >
                        {outcome.refCode}
                      </span>
                      <span className="text-[13px] font-medium text-[#e6edf3]">
                        {outcome.kind === "PRE_BOOKED"
                          ? "Pre-Booked · Check in at Counter"
                          : "Escalated · Staff Callback Requested"}
                      </span>
                    </div>
                    {outcome.cutoff && (
                      <span className="text-[12.5px] text-[#8b949e]">
                        Check in before <strong className="font-mono text-[#c9d1d9]">{outcome.cutoff}</strong> today
                      </span>
                    )}
                  </div>

                  {outcome.trackUrl && (
                    <a
                      href={outcome.trackUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 items-center rounded-lg bg-[#4ca3a8] px-4 text-[13.5px] font-semibold text-[#081315] no-underline transition hover:bg-[#5bb3b8] hover:text-[#081315]"
                    >
                      Open Tracker ↗
                    </a>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>

        <footer className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <SimPill features={cfg?.features} featureKey="telephony" what="Telephony" />
          <SimPill features={cfg?.features} featureKey="stt" what="STT" />
        </footer>
      </div>

      <EmergencyOverlay visible={emgModal.visible} testId="call-emergency">
        <h1 className="text-[clamp(1.85rem,5.5vw,2.8rem)] font-bold tracking-tight text-white">
          DIAL 108 NOW · तुरंत 108 डायल करें
        </h1>
        <div className="flex max-w-[680px] flex-col gap-4">
          <p className="text-[clamp(1.1rem,3vw,1.35rem)] leading-[1.7] text-[#fff2f2]">
            {emgModal.hi}
          </p>
          <p className="text-[clamp(0.98rem,2.5vw,1.2rem)] leading-relaxed text-[#fff2f2]/90">
            {emgModal.en}
          </p>
        </div>
        <a
          href="tel:108"
          className="inline-flex h-14 items-center justify-center rounded-xl bg-white px-7 text-[18px] font-bold text-[#8c1616] no-underline shadow-[0_8px_24px_rgba(0,0,0,0.3)]"
        >
          Call 108 Emergency
        </a>
        <button
          type="button"
          onClick={() => setEmgModal((m) => ({ ...m, visible: false }))}
          className="inline-flex h-10 cursor-pointer items-center justify-center rounded-lg border border-white/40 bg-white/10 px-4 text-[14px] font-medium text-white"
        >
          Close
        </button>
      </EmergencyOverlay>
    </PageShell>
  );
}
