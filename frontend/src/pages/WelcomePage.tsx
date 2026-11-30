import { Link, Navigate } from "react-router-dom";
import { PageShell } from "../components/layout/PageShell";
import { useAuth } from "../context/AuthContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useT } from "../i18n";

/** "/" — logged out: emergency first (never behind a login), then Log in / Register. Logged in: the role's home. */
export default function WelcomePage() {
  const { user, ready, home } = useAuth();
  const t = useT();
  usePageMeta("Welcome");
  if (ready && user) return <Navigate to={home} replace />;

  return (
    <PageShell title="Welcome">
      <main className="mx-auto flex min-h-[calc(100vh-56px)] w-full max-w-[520px] flex-col justify-center gap-5 px-4 py-8">
        <h1 className="text-center text-[26px] font-semibold leading-tight text-(--c-e6edf3)">
          {t("Hospital help, in your language")}
        </h1>

        <section
          data-testid="welcome-emergency"
          className="flex flex-col gap-3 rounded-2xl bg-(--c-a62020) p-5 text-(--c-fff2f2) shadow-[0_10px_30px_rgba(0,0,0,0.3)]"
        >
          <span className="text-[20px] font-bold">{t("Emergency")}</span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <a
              href="tel:108"
              data-testid="welcome-call-108"
              className="inline-flex min-h-[60px] items-center justify-center rounded-xl bg-(--c-fff2f2) px-4 text-[19px] font-bold text-(--c-8c1616) no-underline"
            >
              {t("Call 108")}
            </a>
            <Link
              to="/emergency"
              data-testid="welcome-ambulance"
              className="inline-flex min-h-[60px] items-center justify-center rounded-xl border-2 border-(--c-fff2f2) px-4 text-center text-[17px] font-bold text-(--c-fff2f2) no-underline"
            >
              {t("Request ambulance")}
            </Link>
          </div>
        </section>

        <Link
          to="/login"
          data-testid="welcome-login"
          className="inline-flex min-h-[60px] items-center justify-center rounded-xl bg-(--c-4ca3a8) text-[19px] font-semibold text-(--c-081315) no-underline"
        >
          {t("Log in")}
        </Link>
        <Link
          to="/register"
          data-testid="welcome-register"
          className="inline-flex min-h-[60px] items-center justify-center rounded-xl border border-(--c-ov)/[0.16] bg-(--c-161b22) text-[19px] font-semibold text-(--c-e6edf3) no-underline"
        >
          {t("Register")}
        </Link>
      </main>
    </PageShell>
  );
}
