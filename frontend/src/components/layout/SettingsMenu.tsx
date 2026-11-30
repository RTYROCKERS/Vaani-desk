import { useEffect, useRef, useState } from "react";
import { useAuth } from "../../context/AuthContext";
import { useT } from "../../i18n";
import { LanguagePicker, ThemeToggle, VisionPicker } from "./Prefs";

/** The one ⚙ menu: language, light/dark, colour-vision palette and (when signed in) Sign out. */
export function SettingsMenu() {
  const t = useT();
  const { user, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        data-testid="settings-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("Settings")}
        title={t("Settings")}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-(--c-ov)/[0.12] bg-transparent text-[17px] text-(--c-e6edf3) transition hover:bg-(--c-ov)/[0.06]"
      >
        <span aria-hidden="true">⚙</span>
      </button>
      {open && (
        <div
          role="menu"
          data-testid="settings-menu"
          className="absolute end-0 top-11 z-40 flex w-[min(280px,calc(100vw-32px))] flex-col gap-3 rounded-xl border border-(--c-ov)/[0.1] bg-(--c-161b22) p-4 shadow-[0_16px_40px_rgba(0,0,0,0.45)]"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px] text-(--c-8b949e)">{t("Language")}</span>
            <LanguagePicker />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px] text-(--c-8b949e)">{t("Light / dark")}</span>
            <ThemeToggle />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px] text-(--c-8b949e)">{t("Colours")}</span>
            <VisionPicker />
          </div>
          {user && (
            <button
              type="button"
              data-testid="sign-out"
              onClick={() => {
                setOpen(false);
                void signOut();
              }}
              className="mt-1 inline-flex h-10 cursor-pointer items-center justify-center rounded-lg border border-(--c-ov)/[0.12] bg-(--c-1c222b) text-[14px] font-medium text-(--c-e6edf3) hover:bg-(--c-242b36)"
            >
              {t("Sign out")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
