import React from "react";

export type BadgeTone = "ok" | "warn" | "bad" | "info" | "grey";

const TONE_CLASSES: Record<BadgeTone, string> = {
  ok: "bg-(--c-46b980)/10 text-(--c-5ac48d) border-(--c-46b980)/20",
  warn: "bg-(--c-d8a648)/10 text-(--c-e5bc69) border-(--c-d8a648)/25",
  bad: "bg-(--c-e05d5d)/12 text-(--c-f08b8b) border-(--c-e05d5d)/25",
  info: "bg-(--c-7ea9d1)/10 text-(--c-98bde0) border-(--c-7ea9d1)/20",
  grey: "bg-(--c-ov)/[0.05] text-(--c-8b949e) border-(--c-ov)/[0.08]",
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
