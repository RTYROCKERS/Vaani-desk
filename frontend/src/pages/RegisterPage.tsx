import React, { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { AuthCard, BigField, errMessage, FormError, OtpNote, PrimaryButton } from "../components/auth/AuthBits";
import { PageShell } from "../components/layout/PageShell";
import { useAuth } from "../context/AuthContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useT } from "../i18n";
import { api } from "../services/api";
import type { AuthResponse, WebOtpResponse } from "../types/api";

/** Patient (household) account: phone → WhatsApp OTP → name + password. One primary button per step. */
export default function RegisterPage() {
  const t = useT();
  usePageMeta("Register");
  const { user, ready, signIn } = useAuth();
  const navigate = useNavigate();
  const [phone, setPhone] = useState("");
  const [otpRes, setOtpRes] = useState<WebOtpResponse | null>(null);
  const [otp, setOtp] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (ready && user) return <Navigate to="/" replace />;

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError("");
    if (otpRes && password.length < 6) {
      setError(t("Password must be at least 6 characters"));
      return;
    }
    setBusy(true);
    try {
      if (!otpRes) {
        setOtpRes(await api<WebOtpResponse>("/api/auth/register/otp", { method: "POST", json: { phone } }));
      } else {
        const res = await api<AuthResponse>("/api/auth/register", {
          method: "POST",
          json: { phone, otp: otp.trim(), name: name.trim(), password },
        });
        signIn(res);
        navigate("/home", { replace: true });
      }
    } catch (e) {
      setError(errMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell title="Register">
      <AuthCard title={t("Create your family account")} subtitle={t("One account per mobile number. Add family members later.")}>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <BigField
            id="reg-phone"
            data-testid="reg-phone"
            label={t("Mobile number")}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="98765 43210"
            value={phone}
            disabled={Boolean(otpRes)}
            onChange={(e) => setPhone(e.target.value)}
          />
          <OtpNote res={otpRes} onFill={setOtp} />
          {otpRes && (
            <>
              <BigField
                id="reg-otp"
                data-testid="reg-otp"
                label={t("4-digit OTP")}
                inputMode="numeric"
                maxLength={4}
                autoComplete="one-time-code"
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
              />
              <BigField
                id="reg-name"
                data-testid="reg-name"
                label={t("Your name")}
                autoComplete="name"
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <BigField
                id="reg-password"
                data-testid="reg-password"
                label={t("Choose a password (6+ characters)")}
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </>
          )}
          <FormError message={error} />
          <PrimaryButton busy={busy} data-testid="reg-submit">
            {busy ? t("Please wait…") : otpRes ? t("Create account") : t("Send OTP")}
          </PrimaryButton>
        </form>
        <Link to="/login" className="text-[15px] text-(--c-8b949e) no-underline hover:text-(--c-e6edf3)">
          {t("Already registered? Log in")}
        </Link>
      </AuthCard>
    </PageShell>
  );
}
