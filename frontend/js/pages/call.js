// /call — browser phone IVR simulator: opening 108 prompt, voice → 8 kHz WAV, DTMF 1/2/0 loop, escalation.
import { api, loadConfig } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, h, toast, errText, simPill } from "../ui.js";
import { speak, stopSpeaking, unlockAudio, dtmfTone, beep, micSupported, startRecording, toWav8k, demoWav } from "../audio.js";

mountStatusBar("Phone IVR simulator");
connectWS("call");

const KEYS = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"],
  ["9", "WXYZ"], ["*", ""], ["0", "+"], ["#", ""]];
const CONSENT = "Aapki awaaz sirf ilaaj ke liye rakhi jaayegi aur 30 din mein delete ho jaayegi.";
const ASK = "Beep ke baad apni takleef aur umar batayein, phir mic button dobara dabayein.";
// Spoken versions in Devanagari: the Hindi TTS voices (Piper hi_IN, browser hi-IN) cannot read romanised Hindi.
const CONSENT_HI = "आपकी आवाज़ सिर्फ इलाज के लिए रखी जाएगी और 30 दिन में डिलीट हो जाएगी।";
const ASK_HI = "बीप के बाद अपनी तकलीफ़ और उम्र बताइए, फिर माइक बटन दोबारा दबाइए।";
let cfg = null;
let call = null; // {intakeId, token, expect:[], t0, timer, rec}

const log = (cls, text) => { const s = $("#screen"); s.append(h("p", { class: cls }, text)); s.scrollTop = s.scrollHeight; };
const setState = (t) => { $("#state").textContent = t; };
// Shows the romanised line, speaks the Devanagari one. Any key press / mic tap interrupts it (barge-in).
async function ivr(text, spoken) { log("ivr", `IVR: ${text}`); await speak(spoken || text); }
const sayOf = (sp) => [sp.text_hinglish, sp.text_hi];

function buildKeypad() {
  const kp = $("#keypad");
  KEYS.forEach(([k, sub]) => kp.append(h("button", { class: "key", "data-key": k, "data-testid": `key-${k}`, onclick: () => press(k) },
    k, h("small", {}, sub || " "))));
}
function markExpected(list) {
  document.querySelectorAll(".key").forEach((b) => b.classList.toggle("expect", list.includes(b.dataset.key)));
}

async function dial() {
  if (call) return;
  unlockAudio(); // inside the click: later prompts may play after slow TTS fetches (iOS/Safari autoplay rules)
  call = { intakeId: null, token: null, expect: [], t0: Date.now(), rec: null, busy: false, intro: true };
  $("#screen").textContent = "";
  $("#btn-dial").disabled = true; $("#btn-hang").disabled = false; $("#setup").hidden = true;
  call.timer = setInterval(() => {
    const s = Math.floor((Date.now() - call.t0) / 1000);
    $("#timer").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }, 500);
  setState("Connected — tap 🎙️ any time to speak");
  $("#btn-mic").disabled = false; // barge-in: the caller need not wait for the whole greeting
  const c = call;
  const opening = (cfg && cfg.call_opening) || "Namaste, OPD seva mein swagat hai. Agar yeh emergency hai toh kripya abhi 108 dial karein.";
  const openingHi = (cfg && cfg.call_opening_hi) || "नमस्ते, ओ पी डी सेवा में स्वागत है। अगर यह इमरजेंसी है तो कृपया अभी 108 डायल करें।";
  await ivr(opening, openingHi);
  if (call !== c || !c.intro) return;
  await ivr(`${CONSENT} ${ASK}`, `${CONSENT_HI} ${ASK_HI}`);
  if (call !== c || !c.intro) return;
  c.intro = false;
  readyToRecord();
}

function readyToRecord() {
  if (!call) return;
  beep();
  $("#btn-mic").disabled = false; markExpected([]);
  setState(micSupported() ? "Tap 🎙️ to speak" : "No mic: tap 🎙️ to send demo audio");
}

async function mic() {
  if (!call || call.busy) return;
  const btn = $("#btn-mic");
  call.intro = false; stopSpeaking(); // barge-in
  if (!micSupported()) { await upload(demoWav()); return; }
  if (!call.rec) {
    try { call.rec = await startRecording(); btn.classList.add("rec"); setState("Recording… tap 🎙️ to stop"); }
    catch (e) {
      // NotAllowedError: permission denied, or this page is inside an <iframe> without allow="microphone"
      const why = e && e.name === "NotAllowedError" ? "Microphone permission denied" : "No microphone available";
      toast(`${why} — sending demo audio instead`, "bad"); await upload(demoWav());
    }
    return;
  }
  const rec = call.rec; call.rec = null; btn.classList.remove("rec");
  const blob = await rec.stop();
  let wav;
  try { wav = await toWav8k(blob); log("sys", `Downsampled to 8 kHz WAV (${Math.round(wav.size / 1024)} KB)`); }
  catch { wav = blob; log("sys", "Could not decode locally — sending original recording"); }
  await upload(wav);
}

async function upload(blob) {
  call.busy = true; $("#btn-mic").disabled = true; setState("Processing…");
  const f = new FormData();
  f.append("file", blob, "call.wav");
  f.append("consent", "true");
  const caller = $("#caller").value.trim(); if (caller) f.append("caller_number", caller);
  const age = $("#age").value.trim(); if (age) f.append("age", age);
  if (call.intakeId) { f.append("intake_id", call.intakeId); f.append("call_token", call.token); }
  try {
    const r = await api("/api/call/audio", { method: "POST", form: f, timeout: 30000 });
    call.intakeId = r.intake_id; call.token = r.call_token;
    if (r.emergency) {
      log("ivr", `IVR: ${r.speak.text_hinglish}`);
      $("#emg-text").textContent = r.speak.text_hinglish; $("#emg").hidden = false;
      setState("EMERGENCY — dial 108");
      const sp = r.speak.text_hi || r.speak.text_hinglish;
      call.busy = false;
      await speak(sp); await speak(sp);
      hangup("Call ended — directed to 108 (no OPD slot booked)");
      return;
    }
    log("me", `Heard: "${r.transcript || "…"}"${r.engine ? ` (${r.engine})` : ""}`);
    call.expect = r.expect_dtmf || ["1", "2", "0"]; markExpected(call.expect);
    setState("Press 1 / 2 / 0 (you can press while the IVR speaks)");
    call.busy = false; // keys are live while the prompt plays (barge-in)
    await ivr(...sayOf(r.speak));
  } catch (e) {
    if (e.code === "simulated_outage" || e.code === "network_error") {
      const msg = e.code === "simulated_outage" ? "Server offline (simulated outage)"
        : /in time/.test(e.message) ? "Server too slow (speech recognition timed out)" : "Server unreachable";
      await ivr("Maaf kijiye, system abhi band hai. Kripya counter par aayein ya 108 dial karein.",
        "माफ़ कीजिए, सिस्टम अभी बंद है। कृपया काउंटर पर आइए या 108 डायल कीजिए।");
      hangup(msg);
    }
    else { toast(errText(e), "bad"); readyToRecord(); }
  } finally { if (call) call.busy = false; }
}

async function press(k) {
  dtmfTone(k);
  if (!call) return;
  log("me", `[${k}]`);
  if (call.busy) { log("sys", "(processing — please wait)"); return; }
  if (!call.expect.length) { log("sys", call.rec ? "(recording — tap 🎙️ to stop first)" : "(speak first: tap 🎙️)"); return; }
  stopSpeaking(); // barge-in
  if (!call.expect.includes(k)) { await ivr("Kripya 1, 2 ya 0 dabayein.", "कृपया 1, 2 या 0 दबाइए।"); return; }
  call.busy = true; call.expect = []; markExpected([]);
  try {
    const r = await api("/api/call/dtmf", { method: "POST", json: { intake_id: call.intakeId, call_token: call.token, digit: k } });
    if (r.status === "PRE_BOOKED") {
      log("sys", `Booked ${r.ref_code} — check in at the counter before ${String(r.checkin_cutoff_at).slice(11, 16)}`);
      $("#screen").append(h("p", { class: "sys" }, "Tracker: ", h("a", { href: r.track_url, target: "_blank", rel: "noopener" }, "open queue tracker")));
      setState(`Booked ${r.ref_code}`);
    } else if (r.status === "ESCALATED") { setState(`Escalated ${r.ref_code} — staff callback`); }
    call.busy = false;
    if (r.record_again) $("#btn-mic").disabled = false; // may tap 🎙️ during the retry prompt
    const c = call;
    await ivr(...sayOf(r.speak));
    if (r.hangup) { hangup("Call ended"); return; }
    if (r.record_again && call === c && !c.rec && !c.busy) readyToRecord();
  } catch (e) { toast(errText(e), "bad"); call.expect = ["1", "2", "0"]; markExpected(call.expect); }
  finally { if (call) call.busy = false; }
}

function hangup(msg = "Call ended") {
  if (!call) return;
  clearInterval(call.timer);
  if (call.rec) call.rec.stop();
  call = null;
  stopSpeaking();
  markExpected([]);
  $("#btn-dial").disabled = false; $("#btn-hang").disabled = true; $("#btn-mic").disabled = true; $("#btn-mic").classList.remove("rec");
  $("#setup").hidden = false;
  setState(msg);
}

$("#btn-dial").onclick = dial;
$("#btn-hang").onclick = () => hangup();
$("#btn-mic").onclick = mic;
$("#emg-close").onclick = () => { $("#emg").hidden = true; };
document.addEventListener("keydown", (e) => { if (/^[0-9*#]$/.test(e.key) && e.target.tagName !== "INPUT") press(e.key); });
$("#keypad").addEventListener("pointerdown", () => unlockAudio(), { once: true });

buildKeypad();
$("#mic-note").textContent = micSupported() ? "Mic audio is downsampled to 8 kHz in the browser (OfflineAudioContext) before upload."
  : "Microphone needs HTTPS or localhost — demo audio will be sent instead.";
loadConfig().then((c) => {
  cfg = c;
  const sim = $("#sim");
  [simPill(c.features, "telephony", "Telephony"), simPill(c.features, "stt", "STT")].forEach((p) => p && sim.append(p));
}).catch(() => setState("Server unreachable"));
