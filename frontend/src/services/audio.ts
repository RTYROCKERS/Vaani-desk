import { api } from "./api";

let ctx: AudioContext | null = null;
let stopCurrent: (() => void) | null = null;

export function audioCtx(): AudioContext | null {
  if (!ctx) {
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    ctx = AC ? new AC() : null;
  }
  if (ctx && ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
  return ctx;
}

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/** Soft two-tone hospital chime (~1.2 s). */
export async function chime(): Promise<void> {
  const c = audioCtx();
  if (!c) return sleep(300);
  const now = c.currentTime;
  [
    [659.25, 0],
    [523.25, 0.45],
  ].forEach(([f, t]) => {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = "sine";
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, now + t);
    g.gain.exponentialRampToValueAtTime(0.35, now + t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.7);
    o.connect(g).connect(c.destination);
    o.start(now + t);
    o.stop(now + t + 0.75);
  });
  await sleep(1200);
}

/** Urgent alarm beeps for casualty alerts. */
export function alarm(times = 3): void {
  const c = audioCtx();
  if (!c) return;
  for (let i = 0; i < times; i++) {
    const o = c.createOscillator();
    const g = c.createGain();
    const t = c.currentTime + i * 0.35;
    o.type = "square";
    o.frequency.value = 880;
    g.gain.value = 0.12;
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + 0.2);
  }
}

const DTMF: Record<string, [number, number]> = {
  "1": [697, 1209],
  "2": [697, 1336],
  "3": [697, 1477],
  "4": [770, 1209],
  "5": [770, 1336],
  "6": [770, 1477],
  "7": [852, 1209],
  "8": [852, 1336],
  "9": [852, 1477],
  "*": [941, 1209],
  "0": [941, 1336],
  "#": [941, 1477],
};

export function dtmfTone(key: string): void {
  const c = audioCtx();
  const f = DTMF[key];
  if (!c || !f) return;
  const g = c.createGain();
  g.gain.value = 0.12;
  g.connect(c.destination);
  f.forEach((hz) => {
    const o = c.createOscillator();
    o.frequency.value = hz;
    o.connect(g);
    o.start();
    o.stop(c.currentTime + 0.18);
  });
}

export function beep(): void {
  const c = audioCtx();
  if (!c) return;
  const o = c.createOscillator();
  const g = c.createGain();
  o.frequency.value = 1000;
  g.gain.value = 0.15;
  o.connect(g).connect(c.destination);
  o.start();
  o.stop(c.currentTime + 0.25);
}

/** Browser speech (Web Speech API). */
export function speakBrowser(text: string, lang = "hi-IN"): Promise<void> {
  return new Promise((resolve) => {
    const fallbackMs = 1500 + text.length * 70;
    if (!("speechSynthesis" in window) || !text) {
      window.setTimeout(resolve, Math.min(fallbackMs, 400));
      return;
    }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = 0.9;
    const voice = speechSynthesis
      .getVoices()
      .find((v) => v.lang && v.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
    if (voice) u.voice = voice;
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        if (stopCurrent === finish) stopCurrent = null;
        resolve();
      }
    };
    stopCurrent = finish;
    u.onend = finish;
    u.onerror = finish;
    window.setTimeout(finish, fallbackMs + 4000);
    try {
      speechSynthesis.speak(u);
    } catch {
      finish();
    }
  });
}

let player: HTMLAudioElement | null = null;
const SILENT_WAV =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";

function sharedPlayer(): HTMLAudioElement {
  if (!player) {
    player = new Audio();
    player.preload = "auto";
  }
  return player;
}

/** Unlock shared <audio> element inside a user tap/click gesture (iOS/Safari autoplay rules). */
export function unlockAudio(): void {
  audioCtx();
  const a = sharedPlayer();
  try {
    a.src = SILENT_WAV;
    const p = a.play();
    if (p) p.catch(() => {});
  } catch {
    /* ignore */
  }
  try {
    if ("speechSynthesis" in window) speechSynthesis.getVoices();
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Voice prompts. Every speak() gets a generation number. A newer speak() or stopSpeaking() bumps it, which
// (a) aborts the older prompt's pending /api/tts request and (b) makes any late answer be dropped instead of
// played. Without this, a slow TTS answer for "आपको क्या तकलीफ है?" could play several seconds after the
// patient had already moved on.
let speakGen = 0;
let pendingTts: AbortController | null = null;

/** text → server WAV (Blob), or null = server has no TTS, use browser speech. Small LRU. */
const ttsCache = new Map<string, Blob | null>();
const TTS_CACHE_MAX = 40;
const inflight = new Map<string, Promise<Blob | null>>();

function cachePut(key: string, value: Blob | null): void {
  ttsCache.delete(key);
  ttsCache.set(key, value);
  while (ttsCache.size > TTS_CACHE_MAX) {
    const oldest = ttsCache.keys().next().value;
    if (oldest === undefined) break;
    ttsCache.delete(oldest);
  }
}

async function fetchTts(text: string, signal?: AbortSignal): Promise<Blob | null> {
  const key = text.slice(0, 300);
  if (ttsCache.has(key)) return ttsCache.get(key) ?? null;
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      const res = await api<Response>("/api/tts", { method: "POST", json: { text: key }, raw: true, timeout: 10000 });
      const blob = res.status === 200 ? await res.blob() : null;
      cachePut(key, blob);
      return blob;
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  if (!signal) return p;
  // the shared request keeps going (it fills the cache); only this caller stops waiting
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new DOMException("aborted", "AbortError"));
      signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    }),
  ]);
}

/** Warm the cache for prompts that will be needed next (fire-and-forget, never plays anything). */
export function prefetchSpeech(texts: Array<string | undefined | null>): void {
  for (const t of texts) {
    if (t) fetchTts(t).catch(() => {});
  }
}

function haltPlayback(): void {
  try {
    if (player) player.pause();
  } catch {
    /* ignore */
  }
  try {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
  if (stopCurrent) {
    const f = stopCurrent;
    stopCurrent = null;
    f();
  }
}

/** Stop whatever prompt is playing AND any prompt still being fetched; pending speak() resolves immediately. */
export function stopSpeaking(): void {
  speakGen++;
  if (pendingTts) {
    pendingTts.abort();
    pendingTts = null;
  }
  haltPlayback();
}

/** True while a prompt is being fetched or played. */
export function isSpeaking(): boolean {
  return Boolean(stopCurrent || pendingTts);
}

export function playBlob(blob: Blob): Promise<void> {
  if (stopCurrent) {
    const prev = stopCurrent;
    stopCurrent = null;
    prev();
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const a = sharedPlayer();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      a.onended = null;
      a.onerror = null;
      if (stopCurrent === finish) stopCurrent = null;
      URL.revokeObjectURL(url);
      resolve();
    };
    stopCurrent = finish;
    a.onended = finish;
    a.onerror = finish;
    a.src = url;
    a.play().catch(finish);
  });
}

/**
 * Speak a prompt: WAV from the AI box (POST /api/tts, cached), or Web Speech hi-IN when the server has no TTS.
 * Never throws. A newer speak()/stopSpeaking() cancels this one; it then resolves with "cancelled".
 */
export async function speak(
  text: string | undefined,
  opts: { browserText?: string; lang?: string; server?: boolean } = {}
): Promise<"server" | "browser" | "cancelled" | undefined> {
  if (!text) return;
  // server = false: skip the AI-box voice (it only speaks Hindi) and use the device's voice for `lang`
  const { browserText, lang = "hi-IN", server = true } = opts;
  stopSpeaking(); // one voice at a time: the newest prompt wins
  const gen = speakGen;
  const ctl = new AbortController();
  pendingTts = ctl;
  let blob: Blob | null = null;
  if (server) {
    try {
      blob = await fetchTts(text, ctl.signal);
    } catch {
      blob = null; // network error / timeout → browser speech (unless cancelled, checked below)
    }
  }
  if (gen !== speakGen) return "cancelled";
  if (pendingTts === ctl) pendingTts = null;
  if (blob) {
    await playBlob(blob);
    return gen === speakGen ? "server" : "cancelled";
  }
  await speakBrowser(browserText || text, lang);
  return gen === speakGen ? "browser" : "cancelled";
}

export function micSupported(): boolean {
  return Boolean(
    typeof navigator !== "undefined" &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === "function" &&
      typeof window.MediaRecorder === "function"
  );
}

export interface RecorderHandle {
  stop: () => Promise<Blob>;
  seconds: () => number;
}

export async function startRecording(): Promise<RecorderHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
  });
  const rec = new MediaRecorder(stream);
  const chunks: BlobPart[] = [];
  rec.ondataavailable = (e) => {
    if (e.data && e.data.size) chunks.push(e.data);
  };
  rec.start();
  const t0 = performance.now();
  return {
    stop: () =>
      new Promise<Blob>((resolve) => {
        rec.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          resolve(new Blob(chunks, { type: rec.mimeType || "audio/webm" }));
        };
        rec.stop();
      }),
    seconds: () => (performance.now() - t0) / 1000,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Hands-free listening for the kiosk: one shared mic stream (one permission prompt per patient), and a simple
// energy-based voice detector: wait for the patient to start talking, stop after a short silence.
let micStream: MediaStream | null = null;

export async function ensureMic(): Promise<MediaStream> {
  if (micStream && micStream.getAudioTracks().some((t) => t.readyState === "live")) return micStream;
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  return micStream;
}

/** Turn the microphone off (between patients, on leaving the page). */
export function releaseMic(): void {
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
}

export interface ListenOptions {
  /** give up if no speech starts within this time */
  waitForSpeechMs?: number;
  /** stop this long after the patient stops talking */
  silenceMs?: number;
  /** hard cap on one utterance */
  maxMs?: number;
  signal?: AbortSignal;
  /** stop now but KEEP what was said (push-to-talk released); `signal` instead discards it */
  stopSignal?: AbortSignal;
  /** 0..1 input level, for the on-screen meter */
  onLevel?: (level: number) => void;
  onSpeechStart?: () => void;
}

/** Record one utterance. Resolves with the audio, or null when nobody spoke / it was cancelled. */
export async function listen(opts: ListenOptions = {}): Promise<Blob | null> {
  const { waitForSpeechMs = 7000, silenceMs = 1300, maxMs = 15000, signal, stopSignal, onLevel, onSpeechStart } = opts;
  if (signal?.aborted) return null;
  const stream = await ensureMic();
  const c = audioCtx();
  const rec = new MediaRecorder(stream);
  const chunks: BlobPart[] = [];
  rec.ondataavailable = (e) => {
    if (e.data && e.data.size) chunks.push(e.data);
  };
  let analyser: AnalyserNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  if (c) {
    source = c.createMediaStreamSource(stream);
    analyser = c.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
  }
  const buf = new Float32Array(analyser ? analyser.fftSize : 0);
  rec.start(250);
  const t0 = performance.now();
  let speechAt = 0;
  let lastLoud = 0;
  let floor = 0.006;
  let heard = false;

  return new Promise<Blob | null>((resolve) => {
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      window.clearInterval(timer);
      signal?.removeEventListener("abort", onAbort);
      try {
        source?.disconnect();
      } catch {
        /* ignore */
      }
      onLevel?.(0);
      rec.onstop = () => resolve(keep && heard ? new Blob(chunks, { type: rec.mimeType || "audio/webm" }) : null);
      try {
        rec.stop();
      } catch {
        resolve(null);
      }
    };
    const onAbort = () => finish(false);
    signal?.addEventListener("abort", onAbort, { once: true });
    stopSignal?.addEventListener("abort", () => finish(true), { once: true });
    const timer = window.setInterval(() => {
      const now = performance.now();
      let rms = 0;
      if (analyser) {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        rms = Math.sqrt(sum / buf.length);
      }
      onLevel?.(Math.min(1, rms * 12));
      if (!analyser) {
        // no analyser available: plain fixed-length recording
        heard = true;
        if (now - t0 > Math.min(maxMs, 6000)) finish(true);
        return;
      }
      if (!heard && now - t0 < 400) {
        floor = Math.min(0.05, Math.max(floor, rms * 0.9)); // learn the room's background noise for a moment
        return;
      }
      const loud = rms > Math.max(0.02, floor * 2.6);
      if (loud) {
        lastLoud = now;
        if (!heard) {
          heard = true;
          speechAt = now;
          onSpeechStart?.();
        }
      }
      if (!heard && now - t0 > waitForSpeechMs) finish(false);
      else if (heard && now - lastLoud > silenceMs && now - speechAt > 500) finish(true);
      else if (now - t0 > maxMs) finish(true);
    }, 60);
  });
}

export function encodeWav(samples: Float32Array, rate: number): Blob {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const w = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i));
  };
  w(0, "RIFF");
  out.setUint32(4, 36 + samples.length * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  w(36, "data");
  out.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([out], { type: "audio/wav" });
}

/** Render recorded blob to 16 kHz mono 16-bit PCM WAV (for Kiosk STT). */
export async function toWav16k(blob: Blob): Promise<Blob> {
  const buf = await blob.arrayBuffer();
  const c = audioCtx();
  if (!c) return blob;
  const decoded = await c.decodeAudioData(buf.slice(0));
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return encodeWav(rendered.getChannelData(0), rate);
}

/** Render recorded blob to 8 kHz narrowband telephone-filtered mono WAV (for Phone IVR). */
export async function toWav8k(blob: Blob): Promise<Blob> {
  const buf = await blob.arrayBuffer();
  const c = audioCtx();
  if (!c) return blob;
  const decoded = await c.decodeAudioData(buf.slice(0));
  const rate = 8000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  const hp = off.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 300;
  const lp = off.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 3400;
  src.connect(hp).connect(lp).connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return encodeWav(rendered.getChannelData(0), rate);
}

/** 1.5 s of quiet 8 kHz noise WAV when no mic is available (demo STT simulation). */
export function demoWav(): Blob {
  const n = 12000;
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = (Math.random() - 0.5) * 0.01;
  return encodeWav(s, 8000);
}
