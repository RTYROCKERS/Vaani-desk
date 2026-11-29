// fetch wrapper: JSON in/out, X-Staff-Pin from sessionStorage on staff endpoints, error envelope -> ApiError.
const CFG = window.OPD_CONFIG || {};
export const API_BASE = CFG.API_BASE || `${location.protocol}//${location.hostname}:8000`;
export const WS_BASE = CFG.WS_BASE || API_BASE.replace(/^http/, "ws");
const PIN_KEY = "opd.staffPin";
const STAFF_RE = /^\/api\/(counter|doctor|pharmacy|admin|demo)\//;

export class ApiError extends Error {
  constructor(status, code, message, body) {
    super(message || code || `HTTP ${status}`);
    this.status = status; this.code = code || "error"; this.body = body;
  }
}

export function getPin() { try { return sessionStorage.getItem(PIN_KEY) || ""; } catch { return ""; } }
export function setPin(pin) { try { pin ? sessionStorage.setItem(PIN_KEY, pin) : sessionStorage.removeItem(PIN_KEY); } catch { /* private mode */ } }

export async function api(path, { method = "GET", json, form, raw = false, timeout = 20000, headers = {} } = {}) {
  const h = { ...headers };
  const pin = getPin();
  if (pin && STAFF_RE.test(path)) h["X-Staff-Pin"] = pin;
  let body;
  if (json !== undefined) { h["Content-Type"] = "application/json"; body = JSON.stringify(json); }
  else if (form) body = form;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  let res;
  try {
    res = await fetch(API_BASE + path, { method, headers: h, body, signal: ctl.signal, cache: "no-store" });
  } catch (e) {
    throw new ApiError(0, "network_error", e.name === "AbortError" ? "Server did not answer in time" : "Server unreachable");
  } finally { clearTimeout(timer); }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    const err = (data && data.error) || {};
    if (res.status === 401 && path !== "/api/auth/check") window.dispatchEvent(new CustomEvent("opd:auth-required"));
    throw new ApiError(res.status, err.code, err.message || res.statusText, data);
  }
  if (raw) return res;
  if (res.status === 204) return null;
  const ct = res.headers.get("content-type") || "";
  return ct.includes("application/json") ? res.json() : res.text();
}

let cfgPromise = null;
/** GET /api/config once per page (features, OPDs, prompts). */
export function loadConfig(force = false) {
  if (force || !cfgPromise) cfgPromise = api("/api/config").catch((e) => { cfgPromise = null; throw e; });
  return cfgPromise;
}

/** Fetch a staff-only binary (e.g. flagged audio) WITH the PIN header and return an object URL. */
export async function fetchBlobUrl(path) {
  const res = await api(path, { raw: true });
  return URL.createObjectURL(await res.blob());
}
