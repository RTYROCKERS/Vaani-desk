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
      ? "bg-(--c-d8a648)/[0.08] border-(--c-d8a648)/25"
      : tone === "info"
        ? "bg-(--c-7ea9d1)/[0.08] border-(--c-7ea9d1)/20"
        : "bg-(--c-12171e) border-(--c-ov)/[0.07]";

  const valCls = tone === "warn" ? "text-(--c-e5bc69)" : "text-(--c-e6edf3)";

  return (
    <div className={`inline-flex min-w-[100px] flex-col gap-0.5 rounded-lg border px-3 py-1.5 ${boxCls}`}>
      <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-(--c-656d76)">
        {label}
      </span>
      <span className={`text-[13.5px] font-medium leading-snug ${valCls}`}>{value}</span>
    </div>
  );
}
