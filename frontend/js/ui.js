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
    else if (k === "style" && typeof v === "object") {
      for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith("--")) el.style.setProperty(sk, sv);
        else el.style[sk] = sv;
      }
    }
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
    h("header", {}, h("h2", {}, title), h("button", { class: "btn ghost small no-print", "aria-label": "Close", onclick: close }, "✕")),
    body);
  const back = h("div", { class: "modal-back", onclick: (e) => { if (e.target === back) close(); } }, box);
  document.body.append(back);
  document.addEventListener("keydown", esc);
  return { el: box, close };
}

// ---------------------------------------------------------------- OPD wayfinding helpers

export const OPD_COLORS = {
  MED: { color: "#62a0d8", bg: "rgba(98, 160, 216, .14)", line: "Blue Line" },
  ORTHO: { color: "#5ac48d", bg: "rgba(90, 196, 141, .14)", line: "Green Line" },
  ENT: { color: "#e2b354", bg: "rgba(226, 179, 84, .14)", line: "Yellow Line" },
  GYN: { color: "#d978a0", bg: "rgba(217, 120, 160, .14)", line: "Pink Line" },
  PAED: { color: "#e08b55", bg: "rgba(224, 139, 85, .14)", line: "Orange Line" },
};

export function opdDot(code) {
  const c = (OPD_COLORS[code] && OPD_COLORS[code].color) || "#4ca3a8";
  return h("span", { class: "opd-dot", style: { background: c }, "aria-hidden": "true" });
}

export function opdPill(code, label) {
  return h("span", { class: `opd-pill opd-${code}` }, opdDot(code), label || code);
}

// ---------------------------------------------------------------- human-readable labels & structured chips

export const PRIORITY_LABELS = {
  SENIOR_60_PLUS: "Senior 60+",
  PREGNANT: "Pregnant",
  DISABLED: "Disabled",
  NEXT_DAY_REFERRAL: "Next-Day Priority",
};
export const CHANNEL_LABELS = {
  KIOSK: "Walk-in Kiosk",
  PHONE: "Phone IVR",
  WEB: "Family Web",
  MANUAL: "Paper Backfill",
};
export const RULE_SOURCE_LABELS = {
  RAW_RULES: "Raw Text Rules (Pass 1)",
  LLM_RULES: "AI Brief Rules (Pass 2)",
  BOTH: "Both Passes",
};
export function fmtPriority(code) { return PRIORITY_LABELS[code] || code || ""; }

/** Structured key-value chip for scannable facts instead of dot-separated run-on text. */
export function kvChip(label, value, cls = "") {
  return h("div", { class: `kv-chip ${cls}`.trim() },
    h("span", { class: "kv-k" }, label),
    h("span", { class: "kv-v" }, value));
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
    h("div", { class: "row", style: { justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid var(--line)" } },
      h("span", { class: "small" }, FEATURE_LABELS[k]), featureBadge(k, features[k])));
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
  if (getPin()) { showSignOut(); return true; }
  await promptPin();
  showSignOut();
  return true;
}

function showSignOut() {
  const sb = document.getElementById("statusbar");
  if (!sb || sb.querySelector("[data-signout]") || !getPin()) return;
  const btn = h("button", {
    class: "sb-link", "data-signout": "1", title: "Clear staff PIN from this browser tab",
    onclick: () => { setPin(""); location.reload(); },
  }, "Sign out");
  sb.append(btn);
}

let pinPromise = null;
function promptPin() {
  if (pinPromise) return pinPromise; // one login dialog at a time
  pinPromise = new Promise((resolve) => {
    const input = h("input", {
      type: "password", inputmode: "numeric", autocomplete: "current-password", id: "pin-input",
      "data-testid": "pin-input", "aria-label": "Staff PIN", placeholder: "Enter staff PIN",
    });
    const msg = h("p", { class: "muted small" }, "Enter the staff PIN. It stays only in this browser tab (sessionStorage).");
    const submit = async (e) => {
      e.preventDefault();
      try {
        await api("/api/auth/check", { method: "POST", json: { pin: input.value } });
        setPin(input.value); m.close(); pinPromise = null; resolve(true);
      } catch (err) {
        msg.textContent = err.status === 429 ? "Too many wrong PINs — wait 5 minutes." : "Wrong PIN — try again.";
        msg.className = "alert bad";
        input.select();
      }
    };
    const m = modal("Staff login", h("form", { onsubmit: submit, class: "stack" },
      msg, h("div", { class: "field" }, h("label", { for: "pin-input" }, "Staff PIN"), input),
      h("button", { class: "btn primary big", type: "submit", "data-testid": "pin-submit" }, "Unlock staff console")));
    setTimeout(() => input.focus(), 50);
  });
  return pinPromise;
}

export const OPD_ICONS = { MED: "🩺", ORTHO: "🦴", ENT: "👂", GYN: "🤰", PAED: "🧒" };
