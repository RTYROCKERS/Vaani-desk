import React from "react";

export type BadgeTone = "ok" | "warn" | "bad" | "info" | "grey";

const TONE_CLASSES: Record<BadgeTone, string> = {
  ok: "bg-[#46b980]/10 text-[#5ac48d] border-[#46b980]/20",
  warn: "bg-[#d8a648]/10 text-[#e5bc69] border-[#d8a648]/25",
  bad: "bg-[#e05d5d]/12 text-[#f08b8b] border-[#e05d5d]/25",
  info: "bg-[#7ea9d1]/10 text-[#98bde0] border-[#7ea9d1]/20",
  grey: "bg-white/[0.05] text-[#8b949e] border-white/[0.08]",
};

interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
}

export function Badge({ tone = "grey", className = "", children, ...rest }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[12px] font-medium leading-[1.35] ${TONE_CLASSES[tone]} ${className}`.trim()}
      {...rest}
    >
      {children}
    </span>
  );
}
