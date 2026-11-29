import { OPD_COLORS, PRIO_OPTIONS } from "../../constants/opd";
import type { ConfirmTokenResponse } from "../../types/api";
import { Badge } from "../common/Badge";
import { Button } from "../common/Button";
import { Modal } from "../common/Modal";
import { SvgIcon } from "../common/SvgIcon";

interface TokenSlipModalProps {
  data: { result: ConfirmTokenResponse; refCode: string } | null;
  onClose: () => void;
}

export function TokenSlipModal({ data, onClose }: TokenSlipModalProps) {
  if (!data) return null;
  const { result: r, refCode } = data;
  const col = OPD_COLORS[r.opd_code]?.color || "#4ca3a8";
  const prioLabel = PRIO_OPTIONS.find(([v]) => v === r.priority_reason)?.[1] || r.priority_reason;

  return (
    <Modal title="Token slip" onClose={onClose}>
      <div data-testid="slip" className="print-area flex flex-col items-center gap-4 px-1 py-1 text-center">
        <div className="h-1 w-full rounded-full" style={{ backgroundColor: col }} />
        <div className="text-[13px] text-[#8b949e]">SRN Aspatal OPD · {refCode}</div>
        <div
          data-testid="slip-token"
          style={{ color: col }}
          className="text-[4.5rem] font-bold leading-none tabular-nums"
        >
          {r.token_number}
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="text-[20px] font-semibold leading-snug text-[#e6edf3]">{r.opd_name_hi}</div>
          <div className="text-[14.5px] text-[#8b949e]">{r.opd_name_en}</div>
          <div className="mt-1 text-[15.5px] font-medium text-[#c9d1d9]">
            कमरा / Room {r.room_number} — {r.wayfinding_hi}
          </div>
        </div>
        {r.priority_reason && r.priority_reason !== "NONE" && (
          <Badge tone="warn">Priority: {prioLabel}</Badge>
        )}
        <img
          src={r.qr_svg}
          alt="Tracker QR"
          className="block h-[180px] w-[180px] rounded-xl bg-white p-2.5"
        />
        <a
          href={r.track_slug ? `/track/${r.track_slug}` : r.track_url}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all font-mono text-[12px] text-[#5bb3b8] hover:underline"
        >
          {r.track_url}
        </a>
        <div className="text-[12px] text-[#656d76]">
          Issued in {r.issue_latency_ms} ms · brief {String(r.llm_status).toLowerCase()} · no time estimates
        </div>
        <div className="no-print flex justify-center pt-1">
          <Button variant="primary" size="big" onClick={() => window.print()}>
            <SvgIcon name="printer" size={17} /> Print slip
          </Button>
        </div>
      </div>
    </Modal>
  );
}
