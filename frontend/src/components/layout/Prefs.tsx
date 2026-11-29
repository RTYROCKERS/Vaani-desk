import { useEffect, useState } from "react";
import { LANGS, useI18n } from "../../i18n";
import {
  applyTheme,
  applyVision,
  currentTheme,
  currentVision,
  isTheme,
  isVision,
  THEME_STORAGE_KEY,
  VISION_LABELS,
  VISION_STORAGE_KEY,
  VISIONS,
  type Theme,
  type Vision,
} from "../../services/theme";

/** Language picker (native names) — every page has one, and each page remembers its own choice. */
export function LanguagePicker({ className = "" }: { className?: string }) {
  const { lang, setLang, t } = useI18n();
  return (
    <label className={`inline-flex items-center gap-1.5 text-[13px] text-(--c-8b949e) ${className}`}>
      <span aria-hidden="true" className="text-[15px] leading-none">🌐</span>
      <span className="sr-only">{t("Language")}</span>
      <select
        data-testid="lang-picker"
        aria-label={t("Language")}
        value={lang}
        onChange={(e) => setLang(e.target.value)}
        className="h-8 max-w-[118px] cursor-pointer rounded-md border border-(--c-ov)/[0.12] bg-(--c-12171e) px-1.5 text-[13px] text-(--c-e6edf3)"
      >
        {LANGS.map((l) => (
          <option key={l.code} value={l.code} lang={l.code}>
            {l.native}
            {l.code !== "en" ? ` · ${l.english}` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

/** ☀ / ☾ switch. Applies instantly on every open page of this browser. */
export function ThemeToggle({ className = "" }: { className?: string }) {
  const { t } = useI18n();
  const [theme, setTheme] = useState<Theme>(() => currentTheme());
  useEffect(() => {
    const on = (e: Event) => setTheme((e as CustomEvent<Theme>).detail);
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY && isTheme(e.newValue)) applyTheme(e.newValue, false);
    };
    window.addEventListener("opd:theme", on);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("opd:theme", on);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  const next: Theme = theme === "dark" ? "light" : "dark";
  const label = next === "light" ? t("Switch to light mode") : t("Switch to dark mode");
  return (
    <button
      type="button"
      data-testid="theme-toggle"
      data-theme-current={theme}
      title={label}
      aria-label={label}
      onClick={() => applyTheme(next)}
      className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-(--c-ov)/[0.12] bg-transparent text-[15px] text-(--c-e6edf3) transition hover:bg-(--c-ov)/[0.06] ${className}`}
    >
      <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
    </button>
  );
}

/** Colour-vision palette (red-green safe, blue-yellow safe, high contrast). Works with light and dark. */
export function VisionPicker({ className = "" }: { className?: string }) {
  const { t } = useI18n();
  const [vision, setVision] = useState<Vision>(() => currentVision());
  useEffect(() => {
    const on = (e: Event) => setVision((e as CustomEvent<Vision>).detail);
    const onStorage = (e: StorageEvent) => {
      if (e.key === VISION_STORAGE_KEY && isVision(e.newValue)) applyVision(e.newValue, false);
    };
    window.addEventListener("opd:vision", on);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("opd:vision", on);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return (
    <label className={`inline-flex items-center gap-1.5 text-[13px] text-(--c-8b949e) ${className}`}>
      <span aria-hidden="true" className="text-[15px] leading-none">👁</span>
      <span className="sr-only">{t("Colours")}</span>
      <select
        data-testid="vision-picker"
        aria-label={t("Colours")}
        title={t("Colours")}
        value={vision}
        onChange={(e) => applyVision(e.target.value as Vision)}
        className="h-8 max-w-[150px] cursor-pointer rounded-md border border-(--c-ov)/[0.12] bg-(--c-12171e) px-1.5 text-[13px] text-(--c-e6edf3)"
      >
        {VISIONS.map((v) => (
          <option key={v} value={v}>
            {t(VISION_LABELS[v])}
          </option>
        ))}
      </select>
    </label>
  );
}
