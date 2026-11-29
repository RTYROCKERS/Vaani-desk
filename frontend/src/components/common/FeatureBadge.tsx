import { FEATURE_LABELS } from "../../constants/opd";
import type { FeatureFlags } from "../../types/api";
import { Badge, type BadgeTone } from "./Badge";

const VALUE_MAP: Record<string, { dot: string; textCls: string; label: string }> = {
  live: { dot: "bg-[#46b980]", textCls: "text-[#c9d1d9]", label: "live" },
  demo_simulation: {
    dot: "bg-[#d8a648]/80",
    textCls: "text-[#8b949e]",
    label: "key not set — demo simulation",
  },
  not_configured: {
    dot: "bg-[#d8a648]/80",
    textCls: "text-[#8b949e]",
    label: "key not set — demo simulation",
  },
  unavailable: {
    dot: "bg-[#e05d5d]",
    textCls: "text-[#f09090]",
    label: "AI box unavailable — fallback in use",
  },
  set: { dot: "bg-[#46b980]", textCls: "text-[#c9d1d9]", label: "PIN set" },
  not_set_open_demo: {
    dot: "bg-[#d8a648]/80",
    textCls: "text-[#8b949e]",
    label: "PIN not set — open demo",
  },
  not_set_locked: {
    dot: "bg-[#e05d5d]",
    textCls: "text-[#f09090]",
    label: "PIN not set — staff screens locked",
  },
  browser_simulator: {
    dot: "bg-[#7ea9d1]/80",
    textCls: "text-[#8b949e]",
    label: "browser simulator (no SIP trunk)",
  },
};

export function FeatureBadge({ name, value }: { name: string; value?: string }) {
  const cfg = (value && VALUE_MAP[value]) || {
    dot: "bg-[#656d76]",
    textCls: "text-[#8b949e]",
    label: value || "unknown",
  };
  return (
    <span
      data-testid={`feature-${name}`}
      data-value={value || ""}
      className={`inline-flex items-center gap-2 text-[13px] ${cfg.textCls}`}
    >
      <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${cfg.dot}`} aria-hidden="true" />
      {cfg.label}
    </span>
  );
}

export function FeatureRows({ features = {} }: { features?: FeatureFlags }) {
  const keys = Object.keys(FEATURE_LABELS);
  return (
    <dl className="m-0 divide-y divide-white/[0.06]">
      {keys.map((k) => (
        <div key={k} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
          <dt className="text-[13.5px] text-[#c9d1d9]">{FEATURE_LABELS[k]}</dt>
          <dd className="m-0">
            <FeatureBadge name={k} value={features[k]} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function SimPill({
  features,
  featureKey,
  what,
}: {
  features?: FeatureFlags;
  featureKey: string;
  what: string;
}) {
  const v = features?.[featureKey];
  if (v === "live" || !v) return null;
  let tone: BadgeTone = "warn";
  let text = `${what}: key not set — demo simulation`;
  if (v === "unavailable") {
    tone = "bad";
    text = `${what}: AI box unavailable — fallback in use`;
  } else if (v === "browser_simulator") {
    tone = "info";
    text = `${what}: browser simulator (no SIP trunk)`;
  }
  return (
    <Badge tone={tone} data-testid={`sim-${featureKey}`}>
      {text}
    </Badge>
  );
}
