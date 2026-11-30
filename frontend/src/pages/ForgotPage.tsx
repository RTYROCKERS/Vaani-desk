import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AuthCard, BigField, errMessage, FormError, OtpNote, PrimaryButton } from "../components/auth/AuthBits";
import { PageShell } from "../components/layout/PageShell";
import { useToast } from "../context/ToastContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useT } from "../i18n";
import { api } from "../services/api";
import type { WebOtpResponse } from "../types/api";

/** Reset a password with a WhatsApp OTP to the account's phone (any role). Other sessions are signed out. */
export default function ForgotPage() {
  const t = useT();
  usePageMeta("Forgot password");
  const navigate = useNavigate();
  const toast = useToast();
  const [phone, setPhone] = useState("");
  const [otpRes, setOtpRes] = useState<WebOtpResponse | null>(null);
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (!otpRes) {
        setOtpRes(await api<WebOtpResponse>("/api/auth/forgot/otp", { method: "POST", json: { phone } }));
      } else {
        await api("/api/auth/forgot/reset", { method: "POST", json: { phone, otp: otp.trim(), new_password: password } });
        toast(t("Password changed. Log in with the new password."), "ok");
        navigate("/login", { replace: true });
      }
    } catch (e) {
      setError(errMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell title="Forgot password">
      <AuthCard title={t("Forgot password?")} subtitle={t("We will send a 4-digit OTP to the WhatsApp of your registered number.")}>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <BigField
            id="fp-phone"
            data-testid="fp-phone"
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
                id="fp-otp"
                data-testid="fp-otp"
                label={t("4-digit OTP")}
                inputMode="numeric"
                maxLength={4}
                autoComplete="one-time-code"
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
              />
              <BigField
                id="fp-password"
                data-testid="fp-password"
                label={t("New password")}
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </>
          )}
          <FormError message={error} />
          <PrimaryButton busy={busy} data-testid="fp-submit">
            {busy ? t("Please wait…") : otpRes ? t("Change password") : t("Send OTP")}
          </PrimaryButton>
        </form>
        <Link to="/login" className="text-[15px] text-(--c-8b949e) no-underline hover:text-(--c-e6edf3)">
          {t("Back to log in")}
        </Link>
      </AuthCard>
    </PageShell>
  );
}
