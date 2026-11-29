import { useT } from "../../i18n";

export function BarBreakdownTable({
  data,
  labelMap = {},
}: {
  data: Record<string, number>;
  labelMap?: Record<string, string>;
}) {
  const t = useT();
  const entries = Object.entries(data);
  if (!entries.length) {
    return <p className="m-0 py-2 text-[13px] text-(--c-656d76)">{t("None recorded today.")}</p>;
  }
  const total = entries.reduce((a, [, v]) => a + v, 0) || 1;
  return (
    <div className="divide-y divide-(--c-ov)/[0.05]">
      {entries.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[150px_1fr_76px] items-center gap-3 py-2.5 text-[13.5px]">
          <span className="truncate font-medium text-(--c-c9d1d9)">{t(labelMap[k] || k)}</span>
          <div className="flex h-2 overflow-hidden rounded-full bg-(--c-ov)/[0.06]">
            <span className="block h-full rounded-full bg-(--c-5b9ad1)" style={{ width: `${(v / total) * 100}%` }} />
          </div>
          <span className="text-right font-mono text-[12.5px] text-(--c-8b949e) tabular-nums">
            {v} ({Math.round((v / total) * 100)}%)
          </span>
        </div>
      ))}
    </div>
  );
}
