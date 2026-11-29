/** Light / dark theme. The choice is per browser (localStorage); without one we follow the device setting. */
export type Theme = "light" | "dark";
const KEY = "opd.theme";

export function storedTheme(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

export function systemTheme(): Theme {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function currentTheme(): Theme {
  return (document.documentElement.dataset.theme as Theme) || storedTheme() || systemTheme();
}

export function applyTheme(t: Theme, persist = true): void {
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", t === "light" ? "#ffffff" : "#161b22");
  if (persist) {
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* storage blocked: still applied for this page view */
    }
  }
  window.dispatchEvent(new CustomEvent("opd:theme", { detail: t }));
}
