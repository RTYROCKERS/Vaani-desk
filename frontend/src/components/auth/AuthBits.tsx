import React from "react";
import { useT } from "../../i18n";
import type { WebOtpResponse } from "../../types/api";

/** Big, phone-friendly building blocks shared by login / register / forgot. */

export function AuthCard({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-[calc(100vh-56px)] w-full max-w-[460px] flex-col justify-center px-4 py-8">
      <div className="flex flex-col gap-5 rounded-2xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-5 sm:p-7">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[24px] font-semibold leading-tight text-(--c-e6edf3)">{title}</h1>
          {subtitle && <p className="text-[15px] leading-relaxed text-(--c-8b949e)">{subtitle}</p>}
        </div>
        {children}
      </div>
    </main>
  );
}

interface FieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label: string;
  id: string;
}

export function BigField({ label, id, className = "", ...rest }: FieldProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[15px] font-medium text-(--c-c9d1d9)">
        {label}
      </label>
      <input id={id} className={`vaani-input h-13 min-h-[52px] text-[18px] ${className}`} {...rest} />
    </div>
  );
}

export function PrimaryButton({ children, busy, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button
      type="submit"
      disabled={busy || rest.disabled}
      className="inline-flex min-h-[56px] w-full cursor-pointer items-center justify-center rounded-xl border border-(--c-4ca3a8) bg-(--c-4ca3a8) px-5 text-[18px] font-semibold text-(--c-081315) transition hover:enabled:bg-(--c-5bb3b8) disabled:cursor-not-allowed disabled:opacity-50"
      {...rest}
    >
      {children}
    </button>
  );
}

export function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      data-testid="auth-error"
      className="rounded-lg border border-(--c-e05d5d)/30 bg-(--c-e05d5d)/10 px-3.5 py-2.5 text-[15px] font-medium text-(--c-f09090)"
    >
      {message}
    </p>
  );
}

/** "OTP sent by SMS" / demo OTP shown on screen (never in production). */
export function OtpNote({ res, onFill }: { res: WebOtpResponse | null; onFill?: (otp: string) => void }) {
  const t = useT();
  if (!res) return null;
  const tone = res.sms_sent
    ? "border-(--c-46b980)/30 bg-(--c-46b980)/[0.08] text-(--c-8fd3ae)"
    : "border-(--c-d8a648)/25 bg-(--c-d8a648)/[0.08] text-(--c-e5bc69)";
  return (
    <div data-testid="otp-banner" className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-[14px] ${tone}`}>
      <span>
        {res.sms_sent
          ? t("A 4-digit OTP has been sent via SMS.")
          : res.demo_otp
            ? t("Demo simulation — no SMS sent. Your OTP: {otp}", { otp: res.demo_otp })
            : t("SMS could not be sent right now. Please try again or ask the hospital help-desk.")}
      </span>
      {res.demo_otp && onFill && (
        <button
          type="button"
          onClick={() => onFill(res.demo_otp || "")}
          className="cursor-pointer border-0 bg-transparent p-0 text-[14px] font-semibold underline text-(--c-f4d68c)"
        >
          {t("Auto-fill")}
        </button>
      )}
    </div>
  );
}

export function errMessage(e: unknown, t: (k: string) => string): string {
  const err = e as { code?: string; message?: string; status?: number };
  const known: Record<string, string> = {
    invalid_login: "Wrong ID / phone or password",
    account_locked: "Too many wrong passwords. Try again in 15 minutes or reset your password.",
    rate_limited: "Too many attempts. Please wait a few minutes.",
    invalid_otp: "The OTP is wrong or has expired.",
    admin_approval_failed: "Wrong admin ID or admin password",
    desk_required: "Choose at least one desk",
    room_in_use: "Another doctor in this department already uses that room",
    invalid_phone: "Enter a valid 10-digit Indian mobile number",
    weak_password: "Password is too short",
    phone_registered: "This phone number already has an account. Log in instead.",
    no_account: "No account uses this phone number",
    network_error: "Server unreachable",
  };
  return t(known[err.code || ""] || err.message || "Something went wrong");
}
