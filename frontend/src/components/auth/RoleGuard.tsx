import React from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useT } from "../../i18n";
import { canOpen, screenFor } from "../../utils/roles";

/** Wraps a role screen: not logged in → /login; wrong role → a friendly note with a button to the user's home. */
export function RoleGuard({ path, children }: { path: string; children: React.ReactNode }) {
  const { user, ready, home } = useAuth();
  const location = useLocation();
  const t = useT();
  const screen = screenFor(path);

  if (!ready) {
    return <div className="flex min-h-screen items-center justify-center bg-(--c-0f1318) text-(--c-8b949e)">{t("Loading…")}</div>;
  }
  if (!user) {
    // nginx / static hosts may serve /counter as /counter/: remember the clean path
    const here = (location.pathname.replace(/\/+$/, "") || "/") + location.search;
    return <Navigate to={`/login?next=${encodeURIComponent(here)}`} replace />;
  }
  if (!canOpen(user, screen)) {
    return (
      <main
        data-testid="role-blocked"
        className="flex min-h-screen flex-col items-center justify-center gap-5 bg-(--c-0f1318) px-4 text-center"
      >
        <h1 className="text-[22px] font-semibold text-(--c-e6edf3)">
          {t("This screen is for {who}", { who: t(screen?.audience || "staff") })}
        </h1>
        <p className="max-w-[420px] text-[15px] text-(--c-8b949e)">
          {t("You are signed in as {code} · {name}.", { code: user.user_code, name: user.name })}
        </p>
        <Link
          to={home}
          data-testid="go-home"
          className="inline-flex min-h-12 items-center justify-center rounded-xl bg-(--c-4ca3a8) px-6 text-[16px] font-semibold text-(--c-081315) no-underline"
        >
          {t("Go to my screen")}
        </Link>
      </main>
    );
  }
  return <>{children}</>;
}
