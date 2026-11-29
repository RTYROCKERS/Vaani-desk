import React from "react";

export type ButtonVariant = "default" | "primary" | "ok" | "danger" | "warn" | "ghost";
export type ButtonSize = "default" | "small" | "big" | "huge";

const VARIANT_CLS: Record<ButtonVariant, string> = {
  default:
    "border-white/[0.12] bg-[#1c222b] text-[#e6edf3] hover:enabled:bg-[#242b36] hover:enabled:border-white/20",
  primary:
    "border-[#4ca3a8] bg-[#4ca3a8] text-[#081315] font-semibold hover:enabled:bg-[#5bb3b8] hover:enabled:border-[#5bb3b8]",
  ok: "border-[#46b980]/30 bg-[#46b980]/12 text-[#5ac48d] hover:enabled:bg-[#46b980]/20 hover:enabled:border-[#46b980]/50",
  danger:
    "border-[#a62020] bg-[#a62020] text-white hover:enabled:bg-[#be2626] hover:enabled:border-[#be2626]",
  warn: "border-[#d8a648]/35 bg-[#d8a648]/12 text-[#e5bc69] hover:enabled:bg-[#d8a648]/20 hover:enabled:border-[#d8a648]/55",
  ghost:
    "border-transparent bg-transparent text-[#8b949e] hover:enabled:bg-white/[0.06] hover:enabled:text-[#e6edf3]",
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
