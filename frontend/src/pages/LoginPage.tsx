import React, { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { AuthCard, BigField, errMessage, FormError, OtpNote, PrimaryButton } from "../components/auth/AuthBits";
import { PageShell } from "../components/layout/PageShell";
import { useAuth } from "../context/AuthContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useT } from "../i18n";
import { api, loadConfig } from "../services/api";
import type { AuthResponse, PublicConfig, WebOtpResponse } from "../types/api";
import { homeFor } from "../utils/roles";

/** One screen for everyone: ID (C/D/S/A0001) or phone + password; patients may use a WhatsApp OTP instead. */
export default function LoginPage() {
  const t = useT();
  usePageMeta("Log in");
  const { user, ready, signIn } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next") || "";
  const [mode, setMode] = useState<"password" | "otp">("password");
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [otpRes, setOtpRes] = useState<WebOtpResponse | null>(null);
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
      if (mode === "password") {
        done(await api<AuthResponse>("/api/auth/login", { method: "POST", json: { login: loginId.trim(), password } }));
      } else if (!otpRes) {
        setOtpRes(await api<WebOtpResponse>("/api/auth/otp", { method: "POST", json: { phone } }));
      } else {
        done(await api<AuthResponse>("/api/auth/login/otp", { method: "POST", json: { phone, otp: otp.trim() } }));
      }
    } catch (e) {
      setError(errMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  const demo = cfg?.demo_accounts || null;

  return (
    <PageShell title="Log in">
      <AuthCard title={t("Log in")} subtitle={mode === "otp" ? t("Patients: log in with a WhatsApp OTP.") : undefined}>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {mode === "password" ? (
            <>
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
            </>
          ) : (
            <>
              <BigField
                id="login-phone"
                data-testid="login-phone"
                label={t("Mobile number")}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="98765 43210"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setOtpRes(null);
                }}
              />
              <OtpNote res={otpRes} onFill={setOtp} />
              {otpRes && (
                <BigField
                  id="login-otp"
                  data-testid="login-otp"
                  label={t("4-digit OTP")}
                  inputMode="numeric"
                  maxLength={4}
                  autoComplete="one-time-code"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                />
              )}
            </>
          )}
          <FormError message={error} />
          <PrimaryButton busy={busy} data-testid="login-submit">
            {busy ? t("Please wait…") : mode === "otp" && !otpRes ? t("Send OTP") : t("Log in")}
          </PrimaryButton>
        </form>

        <div className="flex flex-col gap-2.5 text-[15px]">
          <button
            type="button"
            data-testid="login-mode"
            onClick={() => {
              setMode(mode === "password" ? "otp" : "password");
              setError("");
              setOtpRes(null);
            }}
            className="cursor-pointer border-0 bg-transparent p-0 text-start font-medium text-(--c-5bb3b8) hover:underline"
          >
            {mode === "password" ? t("Log in with WhatsApp OTP instead") : t("Log in with password instead")}
          </button>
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
                    setMode("password");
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
