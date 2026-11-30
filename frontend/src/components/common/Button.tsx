import React from "react";

export type ButtonVariant = "default" | "primary" | "ok" | "danger" | "warn" | "ghost";
export type ButtonSize = "default" | "small" | "big" | "huge";

const VARIANT_CLS: Record<ButtonVariant, string> = {
  default:
    "border-(--c-ov)/[0.12] bg-(--c-1c222b) text-(--c-e6edf3) hover:enabled:bg-(--c-242b36) hover:enabled:border-(--c-ov)/20",
  primary:
    "border-(--c-4ca3a8) bg-(--c-4ca3a8) text-(--c-081315) font-semibold hover:enabled:bg-(--c-5bb3b8) hover:enabled:border-(--c-5bb3b8)",
  ok: "border-(--c-46b980)/30 bg-(--c-46b980)/12 text-(--c-5ac48d) hover:enabled:bg-(--c-46b980)/20 hover:enabled:border-(--c-46b980)/50",
  danger:
    "border-(--c-a62020) bg-(--c-a62020) text-white hover:enabled:bg-(--c-be2626) hover:enabled:border-(--c-be2626)",
  warn: "border-(--c-d8a648)/35 bg-(--c-d8a648)/12 text-(--c-e5bc69) hover:enabled:bg-(--c-d8a648)/20 hover:enabled:border-(--c-d8a648)/55",
  ghost:
    "border-transparent bg-transparent text-(--c-8b949e) hover:enabled:bg-(--c-ov)/[0.06] hover:enabled:text-(--c-e6edf3)",
};

const SIZE_CLS: Record<ButtonSize, string> = {
  small: "h-8 rounded-lg px-3 text-[13px] leading-none",
  default: "h-9 rounded-lg px-3.5 text-[14px] leading-none",
  big: "h-11 rounded-[10px] px-5 text-[15px] leading-snug",
  huge: "min-h-[60px] rounded-xl px-6 py-3.5 text-[17px] leading-snug",
};

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = "default",
  size = "default",
  type = "button",
  className = "",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex cursor-pointer items-center justify-center gap-2 border font-medium no-underline transition active:enabled:translate-y-[0.5px] disabled:cursor-not-allowed disabled:opacity-40 ${VARIANT_CLS[variant]} ${SIZE_CLS[size]} ${className}`.trim()}
      {...rest}
    >
      {children}
    </button>
  );
}
