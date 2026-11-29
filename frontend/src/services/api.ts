import type { PublicConfig } from "../types/api";

declare global {
  interface Window {
    OPD_CONFIG?: {
      API_BASE?: string;
      WS_BASE?: string;
    };
  }
}

const CFG = window.OPD_CONFIG || {};
export const API_BASE = (
  CFG.API_BASE ||
  (location.port === "8080"
    ? `${location.protocol}//${location.hostname || "localhost"}:8000`
    : location.origin)
).replace(/\/+$/, "");

export const WS_BASE = (CFG.WS_BASE || API_BASE.replace(/^http/, "ws")).replace(/\/+$/, "");

const TOKEN_KEY = "opd.session";

export class ApiError extends Error {
  status: number;
  code: string;
  body: unknown;

  constructor(status: number, code: string | undefined, message: string | undefined, body?: unknown) {
    super(message || code || `HTTP ${status}`);
    this.status = status;
    this.code = code || "error";
    this.body = body;
  }
}

/** Session token from /api/auth/login (kept in localStorage; the server stores only its SHA-256). */
export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: the session lasts for this page view only */
  }
}

export interface ApiOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  json?: unknown;
  form?: FormData;
  raw?: boolean;
  timeout?: number;
  headers?: Record<string, string>;
  /** Caller-side cancellation (e.g. a newer voice prompt supersedes this one). */
  signal?: AbortSignal;
}

export async function api<T = unknown>(path: string, options: ApiOptions = {}): Promise<T> {
  const { method = "GET", json, form, raw = false, timeout = 20000, headers = {}, signal } = options;
  const h: Record<string, string> = { ...headers };
  const token = getToken();
  if (token) h["Authorization"] = `Bearer ${token}`;

  let body: BodyInit | undefined;
  if (json !== undefined) {
    h["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }

  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), timeout);
  const onCallerAbort = () => ctl.abort();
  if (signal) {
    if (signal.aborted) ctl.abort();
    else signal.addEventListener("abort", onCallerAbort, { once: true });
  }

  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers: h,
      body,
      signal: ctl.signal,
      cache: "no-store",
    });
  } catch (e: unknown) {
    const err = e as { name?: string };
    throw new ApiError(
      0,
      "network_error",
      err?.name === "AbortError" ? "Server did not answer in time" : "Server unreachable"
    );
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }

  if (!res.ok) {
    let data: { error?: { code?: string; message?: string } } | null = null;
    try {
      data = await res.json();
    } catch {
      /* not JSON */
    }
    const err = (data && data.error) || {};
    // an expired / revoked session sends the user back to the login screen (never for the login calls themselves)
    if (res.status === 401 && !path.startsWith("/api/auth/")) {
      window.dispatchEvent(new CustomEvent("opd:auth-required"));
    }
    throw new ApiError(res.status, err.code, err.message || res.statusText, data);
  }

  if (raw) return res as unknown as T;
  if (res.status === 204) return null as unknown as T;
  const ct = res.headers.get("content-type") || "";
  return (ct.includes("application/json") ? res.json() : res.text()) as Promise<T>;
}

let cfgPromise: Promise<PublicConfig> | null = null;

/** GET /api/config once per session (unless force = true). */
export function loadConfig(force = false): Promise<PublicConfig> {
  if (force || !cfgPromise) {
    cfgPromise = api<PublicConfig>("/api/config").catch((e) => {
      cfgPromise = null;
      throw e;
    });
  }
  return cfgPromise;
}

/** Fetch a staff-only binary (e.g. flagged audio) WITH the session header and return an object URL. */
export async function fetchBlobUrl(path: string): Promise<string> {
  const res = await api<Response>(path, { raw: true });
  return URL.createObjectURL(await res.blob());
}
