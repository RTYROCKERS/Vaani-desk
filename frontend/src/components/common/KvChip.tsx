export function KvChip({
  label,
  value,
  tone = "",
}: {
  label: string;
  value: string;
  tone?: "" | "warn" | "info";
}) {
  const boxCls =
    tone === "warn"
      ? "bg-[#d8a648]/[0.08] border-[#d8a648]/25"
      : tone === "info"
        ? "bg-[#7ea9d1]/[0.08] border-[#7ea9d1]/20"
        : "bg-[#12171e] border-white/[0.07]";

  const valCls = tone === "warn" ? "text-[#e5bc69]" : "text-[#e6edf3]";

  return (
    <div className={`inline-flex min-w-[100px] flex-col gap-0.5 rounded-lg border px-3 py-1.5 ${boxCls}`}>
      <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#656d76]">
        {label}
      </span>
      <span className={`text-[13.5px] font-medium leading-snug ${valCls}`}>{value}</span>
    </div>
  );
}
