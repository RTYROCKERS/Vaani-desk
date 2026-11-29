import { OPD_COLORS } from "../../constants/opd";

export function OpdDot({ code }: { code: string }) {
  const color = OPD_COLORS[code]?.color || "#4ca3a8";
  return (
    <span
      aria-hidden="true"
      className="inline-block h-[9px] w-[9px] shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  );
}
