import React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useConnectionState } from "../../hooks/useWebSocket";
import { useT } from "../../i18n";
import { screensFor } from "../../utils/roles";
import { SettingsMenu } from "./SettingsMenu";

interface StatusBarProps {
  title: string;
  /** e.g. the voice-command mic button */
  actions?: React.ReactNode;
}

/** Logo + page title (with a connection dot), role chip, a screen switcher only when the user can open more than
 *  one screen, page actions (mic) and the one ⚙ menu. */
export function StatusBar({ title, actions }: StatusBarProps) {
  const conn = useConnectionState();
  const { user } = useAuth();
  const t = useT();
  const navigate = useNavigate();
  const pathname = useLocation().pathname.replace(/\/+$/, "") || "/"; // "/counter/" on static hosts
  const screens = screensFor(user);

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
      <div className="mx-auto flex min-h-14 max-w-[1320px] items-center gap-2 px-4 py-2 sm:gap-3 sm:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-(--c-e6edf3)">
          <svg viewBox="0 0 64 64" aria-hidden="true" className="h-5 w-5 shrink-0 rounded-[4px]">
            <rect width="64" height="64" rx="14" fill="var(--c-4ca3a8)" />
            <path d="M27 14h10v13h13v10H37v13H27V37H14V27h13z" fill="var(--c-081315)" />
          </svg>
          <span data-testid="page-title" className="truncate">
            {t(title)}
          </span>
          {conn.watching && (
            <span data-testid="server-status" title={label} className="inline-flex shrink-0 items-center gap-1.5">
              <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${dotCls}`} />
              <span className="sr-only md:not-sr-only md:text-[12px] md:font-normal md:text-(--c-8b949e)">{label}</span>
            </span>
          )}
        </div>

        {user && (
          <span
            data-testid="role-chip"
            title={`${user.user_code} · ${user.name}`}
            className="inline-flex h-8 max-w-[220px] shrink-0 items-center truncate rounded-full border border-(--c-ov)/[0.12] px-2.5 text-[13px] text-(--c-c9d1d9) sm:px-3"
          >
            <span dir="ltr" className="font-mono">{user.user_code}</span>
            <span className="mx-1.5 hidden text-(--c-656d76) sm:inline">·</span>
            <span className="hidden truncate sm:inline">{user.name}</span>
          </span>
        )}

        {screens.length > 1 && (
          <select
            data-testid="screen-switcher"
            aria-label={t("Switch screen")}
            value={screens.some((s) => s.path === pathname) ? pathname : ""}
            onChange={(e) => e.target.value && navigate(e.target.value)}
            className="h-9 w-[110px] shrink cursor-pointer rounded-lg border border-(--c-ov)/[0.12] bg-(--c-12171e) px-2 text-[13px] text-(--c-e6edf3) sm:w-auto sm:max-w-[190px]"
          >
            {!screens.some((s) => s.path === pathname) && <option value="">{t("Switch screen")}</option>}
            {screens.map((s) => (
              <option key={s.path} value={s.path}>
                {t(s.title)}
              </option>
            ))}
          </select>
        )}

        {actions}
        <SettingsMenu />
      </div>
    </header>
  );
}
