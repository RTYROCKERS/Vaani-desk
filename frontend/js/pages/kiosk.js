// /kiosk — assisted help-desk voice tablet (PWA). Fixed closed questions only; no free-form chatbot.
import { api, loadConfig } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, $$, h, clear, toast, errText, simPill } from "../ui.js";
<<<<<<< Updated upstream
import { svgIcon } from "../icons.js";
import { speak, stopSpeaking, unlockAudio, micSupported, startRecording, demoWav, beep } from "../audio.js";
=======
import { speak, stopSpeaking, unlockAudio, micSupported, startRecording, toWav16k, demoWav, beep } from "../audio.js";
>>>>>>> Stashed changes

mountStatusBar("Kiosk · सहायता डेस्क");
connectWS("kiosk");
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

const CATEGORY_TO_OPD = { pet: "MED", chhati: "MED", haddi: "ORTHO", ent: "ENT", mahila: "GYN", baccha: "PAED", bukhar: "MED", other: "MED" };
const SAFETY_IDS = new Set(["safety", "gyn_danger", "paed_danger"]);
const STEP_INDEX = { "s-consent": 0, "s-noconsent": 0, "s-speak": 1, "s-q": 2, "s-demo": 3, "s-readback": 3, "s-done": 4 };

let script = null, cfg = null;
let st = null;

function resetAll() {
  stopSpeaking();
  st = { consent: true, transcript: "", audioRef: null, answers: {}, queue: [], qi: 0, recorder: null, sttMs: null };
  // Always wipe every patient input so no PII leaks from one walk-in patient to the next
  for (const id of ["#complaint", "#p-name", "#p-age", "#p-phone"]) {
    const el = $(id); if (el) el.value = "";
  }
  $("#age-hint").hidden = true;
  $("#stt-badge").hidden = true;
  $("#rf-preview").hidden = true;
}

function show(id) {
  $$(".k-step").forEach((s) => { s.hidden = s.id !== id; });
  $("#s-emergency").hidden = id !== "s-emergency";
  const idx = STEP_INDEX[id] ?? 0;
  $$(".k-stepper").forEach((el) => {
    const n = Number(el.dataset.step);
    el.classList.toggle("active", n === idx && id !== "s-done");
    el.classList.toggle("done", n < idx || id === "s-done");
  });
  window.scrollTo(0, 0);
}

function mountIcons() {
  $("#ic-shield").append(svgIcon("shield", { size: 38 }));
  $("#ic-counter").append(svgIcon("clipboard", { size: 38 }));
  $("#ptt-ic").append(svgIcon("mic", { size: 54, stroke: 1.8 }));
  $("#emg-ic").append(svgIcon("alert", { size: 74, stroke: 2 }));
  $("#btn-q-repeat").prepend(svgIcon("volume", { size: 16 }), " ");
}

async function boot() {
  mountIcons();
  resetAll();
  try {
    [cfg, script] = await Promise.all([loadConfig(), api("/api/scripts")]);
    if (script.consent_hi) $("#consent-hi").textContent = script.consent_hi;
    if (script.consent_en) $("#consent-en").textContent = script.consent_en;
    const sim = $("#sim");
    [simPill(cfg.features, "stt", "Speech-to-text"), simPill(cfg.features, "tts", "Voice")].forEach((p) => p && sim.append(p));
  } catch (e) { toast(`Server unreachable — ${errText(e)}. Use the paper token book.`, "bad"); }
  show("s-consent");
}

// ------------------------------------------------------------------ consent
$("#btn-consent").onclick = () => {
  unlockAudio(); // inside the tap, so later prompts may play (iOS/Safari autoplay rules)
  resetAll(); st.consent = true;
  speak("आपकी आवाज़ और जानकारी सिर्फ इलाज के लिए रखी जाएगी, 30 दिन में डिलीट हो जाएगी। अपनी तकलीफ बताइए।");
  enterSpeak();
};
$("#btn-noconsent").onclick = () => {
  unlockAudio(); resetAll(); st.consent = false; show("s-noconsent");
  speak("कोई बात नहीं। कृपया सीधे काउंटर 1 पर जाएं।");
};
$("#btn-tap-only").onclick = () => { st.consent = false; enterSpeak(); };
$$("[data-restart]").forEach((b) => { b.onclick = () => { resetAll(); show("s-consent"); }; });

// ------------------------------------------------------------------ complaint (push-to-talk)
function enterSpeak() {
  show("s-speak");
  const ptt = $("#btn-ptt");
  $("#stt-badge").hidden = true; $("#rf-preview").hidden = true;
  if (!st.consent) { ptt.hidden = true; return; }
  ptt.hidden = false;
  $("#ptt-label").textContent = micSupported() ? "दबाकर बोलें" : "Demo: simulate speech";
}

let downAt = 0;
const ptt = $("#btn-ptt");
ptt.addEventListener("pointerdown", async (e) => {
  e.preventDefault();
  if (!micSupported()) { await transcribe(demoWav()); return; }
  if (st.recorder) { stopAndSend(); return; } // tap-to-stop mode
  downAt = performance.now();
  stopSpeaking(); // never record the kiosk's own prompt
  try {
    beep();
    st.recorder = await startRecording();
    ptt.classList.add("rec"); $("#ptt-label").textContent = "सुन रहे हैं… छोड़ें";
  } catch (err) {
    toast(err && err.name === "NotAllowedError" ? "Microphone permission denied — allow it in the browser, or type the complaint"
      : "Microphone not available — type the complaint instead", "bad");
  }
});
ptt.addEventListener("pointerup", () => { if (st.recorder && performance.now() - downAt > 600) stopAndSend(); });
ptt.addEventListener("pointerleave", () => { if (st.recorder && performance.now() - downAt > 600) stopAndSend(); });

async function stopAndSend() {
  const rec = st.recorder; st.recorder = null;
  ptt.classList.remove("rec"); $("#ptt-label").textContent = "भेज रहे हैं…";
  const blob = await rec.stop();
  let upload = blob;
  try { upload = await toWav16k(blob); } catch { /* fall back to original container */ }
  await transcribe(upload);
  $("#ptt-label").textContent = "दोबारा बोलें";
}

async function transcribe(blob) {
  const form = new FormData();
  form.append("file", blob, blob.type.includes("wav") ? "audio.wav" : "audio.webm");
  form.append("consent", "true");
  ptt.disabled = true;
  try {
    const r = await api("/api/kiosk/transcribe", { method: "POST", form, timeout: 30000 });
    st.audioRef = r.audio_ref;
    $("#complaint").value = r.transcript || "";
    const b = $("#stt-badge");
    b.hidden = false;
    b.className = `badge ${r.stt_ok ? (r.low_confidence ? "warn" : "ok") : "warn"}`;
    b.textContent = r.stt_ok ? `Transcribed in ${(r.latency_ms / 1000).toFixed(1)}s · ${r.engine}` : "आवाज़ साफ़ नहीं — काउंटर स्टाफ़ सुनेंगे · Audio unclear — clerk will listen";
    if (r.red_flag_preview) { $("#rf-preview").hidden = false; await submit(); }
  } catch (e) { toast(errText(e), "bad"); } finally { ptt.disabled = false; }
}

$("#btn-speak-next").onclick = () => {
  st.transcript = $("#complaint").value.trim();
  st.queue = script ? [...script.questions] : [];
  st.qi = 0;
  nextQuestion();
};

// ------------------------------------------------------------------ closed questions
function nextQuestion() {
  if (!script || st.qi >= st.queue.length) { show("s-demo"); speak("मरीज़ का नाम और उम्र बताइए।"); return; }
  const q = st.queue[st.qi];
  show("s-q");
  $("#q-progress").textContent = `प्रश्न ${st.qi + 1} / ${st.queue.length}`;
  $("#q-text").textContent = q.text_hi;
  $("#q-en").textContent = q.text_en || "";
  const box = clear($("#q-options"));
  q.options.forEach((o) => box.append(h("button", {
    class: "btn k-opt", "data-testid": `opt-${q.id}-${o.code}`,
    onclick: () => answer(q, o.code),
  }, h("span", { class: "ic", "aria-hidden": "true" }, svgIcon(o.icon || "other", { size: 32, stroke: 1.8 })),
    h("strong", {}, o.label_hi), h("small", {}, o.label_en))));
  $("#btn-q-repeat").onclick = () => speak(q.text_hi);
  $("#btn-q-back").onclick = () => {
    stopSpeaking();
    if (st.qi > 0) { st.qi--; nextQuestion(); } else enterSpeak();
  };
  speak(q.text_hi);
}

function answer(q, code) {
  stopSpeaking();
  st.answers[q.id] = code;
  if (q.id === "category") {
    const follow = (script.followups || {})[CATEGORY_TO_OPD[code]] || [];
    st.queue = st.queue.filter((x) => !x.id.includes("_")).concat(follow); // reset follow-ups on change
  }
  if (SAFETY_IDS.has(q.id) && code === "yes") { submit(); return; } // safety screen YES → straight to rules
  st.qi++;
  nextQuestion();
}

// ------------------------------------------------------------------ demographics + read-back
$("#p-age").addEventListener("input", () => {
  const n = parseInt($("#p-age").value, 10);
  $("#age-hint").hidden = !(Number.isFinite(n) && n >= 60);
});

$("#btn-demo-next").onclick = () => {
  const cat = script && script.questions[0].options.find((o) => o.code === st.answers.category);
  const dur = script && script.questions[1].options.find((o) => o.code === st.answers.duration);
  const age = $("#p-age").value.trim();
  const hiBits = [];
  const rows = [];
  if (st.transcript) {
    hiBits.push(`आपने कहा: ${st.transcript.slice(0, 140)}।`);
    rows.push(["आपके शब्द · You said", `“${st.transcript.slice(0, 160)}”`, ""]);
  }
  if (cat) {
    hiBits.push(`तकलीफ़: ${cat.label_hi}।`);
    rows.push(["तकलीफ़ · Problem", cat.label_hi, cat.label_en]);
  }
  if (dur) {
    hiBits.push(`${dur.label_hi}।`);
    rows.push(["अवधि · Duration", dur.label_hi, dur.label_en]);
  }
  if (age) {
    hiBits.push(`उम्र ${age} साल।`);
    rows.push(["उम्र · Age", `उम्र ${age} साल`, `Age ${age} years`]);
  }
  const rb = clear($("#readback-text"));
  if (!rows.length) {
    rb.append(h("p", { class: "k-lead" }, "आपकी जानकारी मिल गई है।"), h("p", { class: "muted" }, "Your details have been captured."));
  } else {
    rows.forEach(([label, primary, secondary]) => rb.append(
      h("div", { class: "rb-row" },
        h("div", { class: "sec-label" }, label),
        h("div", { class: "rb-val" }, primary),
        secondary ? h("div", { class: "small muted" }, secondary) : null)));
  }
  show("s-readback");
  const hiSpeech = `${hiBits.join(" ") || "आपकी जानकारी मिल गई है।"} क्या यह सही है?`;
  speak(hiSpeech, { browserText: hiSpeech });
};
$("#btn-redo").onclick = () => { st.answers = {}; enterSpeak(); };
$("#btn-submit").onclick = () => submit();

async function submit() {
  const age = parseInt($("#p-age").value, 10);
  const body = {
    transcript: (st.transcript || $("#complaint").value || "").trim(), answers: st.answers, consent: st.consent,
    audio_ref: st.consent ? st.audioRef : null,
    patient_name: $("#p-name").value.trim() || null, patient_age: Number.isFinite(age) ? age : null,
    phone: $("#p-phone").value.trim() || null,
  };
  try {
    const r = await api("/api/kiosk/submit", { method: "POST", json: body });
    if (r.emergency) {
      if (r.speak.text_hi) $("#emg-text").textContent = r.speak.text_hi;
      if (r.speak.text_en) $("#emg-en").textContent = r.speak.text_en;
      show("s-emergency");
      speak(r.speak.text_hi, { browserText: r.speak.text_hi }).then(() => speak(r.speak.text_hi));
      return;
    }
    $("#ref-number").textContent = r.ref_code;
    $("#done-text").textContent = r.speak.text_hi;
    $("#done-en").textContent = r.speak.text_en || `Your details have been sent to the counter. Please go to Counter 1 and share reference number ${r.ref_code}.`;
    $("#dup-warn").hidden = !r.duplicate_warning;
    show("s-done");
    speak(r.speak.text_hi);
  } catch (e) {
    if (e.code === "simulated_outage" || e.status === 0) toast("SERVER OFFLINE — USE PAPER TOKEN BOOK. Send the patient to Counter 1.", "bad");
    else if (e.code === "empty_intake") { toast("कृपया पहले तकलीफ़ बताएं या चुनें · Please describe or select the problem first", "bad"); enterSpeak(); }
    else toast(errText(e), "bad");
  }
}

boot();
