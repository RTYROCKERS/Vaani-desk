/**
 * Light / dark theme, plus an independent colour-vision palette layered on top of either.
 * Both choices are per browser (localStorage); without a saved theme we follow the device setting.
 *
 *   standard — the normal palette
 *   rg       — red-green safe (protanopia / deuteranopia, the most common colour blindness):
 *              OK = blue, warning = yellow, danger = vermillion (Okabe–Ito hues)
 *   by       — blue-yellow safe (tritanopia): OK = teal, warning = pink, info = neutral grey
 *   hc       — high contrast: pure black/white surfaces with the red-green-safe status hues
 *
 * Status colours are never the only signal (every state also has a text label); the palettes just make
 * the colour itself distinguishable too.
 */
export type Theme = "light" | "dark";
export type Vision = "standard" | "rg" | "by" | "hc";

const KEY = "opd.theme";
const VISION_KEY = "opd.vision";
export const VISIONS: Vision[] = ["standard", "rg", "by", "hc"];

/** English labels (also the i18n keys). */
export const VISION_LABELS: Record<Vision, string> = {
  standard: "Standard colours",
  rg: "Red-green safe",
  by: "Blue-yellow safe",
  hc: "High contrast",
};

const isTheme = (v: unknown): v is Theme => v === "light" || v === "dark";
const isVision = (v: unknown): v is Vision => typeof v === "string" && (VISIONS as string[]).includes(v);

export function storedTheme(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return isTheme(v) ? v : null;
  } catch {
    return null;
  }
}

export function systemTheme(): Theme {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function currentTheme(): Theme {
  const d = document.documentElement.dataset.theme;
  return isTheme(d) ? d : storedTheme() || systemTheme();
}

export function storedVision(): Vision {
  try {
    const v = localStorage.getItem(VISION_KEY);
    return isVision(v) ? v : "standard";
  } catch {
    return "standard";
  }
}

export function currentVision(): Vision {
  const d = document.documentElement.dataset.vision;
  return isVision(d) ? d : storedVision();
}

function syncMetaColor(): void {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const light = currentTheme() === "light";
  const hc = currentVision() === "hc";
  meta.setAttribute("content", hc ? (light ? "#ffffff" : "#000000") : light ? "#ffffff" : "#161b22");
}

function persist(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked: still applied for this page view */
  }
}

export function applyTheme(t: Theme, save = true): void {
  document.documentElement.dataset.theme = t;
  syncMetaColor();
  if (save) persist(KEY, t);
  window.dispatchEvent(new CustomEvent("opd:theme", { detail: t }));
}

export function applyVision(v: Vision, save = true): void {
  if (v === "standard") delete document.documentElement.dataset.vision;
  else document.documentElement.dataset.vision = v;
  syncMetaColor();
  if (save) persist(VISION_KEY, v);
  window.dispatchEvent(new CustomEvent("opd:vision", { detail: v }));
}

export const THEME_STORAGE_KEY = KEY;
export const VISION_STORAGE_KEY = VISION_KEY;
export { isTheme, isVision };
