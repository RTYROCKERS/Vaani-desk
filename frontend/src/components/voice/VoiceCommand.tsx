import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { api } from "../../services/api";
import { listen, micSupported, stopSpeaking, toWav16k, unlockAudio } from "../../services/audio";
import type { SpeakText, VoiceResult } from "../../types/api";
import { say } from "../../utils/say";

/**
 * Push-to-talk voice commands (top-bar mic, or a big button on /home and /emergency).
 *
 * Tap: listens until you stop talking. Hold: talks while held. The audio goes to POST /api/voice/command (the
 * existing STT + a deterministic intent matcher, no LLM deciding actions). The panel shows "You said: …"; anything
 * that changes data asks first — a big confirm button, or say "yes". The reply is spoken in the page language.
 * Every voice action also has an ordinary button on the page.
 */
export type IntentHandler = (r: VoiceResult) => void | SpeakText | Promise<void | SpeakText>;

let lastReply = ""; // shared "repeat" memory for the tab

export function VoiceCommand({ page, onIntent, big = false }: { page: string; onIntent?: IntentHandler; big?: boolean }) {
  const { t, lang } = useI18n();
  const [state, setState] = useState<"idle" | "listening" | "thinking">("idle");
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState(0);
  const [result, setResult] = useState<VoiceResult | null>(null);
  const [pending, setPending] = useState<VoiceResult | null>(null);
  const [reply, setReply] = useState("");
  const [typed, setTyped] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const stopRef = useRef<AbortController | null>(null);
  const pressedAt = useRef(0);
  const pendingRef = useRef<VoiceResult | null>(null);
  pendingRef.current = pending;
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (!open || big) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node) && state === "idle") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, big, state]);

  // words inside the reply ("Senior 60+", a department name) are translated too; numbers / names pass through
  const tr = (s: SpeakText | null | undefined) =>
    s ? t(s.key, Object.fromEntries(Object.entries(s.vars || {}).map(([k, v]) => [k, typeof v === "string" ? t(v) : v]))) : "";
  const speakOut = (text: string) => {
    if (!text) return;
    lastReply = text;
    setReply(text);
    void say(text, lang);
  };

  const handle = async (r: VoiceResult) => {
    setResult(r);
    const waiting = pendingRef.current;
    if (waiting) {
      if (r.intent === "yes") return void doIt(waiting);
      if (r.intent === "no") {
        setPending(null);
        return speakOut(t("Cancelled."));
      }
      return speakOut(t("Please say yes or no."));
    }
    if (r.intent === "repeat") return speakOut(lastReply || t("Nothing to repeat yet."));
    if (r.intent === "unknown") {
      setReply(tr(r.speak));
      return void say(`${tr(r.speak)} ${r.examples.map((e) => t(e)).join(", ")}`, lang);
    }
    if (r.needs_confirm) {
      setPending(r);
      return speakOut(tr(r.confirm_text));
    }
    const override = onIntent ? await onIntent(r) : undefined;
    speakOut(tr(override || r.speak));
  };

  const doIt = async (r: VoiceResult) => {
    setPending(null);
    try {
      const override = onIntent ? await onIntent(r) : undefined;
      speakOut(tr(override || r.speak) || t("Done."));
    } catch (e) {
      speakOut((e as { message?: string }).message || t("Something went wrong"));
    }
  };

  const send = async (audio: Blob | null, text?: string) => {
    setState("thinking");
    const form = new FormData();
    form.append("page", page);
    form.append("lang", lang);
    if (text) form.append("text", text);
    if (pendingRef.current) form.append("expect", "yes_no");
    if (audio) {
      let wav = audio;
      try {
        wav = await toWav16k(audio);
      } catch {
        /* send as recorded */
      }
      form.append("file", wav, wav.type.includes("wav") ? "command.wav" : "command.webm");
    }
    try {
      await handle(await api<VoiceResult>("/api/voice/command", { method: "POST", form, timeout: 30000 }));
    } catch (e) {
      setReply((e as { message?: string }).message || t("Something went wrong"));
    } finally {
      setState("idle");
    }
  };

  const start = async () => {
    unlockAudio();
    stopSpeaking();
    setOpen(true);
    setReply("");
    if (!micSupported()) return; // typed command still works
    const ctl = new AbortController();
    const stop = new AbortController();
    abortRef.current = ctl;
    stopRef.current = stop;
    setState("listening");
    try {
      const blob = await listen({ signal: ctl.signal, stopSignal: stop.signal, onLevel: setLevel, waitForSpeechMs: 8000 });
      if (ctl.signal.aborted) return setState("idle");
      if (!blob) {
        setState("idle");
        return setReply(t("I did not hear anything. Tap the mic and speak."));
      }
      await send(blob);
    } catch {
      setState("idle");
      setReply(t("The microphone is not available. Type your command below."));
    }
  };

  const onPointerDown = () => {
    pressedAt.current = performance.now();
    if (state === "listening") stopRef.current?.abort(); // second tap: done talking
    else if (state === "idle") void start();
  };
  const onPointerUp = () => {
    // held for a while = push-to-talk: releasing ends the sentence
    if (state === "listening" && performance.now() - pressedAt.current > 600) stopRef.current?.abort();
  };

  const micLabel = state === "listening" ? t("Listening… tap when done") : state === "thinking" ? t("Thinking…") : big
    ? t("Tell us what you need") : t("Voice command");

  const panel = open && (
    <div
      data-testid="voice-panel"
      className={`${big ? "mt-3" : "absolute end-0 top-12 z-40 w-[min(360px,calc(100vw-32px))] shadow-[0_16px_40px_rgba(0,0,0,0.45)]"} flex flex-col gap-3 rounded-xl border border-(--c-ov)/[0.1] bg-(--c-161b22) p-4 text-start`}
    >
      {state === "listening" && (
        <div className="h-2 overflow-hidden rounded-full bg-(--c-ov)/[0.08]" aria-hidden="true">
          <div className="h-full bg-(--c-4ca3a8) transition-[width]" style={{ width: `${Math.round(level * 100)}%` }} />
        </div>
      )}
      {result?.transcript && (
        <p data-testid="voice-heard" className="text-[15px] text-(--c-c9d1d9)">
          {t("You said:")} <span className="font-semibold text-(--c-e6edf3)">“{result.transcript}”</span>
        </p>
      )}
      {reply && (
        <p data-testid="voice-reply" aria-live="polite" className="text-[16px] font-medium text-(--c-e6edf3)">
          {reply}
        </p>
      )}
      {result?.intent === "unknown" && !pending && (
        <ul data-testid="voice-examples" className="m-0 flex list-none flex-col gap-1 p-0 text-[14px] text-(--c-8b949e)">
          {result.examples.map((e) => (
            <li key={e}>“{t(e)}”</li>
          ))}
        </ul>
      )}
      {pending && (
        <div className="grid grid-cols-2 gap-2">
          <button type="button" data-testid="voice-confirm" onClick={() => void doIt(pending)}
            className="min-h-14 cursor-pointer rounded-xl border-0 bg-(--c-4ca3a8) text-[17px] font-bold text-(--c-081315)">
            ✓ {t("Yes, do it")}
          </button>
          <button type="button" data-testid="voice-cancel" onClick={() => { setPending(null); speakOut(t("Cancelled.")); }}
            className="min-h-14 cursor-pointer rounded-xl border border-(--c-ov)/[0.14] bg-transparent text-[17px] text-(--c-e6edf3)">
            {t("Cancel")}
          </button>
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim() && state === "idle") {
            void send(null, typed.trim());
            setTyped("");
          }
        }}
      >
        <input
          data-testid="voice-text"
          aria-label={t("Or type it")}
          placeholder={t("Or type it")}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          className="vaani-input h-10 flex-1 text-[15px]"
        />
        <button type="submit" data-testid="voice-send" className="h-10 cursor-pointer rounded-lg border border-(--c-ov)/[0.14] bg-(--c-1c222b) px-3 text-[14px] text-(--c-e6edf3)">
          {t("Send")}
        </button>
      </form>
    </div>
  );

  return (
    <div ref={boxRef} className={big ? "w-full" : "relative"}>
      <button
        type="button"
        data-testid={big ? "voice-big" : "voice-mic"}
        aria-label={micLabel}
        title={micLabel}
        aria-pressed={state === "listening"}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onPointerDown();
          }
        }}
        className={
          big
            ? `flex min-h-[96px] w-full cursor-pointer items-center justify-center gap-3 rounded-2xl border-2 text-[21px] font-semibold transition ${
                state === "listening"
                  ? "border-(--c-e05d5d) bg-(--c-e05d5d)/15 text-(--c-e6edf3)"
                  : "border-(--c-4ca3a8) bg-(--c-4ca3a8)/[0.12] text-(--c-e6edf3)"
              }`
            : `inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border text-[17px] transition ${
                state === "listening"
                  ? "border-(--c-e05d5d) bg-(--c-e05d5d)/20"
                  : "border-(--c-ov)/[0.12] bg-transparent hover:bg-(--c-ov)/[0.06]"
              }`
        }
      >
        <span aria-hidden="true" className={big ? "text-[34px]" : ""}>{state === "thinking" ? "…" : "🎤"}</span>
        {big && <span>{micLabel}</span>}
      </button>
      {panel}
    </div>
  );
}
