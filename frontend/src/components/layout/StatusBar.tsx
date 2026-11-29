import { Link } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useConnectionState } from "../../hooks/useWebSocket";
import { useT } from "../../i18n";
import { LanguagePicker, ThemeToggle, VisionPicker } from "./Prefs";

interface StatusBarProps {
  title: string;
  showHome?: boolean;
}

export function StatusBar({ title, showHome = true }: StatusBarProps) {
  const conn = useConnectionState();
  const { hasPin, signOut } = useAuth();
  const t = useT();

  const dotCls =
    conn.online && !conn.outage
      ? "bg-(--c-46b980)"
      : conn.reconnecting && !conn.outage
        ? "bg-(--c-d8a648)"
        : "bg-(--c-e05d5d)";

  const label = conn.outage
    ? t("Simulated outage")
    : conn.online
      ? t("Server Online")
      : conn.reconnecting
        ? t("Reconnecting…")
        : t("Server Offline");

  return (
    <header
      id="statusbar"
      className="no-print sticky top-0 z-20 border-b border-(--c-ov)/[0.07] bg-(--c-0f1318)/90 backdrop-blur-md"
    >
      <div className="mx-auto flex min-h-12 max-w-[1320px] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 sm:px-6">
        <div className="flex items-center gap-2.5 text-[14px] font-semibold tracking-[-0.01em] text-(--c-e6edf3)">
          <svg viewBox="0 0 64 64" aria-hidden="true" className="h-[18px] w-[18px] shrink-0 rounded-[4px]">
            <rect width="64" height="64" rx="14" fill="#4ca3a8" />
            <path d="M27 14h10v13h13v10H37v13H27V37H14V27h13z" fill="#081315" />
          </svg>
          <span className="text-(--c-8b949e) font-normal">Vaani</span>
          <span className="text-(--c-ov)/20">/</span>
          <span data-testid="page-title">{t(title)}</span>
        </div>

        <div className="flex-1" />

        <div
          data-testid="server-status"
          className="inline-flex items-center gap-2 text-[13px] font-medium text-(--c-8b949e)"
        >
          <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${dotCls}`} />
          <span className={conn.outage ? "text-(--c-e5bc69)" : conn.online ? "text-(--c-c9d1d9)" : "text-(--c-e05d5d)"}>
            {label}
          </span>
        </div>

        {showHome && (
          <Link
            to="/"
            title={t("Control centre")}
            className="hidden text-[13px] font-medium text-(--c-8b949e) no-underline transition hover:text-(--c-e6edf3) sm:inline"
          >
            {t("Control centre")}
          </Link>
        )}

        {hasPin && (
          <button
            type="button"
            data-signout="1"
            title={t("Clear staff PIN from this browser tab")}
            onClick={signOut}
            className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-(--c-8b949e) transition hover:text-(--c-e6edf3)"
          >
            {t("Sign out")}
          </button>
        )}

        <LanguagePicker />
        <ThemeToggle />
        <VisionPicker />
      </div>
    </header>
  );
}
