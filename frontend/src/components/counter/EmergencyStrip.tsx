import { SRC_LABELS } from "../../constants/opd";
import type { CounterIntakeItem } from "../../types/api";
import { fmtTime } from "../../utils/format";
import { SvgIcon } from "../common/SvgIcon";
import { StaffAudioPlayer } from "./StaffAudioPlayer";

interface EmergencyStripProps {
  emergencies: CounterIntakeItem[];
  onAck: (item: CounterIntakeItem) => void;
}

export function EmergencyStrip({ emergencies, onAck }: EmergencyStripProps) {
  return (
    <div
      id="emergencies"
      role="alert"
      data-testid="emergency-strip"
      hidden={!emergencies.length}
      className={`no-print sticky top-12 z-25 border-b border-[#e5bc69]/40 bg-[#871919] px-4 py-2.5 text-white shadow-[0_8px_24px_rgba(0,0,0,0.45)] sm:px-6 ${
        emergencies.length ? "animate-flash" : ""
      }`}
    >
      <div className="mx-auto max-w-[1320px] divide-y divide-white/15">
        {emergencies.map((it) => (
          <div
            key={it.id}
            data-testid={`emg-${it.ref_code}`}
            className="flex flex-wrap items-center gap-3 py-1.5"
          >
            <SvgIcon name="alert" size={18} />
            <strong className="text-[14.5px] font-semibold tracking-tight">
              CASUALTY ALERT {it.ref_code}
            </strong>
            <span className="font-mono text-[12px] uppercase text-white/80">
              {SRC_LABELS[it.source] || it.source}
            </span>
            {(it.red_flag_triggers.length ? it.red_flag_triggers : ["Red Flag"]).map((t) => (
              <span
                key={t}
                className="rounded-md bg-[#ffe066] px-2 py-0.5 text-[12px] font-bold text-[#3d0000]"
              >
                {t}
              </span>
            ))}
            <span className="font-mono text-[12px] text-white/80 tabular-nums">
              {fmtTime(it.created_at)}
            </span>
            {it.phone && (
              <span className="font-mono text-[12.5px] text-white/90">Caller: {it.phone}</span>
            )}
            {it.audio_available && <StaffAudioPlayer intakeId={it.id} compact />}
            <span className="flex-1" />
            <button
              type="button"
              data-testid={`ack-${it.ref_code}`}
              onClick={() => onAck(it)}
              className="inline-flex h-8 cursor-pointer items-center justify-center rounded-lg border-0 bg-white px-3 text-[13px] font-semibold text-[#7a1414] transition hover:bg-[#f6e8e8]"
            >
              Acknowledge / Escorted to Casualty
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
