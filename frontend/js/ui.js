// Small DOM helpers. Untrusted text (patient words, names) is ALWAYS set via textContent, never innerHTML.
import { api, setPin, getPin, loadConfig } from "./api.js";

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** h("div", {class: "x", onclick: fn, dataset: {a: 1}}, "text", childNode, [more]) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "text") el.textContent = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

export function toast(msg, kind = "") {
  let box = document.getElementById("toasts");
  if (!box) { box = h("div", { id: "toasts", role: "status", "aria-live": "polite" }); document.body.append(box); }
  const t = h("div", { class: `toast ${kind}` }, msg);
  box.append(t);
  setTimeout(() => t.remove(), kind === "bad" ? 7000 : 4000);
}

export function errText(e) { return (e && (e.message || e.code)) || "Something went wrong"; }

export function fmtTime(ts) {
  if (!ts) return "";
  const m = String(ts).match(/T?(\d{2}:\d{2}(:\d{2})?)/);
  return m ? m[1] : String(ts);
}

export function debounce(fn, ms = 300) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

/** Modal helper: returns {el, close}. body is a Node or array. */
export function modal(title, body, { onClose, wide = false } = {}) {
  const close = () => { back.remove(); document.removeEventListener("keydown", esc); onClose && onClose(); };
  const esc = (e) => { if (e.key === "Escape") close(); };
  const box = h("div", { class: "modal", role: "dialog", "aria-modal": "true", style: wide ? { maxWidth: "900px" } : null },
    h("header", {}, h("h2", {}, title), h("button", { class: "btn ghost no-print", "aria-label": "Close", onclick: close }, "✕")),
    body);
  const back = h("div", { class: "modal-back", onclick: (e) => { if (e.target === back) close(); } }, box);
  document.body.append(back);
  document.addEventListener("keydown", esc);
  return { el: box, close };
}

// ---------------------------------------------------------------- feature badges

const FEATURE_LABELS = {
  stt: "Speech-to-text (faster-whisper)", tts: "Text-to-speech (Piper)", llm: "LLM brief (Ollama)",
  sms_otp: "SMS OTP", staff_pin: "Staff PIN", telephony: "Telephony",
};
export function featureBadge(name, value) {
  const map = {
    live: ["ok", "live"],
    demo_simulation: ["warn", "key not set — demo simulation"],
    not_configured: ["warn", "key not set — demo simulation"],
    unavailable: ["bad", "AI box unavailable — fallback in use"],
    set: ["ok", "PIN set"],
    not_set_open_demo: ["warn", "PIN not set — open demo"],
    not_set_locked: ["bad", "PIN not set — staff screens locked"],
    browser_simulator: ["info", "browser simulator (no SIP trunk)"],
  };
  const [cls, text] = map[value] || ["grey", value || "unknown"];
  return h("span", { class: `badge ${cls}`, "data-testid": `feature-${name}`, "data-value": value || "" }, text);
}
export function featureRows(features = {}) {
  return Object.keys(FEATURE_LABELS).map((k) =>
    h("div", { class: "row", style: { justifyContent: "space-between", padding: "4px 0" } },
      h("span", {}, FEATURE_LABELS[k]), featureBadge(k, features[k])));
}

/** Small inline "demo simulation" pill for patient screens when a feature is simulated. */
export function simPill(features, key, what) {
  const v = features && features[key];
  if (v === "live" || !v) return null;
  if (v === "unavailable") return h("span", { class: "badge bad", "data-testid": `sim-${key}` }, `${what}: AI box unavailable — fallback in use`);
  if (v === "browser_simulator") return h("span", { class: "badge info", "data-testid": `sim-${key}` }, `${what}: browser simulator (no SIP trunk)`);
  return h("span", { class: "badge warn", "data-testid": `sim-${key}` }, `${what}: key not set — demo simulation`);
}

// ---------------------------------------------------------------- staff gate

/**
 * Resolve when the page may call staff APIs. Shows a PIN login only if features.staff_pin == "set".
 * Re-prompts when the server answers 401 (event "opd:auth-required").
 */
export async function ensureStaff(cfg) {
  cfg = cfg || (await loadConfig());
  const mode = cfg.features && cfg.features.staff_pin;
  if (mode === "not_set_locked") {
    modal("Staff screens locked", h("p", {}, "This server runs in production without STAFF_PIN, so staff screens are locked (fail-closed). Set STAFF_PIN on the server."));
    throw new Error("staff_locked");
  }
  if (mode !== "set") return true;
  if (!window.__opdAuthHook) {
    window.__opdAuthHook = true;
    window.addEventListener("opd:auth-required", debounce(() => { setPin(""); promptPin().then(() => location.reload()); }, 200));
  }
  if (getPin()) return true;
  await promptPin();
  return true;
}

let pinPromise = null;
function promptPin() {
  if (pinPromise) return pinPromise; // one login dialog at a time
  pinPromise = new Promise((resolve) => {
    const input = h("input", { type: "password", inputmode: "numeric", autocomplete: "current-password", id: "pin-input",
      "data-testid": "pin-input", "aria-label": "Staff PIN" });
    const msg = h("p", { class: "muted small" }, "Enter the staff PIN. It is kept only in this browser tab (sessionStorage).");
    const submit = async (e) => {
      e.preventDefault();
      try {
        await api("/api/auth/check", { method: "POST", json: { pin: input.value } });
        setPin(input.value); m.close(); pinPromise = null; resolve(true);
      } catch (err) { msg.textContent = err.status === 429 ? "Too many wrong PINs — wait 5 minutes." : "Wrong PIN"; msg.className = "alert bad"; }
    };
    const m = modal("Staff login", h("form", { onsubmit: submit, class: "stack" },
      msg, h("label", { for: "pin-input" }, "Staff PIN"), input,
      h("button", { class: "btn primary big", type: "submit", "data-testid": "pin-submit" }, "Login")));
    setTimeout(() => input.focus(), 50);
  });
  return pinPromise;
}

export const OPD_ICONS = { MED: "🩺", ORTHO: "🦴", ENT: "👂", GYN: "🤰", PAED: "🧒" };
