import { FEATURE_LABELS } from "../../constants/opd";
import type { FeatureFlags } from "../../types/api";
import { Badge, type BadgeTone } from "./Badge";
import { useT } from "../../i18n";

const VALUE_MAP: Record<string, { dot: string; textCls: string; label: string }> = {
  live: { dot: "bg-(--c-46b980)", textCls: "text-(--c-c9d1d9)", label: "live" },
  demo_simulation: {
    dot: "bg-(--c-d8a648)/80",
    textCls: "text-(--c-8b949e)",
    label: "key not set — demo simulation",
  },
  not_configured: {
    dot: "bg-(--c-d8a648)/80",
    textCls: "text-(--c-8b949e)",
    label: "key not set — demo simulation",
  },
  unavailable: {
    dot: "bg-(--c-e05d5d)",
    textCls: "text-(--c-f09090)",
    label: "AI box unavailable — fallback in use",
  },
  demo_accounts: {
    dot: "bg-(--c-d8a648)/80",
    textCls: "text-(--c-8b949e)",
    label: "demo logins active (password demo1234)",
  },
  ready: { dot: "bg-(--c-46b980)", textCls: "text-(--c-c9d1d9)", label: "accounts ready" },
  open: { dot: "bg-(--c-46b980)", textCls: "text-(--c-c9d1d9)", label: "live" },
  no_admin: {
    dot: "bg-(--c-e05d5d)",
    textCls: "text-(--c-f09090)",
    label: "no admin yet — set ADMIN_INITIAL_PASSWORD",
  },
  browser_simulator: {
    dot: "bg-(--c-7ea9d1)/80",
    textCls: "text-(--c-8b949e)",
    label: "browser simulator (no SIP trunk)",
  },
};

export function FeatureBadge({ name, value }: { name: string; value?: string }) {
  const t = useT();
  const cfg = (value && VALUE_MAP[value]) || {
    dot: "bg-(--c-656d76)",
    textCls: "text-(--c-8b949e)",
    label: value || "unknown",
  };
  return (
    <span
      data-testid={`feature-${name}`}
      data-value={value || ""}
      className={`inline-flex items-center gap-2 text-[13px] ${cfg.textCls}`}
    >
      <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${cfg.dot}`} aria-hidden="true" />
      {t(cfg.label)}
    </span>
  );
}

export function FeatureRows({ features = {} }: { features?: FeatureFlags }) {
  const t = useT();
  const keys = Object.keys(FEATURE_LABELS);
  return (
    <dl className="m-0 divide-y divide-(--c-ov)/[0.06]">
      {keys.map((k) => (
        <div key={k} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
          <dt className="text-[13.5px] text-(--c-c9d1d9)">{t(FEATURE_LABELS[k])}</dt>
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
  const t = useT();
  const v = features?.[featureKey];
  if (v === "live" || !v) return null;
  let tone: BadgeTone = "warn";
  let text = `${t(what)}: ${t("key not set — demo simulation")}`;
  if (v === "unavailable") {
    tone = "bad";
    text = `${t(what)}: ${t("AI box unavailable — fallback in use")}`;
  } else if (v === "browser_simulator") {
    tone = "info";
    text = `${t(what)}: ${t("browser simulator (no SIP trunk)")}`;
  }
  return (
    <Badge tone={tone} data-testid={`sim-${featureKey}`}>
      {text}
    </Badge>
  );
}
