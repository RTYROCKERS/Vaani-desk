// /kiosk — assisted help-desk voice tablet (PWA). Fixed closed questions only; no free-form chatbot.
import { api, loadConfig } from "../api.js";
import { connectWS, mountStatusBar } from "../ws_client.js";
import { $, $$, h, clear, toast, errText, simPill } from "../ui.js";
import { speak, stopSpeaking, unlockAudio, micSupported, startRecording, demoWav, beep } from "../audio.js";

mountStatusBar("Kiosk · सहायता डेस्क");
connectWS("kiosk");
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});

const ICONS = { stomach: "🤢", chest: "🫀", bone: "🦴", ear: "👂", female: "👩", child: "🧒", fever: "🤒", other: "❓",
  check: "✅", cross: "❌", sun: "☀️", calendar: "📅", "calendar-plus": "🗓️" };
const CATEGORY_TO_OPD = { pet: "MED", chhati: "MED", haddi: "ORTHO", ent: "ENT", mahila: "GYN", baccha: "PAED", bukhar: "MED", other: "MED" };
const SAFETY_IDS = new Set(["safety", "gyn_danger", "paed_danger"]);

let script = null, cfg = null;
let st = null;
const reset = () => { st = { consent: true, transcript: "", audioRef: null, answers: {}, queue: [], qi: 0, recorder: null, sttMs: null }; };

function show(id) {
  $$(".k-step").forEach((s) => { s.hidden = s.id !== id; });
  $("#s-emergency").hidden = id !== "s-emergency";
  window.scrollTo(0, 0);
}

async function boot() {
  reset();
  try {
    [cfg, script] = await Promise.all([loadConfig(), api("/api/scripts")]);
    $("#consent-hinglish").textContent = script.consent;
    const sim = $("#sim");
    [simPill(cfg.features, "stt", "Speech-to-text"), simPill(cfg.features, "tts", "Voice")].forEach((p) => p && sim.append(p));
  } catch (e) { toast(`Server unreachable — ${errText(e)}. Use the paper token book.`, "bad"); }
  show("s-consent");
}

// ------------------------------------------------------------------ consent
$("#btn-consent").onclick = () => {
  unlockAudio(); // inside the tap, so later prompts may play (iOS/Safari autoplay rules)
  reset(); st.consent = true;
  speak("आपकी आवाज़ और जानकारी सिर्फ इलाज के लिए रखी जाएगी, 30 दिन में डिलीट हो जाएगी। अपनी तकलीफ बताइए।");
  enterSpeak();
};
$("#btn-noconsent").onclick = () => {
  unlockAudio(); reset(); st.consent = false; show("s-noconsent");
  speak("कोई बात नहीं। कृपया सीधे काउंटर 1 पर जाएं।");
};
$("#btn-tap-only").onclick = () => { st.consent = false; enterSpeak(); };
$$("[data-restart]").forEach((b) => { b.onclick = () => { reset(); $("#complaint").value = ""; show("s-consent"); }; });

// ------------------------------------------------------------------ complaint (push-to-talk)
function enterSpeak() {
  show("s-speak");
  const ptt = $("#btn-ptt");
  $("#stt-badge").hidden = true; $("#rf-preview").hidden = true;
  if (!st.consent) { ptt.hidden = true; return; }
  ptt.hidden = false;
  if (!micSupported()) {
    $("#ptt-label").textContent = "Demo: simulate speech (no mic)";
  } else $("#ptt-label").textContent = "दबाकर बोलें";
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
  await transcribe(blob);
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
    b.textContent = r.stt_ok ? `Transcribed in ${(r.latency_ms / 1000).toFixed(1)}s · ${r.engine}` : "Awaaz saaf nahi — counter sunega";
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
  $("#q-progress").textContent = `Prashn ${st.qi + 1} / ${st.queue.length}`;
  $("#q-text").textContent = q.text_hi; $("#q-hinglish").textContent = q.text_hinglish;
  const box = clear($("#q-options"));
  q.options.forEach((o) => box.append(h("button", {
    class: "btn k-opt", "data-testid": `opt-${q.id}-${o.code}`,
    onclick: () => answer(q, o.code),
  }, h("span", { class: "ic", "aria-hidden": "true" }, ICONS[o.icon] || ""), o.label_hi, h("small", {}, o.label_en))));
  $("#btn-q-repeat").onclick = () => speak(q.text_hi);
  speak(q.text_hi);
}

function answer(q, code) {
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
$("#btn-demo-next").onclick = () => {
  const cat = script && script.questions[0].options.find((o) => o.code === st.answers.category);
  const dur = script && script.questions[1].options.find((o) => o.code === st.answers.duration);
  const age = $("#p-age").value;
  const bits = [];
  if (st.transcript) bits.push(`Aapne kaha: "${st.transcript.slice(0, 160)}".`);
  if (cat) bits.push(`Takleef: ${cat.label_hinglish}.`);
  if (dur) bits.push(`${dur.label_hinglish}.`);
  if (age) bits.push(`Umar ${age} saal.`);
  const text = bits.join(" ") || "Aapki jaankari mil gayi hai.";
  $("#readback-text").textContent = text;
  show("s-readback");
  speak(text);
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
      $("#emg-hinglish").textContent = r.speak.text_hinglish;
      show("s-emergency");
      speak(r.speak.text_hi, { browserText: r.speak.text_hi }).then(() => speak(r.speak.text_hi));
      return;
    }
    $("#ref-number").textContent = r.ref_code;
    $("#done-text").textContent = r.speak.text_hi;
    $("#dup-warn").hidden = !r.duplicate_warning;
    show("s-done");
    speak(r.speak.text_hi);
  } catch (e) {
    if (e.code === "simulated_outage" || e.status === 0) toast("SERVER OFFLINE — USE PAPER TOKEN BOOK. Send the patient to Counter 1.", "bad");
    else if (e.code === "empty_intake") { toast("Pehle takleef bataiye ya chuniye", "bad"); enterSpeak(); }
    else toast(errText(e), "bad");
  }
}

boot();
