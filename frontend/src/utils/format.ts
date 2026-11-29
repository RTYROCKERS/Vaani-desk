import { PRIORITY_LABELS } from "../constants/opd";

export function errText(e: unknown): string {
  if (!e || typeof e !== "object") return "Something went wrong";
  const err = e as { message?: string; code?: string };
  return err.message || err.code || "Something went wrong";
}

export function fmtTime(ts?: string | null): string {
  if (!ts) return "";
  const m = String(ts).match(/T?(\d{2}:\d{2}(:\d{2})?)/);
  return m ? m[1] : String(ts);
}

export function fmtPriority(code?: string | null): string {
  if (!code) return "";
  return PRIORITY_LABELS[code] || code;
}

export function fmtMs(v?: number | null): string {
  if (v === null || v === undefined) return "";
  return v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`;
}
