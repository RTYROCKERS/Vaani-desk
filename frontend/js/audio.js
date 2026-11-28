// Audio helpers: chime, DTMF tones, TTS (server WAV or browser hi-IN), recording, 8 kHz WAV downsampling.
import { api } from "./api.js";

let ctx = null;
let stopCurrent = null; // resolver of the prompt now playing (see stopSpeaking)
export function audioCtx() {
  if (!ctx) { const AC = window.AudioContext || window.webkitAudioContext; ctx = AC ? new AC() : null; }
  if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Soft two-tone hospital chime (~1.2 s). */
export async function chime() {
  const c = audioCtx(); if (!c) return sleep(300);
  const now = c.currentTime;
  [[659.25, 0], [523.25, 0.45]].forEach(([f, t]) => {
    const o = c.createOscillator(), g = c.createGain();
    o.type = "sine"; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, now + t); g.gain.exponentialRampToValueAtTime(0.35, now + t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.7);
    o.connect(g).connect(c.destination); o.start(now + t); o.stop(now + t + 0.75);
  });
  await sleep(1200);
}

/** Urgent alarm beeps for casualty alerts. */
export function alarm(times = 3) {
  const c = audioCtx(); if (!c) return;
  for (let i = 0; i < times; i++) {
    const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + i * 0.35;
    o.type = "square"; o.frequency.value = 880; g.gain.value = 0.12;
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.2);
  }
}

const DTMF = { 1: [697, 1209], 2: [697, 1336], 3: [697, 1477], 4: [770, 1209], 5: [770, 1336], 6: [770, 1477],
  7: [852, 1209], 8: [852, 1336], 9: [852, 1477], "*": [941, 1209], 0: [941, 1336], "#": [941, 1477] };
export function dtmfTone(key) {
  const c = audioCtx(), f = DTMF[key]; if (!c || !f) return;
  const g = c.createGain(); g.gain.value = 0.12; g.connect(c.destination);
  f.forEach((hz) => { const o = c.createOscillator(); o.frequency.value = hz; o.connect(g); o.start(); o.stop(c.currentTime + 0.18); });
}
export function beep() {
  const c = audioCtx(); if (!c) return;
  const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 1000; g.gain.value = 0.15;
  o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + 0.25);
}

/** Browser speech (Web Speech API). Resolves when finished, or after a length-based timeout if no voice. */
export function speakBrowser(text, lang = "hi-IN") {
  return new Promise((resolve) => {
    const fallbackMs = 1500 + text.length * 70;
    if (!("speechSynthesis" in window) || !text) { setTimeout(resolve, Math.min(fallbackMs, 400)); return; }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang; u.rate = 0.9;
    const voice = speechSynthesis.getVoices().find((v) => v.lang && v.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
    if (voice) u.voice = voice;
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    stopCurrent = finish;
    u.onend = finish; u.onerror = finish;
    setTimeout(finish, fallbackMs + 4000);
    try { speechSynthesis.speak(u); } catch { finish(); }
  });
}

// One shared <audio> element, unlocked inside a user gesture (unlockAudio). iOS/Safari — and Chrome once the
// gesture is "used up" by a slow TTS fetch — refuse play() on a fresh Audio() created later, which made the
// prompts silent. stopSpeaking() lets a key press / mic tap interrupt a prompt (IVR barge-in).
let player = null;
const SILENT_WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";
function sharedPlayer() { if (!player) { player = new Audio(); player.preload = "auto"; } return player; }

/** Call from a click/tap handler (Dial, consent, Enable Audio) before any awaited speech. */
export function unlockAudio() {
  audioCtx();
  const a = sharedPlayer();
  try { a.src = SILENT_WAV; const p = a.play(); if (p) p.catch(() => {}); } catch { /* ignore */ }
  try { if ("speechSynthesis" in window) speechSynthesis.getVoices(); } catch { /* ignore */ }
}

/** Stop whatever prompt is playing (server WAV or browser speech); the pending speak() resolves at once. */
export function stopSpeaking() {
  try { if (player) player.pause(); } catch { /* ignore */ }
  try { if ("speechSynthesis" in window) speechSynthesis.cancel(); } catch { /* ignore */ }
  if (stopCurrent) { const f = stopCurrent; stopCurrent = null; f(); }
}

export function playBlob(blob) {
  if (stopCurrent) { const prev = stopCurrent; stopCurrent = null; prev(); } // a newer prompt replaces the old one
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const a = sharedPlayer();
    let done = false;
    const finish = () => { if (done) return; done = true; a.onended = a.onerror = null; URL.revokeObjectURL(url); resolve(); };
    stopCurrent = finish;
    a.onended = finish; a.onerror = finish;
    a.src = url;
    a.play().catch(finish);
  });
}

/** POST /api/tts: WAV from the AI box, or 204 (X-TTS-Fallback: browser) → Web Speech hi-IN. Never throws. */
export async function speak(text, { browserText, lang = "hi-IN" } = {}) {
  if (!text) return;
  try {
    const res = await api("/api/tts", { method: "POST", json: { text: text.slice(0, 300) }, raw: true, timeout: 10000 });
    if (res.status === 200) { await playBlob(await res.blob()); return "server"; }
  } catch { /* fall through to browser speech */ }
  await speakBrowser(browserText || text, lang);
  return "browser";
}

// ---------------------------------------------------------------- recording

export function micSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
}

/** start() → stop() resolves a Blob (webm/ogg/mp4 — the backend sniffs the container). */
export async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const rec = new MediaRecorder(stream);
  const chunks = [];
  rec.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
  rec.start();
  const t0 = performance.now();
  return {
    stop: () => new Promise((resolve) => {
      rec.onstop = () => { stream.getTracks().forEach((t) => t.stop()); resolve(new Blob(chunks, { type: rec.mimeType || "audio/webm" })); };
      rec.stop();
    }),
    seconds: () => (performance.now() - t0) / 1000,
  };
}

/** Decode any recorded blob and render it to 16 kHz mono via OfflineAudioContext → 16-bit PCM WAV. */
export async function toWav16k(blob) {
  const buf = await blob.arrayBuffer();
  const c = audioCtx();
  const decoded = await c.decodeAudioData(buf.slice(0));
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const src = off.createBufferSource(); src.buffer = decoded;
  src.connect(off.destination); src.start();
  const rendered = await off.startRendering();
  return encodeWav(rendered.getChannelData(0), rate);
}

/** Decode any recorded blob and render it to 8 kHz mono via OfflineAudioContext → 16-bit PCM WAV. */
export async function toWav8k(blob) {
  const buf = await blob.arrayBuffer();
  const c = audioCtx();
  const decoded = await c.decodeAudioData(buf.slice(0));
  const rate = 8000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const src = off.createBufferSource(); src.buffer = decoded;
  // telephone band-pass (300–3400 Hz) so the demo honestly reflects narrowband phone audio
  const hp = off.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 300;
  const lp = off.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 3400;
  src.connect(hp).connect(lp).connect(off.destination); src.start();
  const rendered = await off.startRendering();
  return encodeWav(rendered.getChannelData(0), rate);
}

export function encodeWav(samples, rate) {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); out.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE"); w(12, "fmt ");
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, "data");
  out.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i])); out.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([out], { type: "audio/wav" });
}

/** 1.5 s of quiet 8 kHz noise as a WAV — used when no microphone is available (demo STT simulation). */
export function demoWav() {
  const n = 12000, s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = (Math.random() - 0.5) * 0.01;
  return encodeWav(s, 8000);
}
