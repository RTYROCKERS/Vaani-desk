import React, { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { AuthCard, BigField, errMessage, FormError, PrimaryButton } from "../components/auth/AuthBits";
import { PageShell } from "../components/layout/PageShell";
import { useAuth } from "../context/AuthContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useT } from "../i18n";
import { api, loadConfig } from "../services/api";
import type { AuthResponse, PublicConfig } from "../types/api";
import { homeFor } from "../utils/roles";

/** One screen for everyone: ID (C/D/S/A0001) or phone + password. */
export default function LoginPage() {
  const t = useT();
  usePageMeta("Log in");
  const { user, ready, signIn } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next") || "";
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cfg, setCfg] = useState<PublicConfig | null>(null);

  useEffect(() => {
    loadConfig().then(setCfg).catch(() => {});
  }, []);

  if (ready && user) return <Navigate to={next.startsWith("/") ? next : homeFor(user)} replace />;

  const done = (res: AuthResponse) => {
    signIn(res);
    navigate(next.startsWith("/") ? next : homeFor(res.user), { replace: true });
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError("");
    setBusy(true);
    try {
      done(await api<AuthResponse>("/api/auth/login", { method: "POST", json: { login: loginId.trim(), password } }));
    } catch (e) {
      setError(errMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  const demo = cfg?.demo_accounts || null;

  return (
    <PageShell title="Log in">
      <AuthCard title={t("Log in")}>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <BigField
            id="login-id"
            data-testid="login-id"
            label={t("Your ID or mobile number")}
            placeholder="C0001 / 98765 43210"
            autoComplete="username"
            autoCapitalize="characters"
            value={loginId}
            onChange={(e) => setLoginId(e.target.value)}
          />
          <BigField
            id="login-password"
            data-testid="login-password"
            label={t("Password")}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <FormError message={error} />
          <PrimaryButton busy={busy} data-testid="login-submit">
            {busy ? t("Please wait…") : t("Log in")}
          </PrimaryButton>
        </form>

        <div className="flex flex-col gap-2.5 text-[15px]">
          <Link to="/forgot" className="text-(--c-8b949e) no-underline hover:text-(--c-e6edf3)">
            {t("Forgot password?")}
          </Link>
          <Link to="/register" className="text-(--c-8b949e) no-underline hover:text-(--c-e6edf3)">
            {t("New patient? Register")}
          </Link>
        </div>

        {demo && demo.length > 0 && (
          <section data-testid="demo-accounts" className="rounded-xl border border-(--c-d8a648)/25 bg-(--c-d8a648)/[0.06] p-3.5">
            <h2 className="mb-2 text-[13px] font-semibold text-(--c-e5bc69)">
              {t("Demo accounts (password {password})", { password: demo[0].password })}
            </h2>
            <div className="grid grid-cols-2 gap-2">
              {demo.map((d) => (
                <button
                  key={d.code}
                  type="button"
                  data-testid={`demo-account-${d.code}`}
                  onClick={() => {
                    setLoginId(d.code);
                    setPassword(d.password);
                  }}
                  className="flex cursor-pointer flex-col items-start rounded-lg border border-(--c-ov)/[0.1] bg-(--c-12171e) px-2.5 py-1.5 text-start hover:border-(--c-ov)/20"
                >
                  <span dir="ltr" className="font-mono text-[13px] font-semibold text-(--c-e6edf3)">{d.code}</span>
                  <span className="text-[12px] text-(--c-8b949e)">{t(d.label)}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </AuthCard>
    </PageShell>
  );
}
