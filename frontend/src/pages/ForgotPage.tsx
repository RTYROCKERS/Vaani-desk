import { Link } from "react-router-dom";
import { AuthCard } from "../components/auth/AuthBits";
import { PageShell } from "../components/layout/PageShell";
import { usePageMeta } from "../hooks/useBodyClass";
import { useT } from "../i18n";

/** No self-service reset (there is no OTP to prove the phone is yours): the hospital admin sets a new password. */
export default function ForgotPage() {
  const t = useT();
  usePageMeta("Forgot password");

  return (
    <PageShell title="Forgot password">
      <AuthCard
        title={t("Forgot password?")}
        subtitle={t("Ask the hospital help-desk or admin to set a new password for your account.")}
      >
        <Link to="/login" className="text-[15px] text-(--c-8b949e) no-underline hover:text-(--c-e6edf3)">
          {t("Back to log in")}
        </Link>
      </AuthCard>
    </PageShell>
  );
}
