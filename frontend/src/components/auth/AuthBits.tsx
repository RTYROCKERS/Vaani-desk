import React from "react";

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

export function errMessage(e: unknown, t: (k: string) => string): string {
  const err = e as { code?: string; message?: string; status?: number };
  const known: Record<string, string> = {
    invalid_login: "Wrong ID / phone or password",
    account_locked: "Too many wrong passwords. Try again in 15 minutes or reset your password.",
    rate_limited: "Too many attempts. Please wait a few minutes.",
    invalid_phone: "Enter a valid 10-digit Indian mobile number",
    weak_password: "Password is too short",
    phone_registered: "This phone number already has an account. Log in instead.",
    no_account: "No account uses this phone number",
    network_error: "Server unreachable",
  };
  return t(known[err.code || ""] || err.message || "Something went wrong");
}
