import { useEffect, useRef, useState } from "react";
import { OPD_COLORS, PRIO_OPTIONS, SRC_LABELS } from "../../constants/opd";
import type { CounterIntakeItem, FamilyMember, OpdInfo } from "../../types/api";
import { fmtTime } from "../../utils/format";
import { Badge } from "../common/Badge";
import { Button } from "../common/Button";
import { SvgIcon } from "../common/SvgIcon";
import { StaffAudioPlayer } from "./StaffAudioPlayer";

import { useT } from "../../i18n";
export interface IntakeDraftEdit {
  opd: string;
  prio: boolean;
  reason: string;
  name: string;
  age: string;
}

interface IntakeCardProps {
  item: CounterIntakeItem;
  opds: OpdInfo[];
  linkedMember: FamilyMember | null;
  onConfirm: (item: CounterIntakeItem, edit: IntakeDraftEdit) => Promise<void>;
  onDiscard: (item: CounterIntakeItem) => Promise<void>;
  /** the card voice commands act on */
  selected?: boolean;
  /** voice: "priority senior" / "confirm" for the selected card (seq changes per command) */
  command?: { seq: number; id: number; kind: "priority" | "confirm"; reason?: string } | null;
}

export function IntakeCard({
  item,
  opds,
  linkedMember,
  onConfirm,
  onDiscard,
  selected = false,
  command = null,
}: IntakeCardProps) {
  const t = useT();
  const [edit, setEdit] = useState<IntakeDraftEdit>(() => ({
    opd: item.suggested_opd || "MED",
    prio: Boolean(item.priority_suggestion),
    reason: item.priority_suggestion || "SENIOR_60_PLUS",
    name: item.patient_name || "",
    age: item.patient_age !== null && item.patient_age !== undefined ? String(item.patient_age) : "",
  }));
  const [confirming, setConfirming] = useState(false);

  const flagged = item.audio_highlight || item.needs_review || item.is_red_flag;
  const opdColor = OPD_COLORS[edit.opd]?.color || "#4ca3a8";
  const isPre = item.status === "PRE_BOOKED";
  const isOverridden = Boolean(item.suggested_opd && edit.opd !== item.suggested_opd);
  const willAutoLink = Boolean(linkedMember && item.phone && item.phone === linkedMember.phone);

  const handleConfirmClick = async () => {
    setConfirming(true);
    try {
      await onConfirm(item, edit);
    } finally {
      setConfirming(false);
    }
  };

  const cmdSeq = command?.seq;
  const seen = useRef(command?.seq ?? 0); // never replay a command issued before this card mounted
  useEffect(() => {
    if (!command || command.id !== item.id || command.seq <= seen.current) return;
    seen.current = command.seq;
    if (command.kind === "priority" && command.reason) setEdit((e) => ({ ...e, prio: true, reason: command.reason as string }));
    if (command.kind === "confirm") void handleConfirmClick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmdSeq]);

  return (
    <article
      data-testid={`card-${item.ref_code}`}
      data-selected={selected ? "1" : "0"}
      className={`flex flex-col gap-4 rounded-xl border p-5 transition ${selected ? "ring-2 ring-(--c-4ca3a8)/60 " : ""}${
        flagged
          ? "border-(--c-d8a648)/35 bg-(--c-1b1914)"
          : "border-(--c-ov)/[0.08] bg-(--c-161b22)"
      }`}
    >
      {/* 1. Compact Header Strip */}
      <header className="flex flex-wrap items-center gap-2.5">
        <span className="inline-flex items-center gap-2">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: flagged ? "#d8a648" : opdColor }}
            aria-hidden="true"
          />
          <span className="font-mono text-[17px] font-bold tracking-tight text-(--c-e6edf3) tabular-nums">
            {item.ref_code}
          </span>
        </span>

        <span className="font-mono text-[11px] uppercase tracking-[0.07em] text-(--c-656d76)">
          {t(SRC_LABELS[item.source] || item.source)}
        </span>

        {item.duplicate_warning && (
          <Badge tone="bad" data-testid="dup-badge">
            {t("Possible duplicate today")}
          </Badge>
        )}
        {item.needs_review && (
          <Badge tone="warn">
            {t("Needs review")}
            {item.stt_confidence !== null ? ` · STT ${Math.round(item.stt_confidence * 100)}%` : ""}
          </Badge>
        )}
        {item.is_red_flag && <Badge tone="bad">Red flag ({item.red_flag_source})</Badge>}
        {item.status === "ESCALATED" && (
          <Badge tone="warn">Callback · retries {item.retry_count}</Badge>
        )}
        {item.status === "ESCALATED" && item.phone && (
          <a
            href={`tel:${item.phone}`}
            className="font-mono text-[12.5px] font-medium text-(--c-5bb3b8) no-underline hover:underline"
          >
            Call {item.phone}
          </a>
        )}
        {isPre && item.checkin_cutoff_at && (
          <span className="font-mono text-[12px] text-(--c-8b949e) tabular-nums">
            Lapses {fmtTime(item.checkin_cutoff_at).slice(0, 5)}
          </span>
        )}

        <span className="flex-1" />
        <span className="font-mono text-[12px] text-(--c-656d76) tabular-nums">
          {fmtTime(item.created_at)}
        </span>
      </header>

      {/* 2. Side-by-side Clinical Context (keeps card compact so clerk sees more queue at once!) */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.2fr_1fr]">
        {/* Left: Patient's words + intake answers */}
        <div className="flex flex-col gap-3">
          <div className="border-l-2 border-(--c-4ca3a8) pl-3.5">
            <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-(--c-656d76)">
              {t("Patient said")}
            </div>
            <p className="text-[15px] font-medium leading-[1.65] text-(--c-e6edf3)">
              {item.raw_transcript ? `“${item.raw_transcript}”` : "(No voice/text captured)"}
            </p>
          </div>

          {Array.isArray(item.answers_items) && item.answers_items.length > 0 ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1.5 pl-3.5 text-[12.5px]">
              {item.answers_items.map((a) => (
                <span key={`${t(a.label)}-${a.value}`} className="text-(--c-8b949e)">
                  <span className="text-(--c-656d76)">{t(a.label)}:</span>{" "}
                  <strong className="font-medium text-(--c-c9d1d9)">{a.value}</strong>
                </span>
              ))}
            </div>
          ) : (
            item.answers_text && (
              <div className="pl-3.5 text-[12.5px] text-(--c-8b949e)">Answers: {item.answers_text}</div>
            )
          )}
        </div>

        {/* Right: Structured summary + audio */}
        <div className="flex flex-col gap-2.5 rounded-xl bg-(--c-12171e) p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-(--c-656d76)">
              {t("Structured summary")}
            </span>
            <span className="inline-flex items-center gap-1.5 text-[11.5px] text-(--c-8b949e)">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  item.llm_status === "READY"
                    ? "bg-(--c-46b980)"
                    : item.llm_status === "PENDING"
                      ? "bg-(--c-656d76)"
                      : "bg-(--c-d8a648)"
                }`}
              />
              {item.llm_status === "READY"
                ? "AI Brief"
                : item.llm_status === "PENDING"
                  ? "Drafting…"
                  : "Rule Summary"}
            </span>
          </div>

          <p className="text-[13.5px] leading-relaxed text-(--c-c9d1d9)">
            {item.brief.summary || item.brief.line3_brief}
          </p>

          {Array.isArray(item.brief.flags) && item.brief.flags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {item.brief.flags.map((fl) => (
                <Badge key={fl} tone="warn">
                  {fl}
                </Badge>
              ))}
            </div>
          )}

          {item.audio_available && (
            <StaffAudioPlayer intakeId={item.id} highlight={item.audio_highlight} />
          )}
        </div>
      </div>

      {/* 3. Verification Row (Proportional inputs; Priority reason shown ONLY when Priority is checked!) */}
      <div className="grid grid-cols-1 items-end gap-3 border-t border-(--c-ov)/[0.07] pt-4 sm:grid-cols-[1fr_88px_1.35fr] xl:grid-cols-[1.1fr_84px_1.35fr_auto]">
        <div>
          <label className="mb-1 block text-[11.5px] font-medium text-(--c-8b949e)">{t("Name")}</label>
          <input
            type="text"
            aria-label={t("Name")}
            placeholder={t("Patient name")}
            maxLength={80}
            value={edit.name}
            onChange={(e) => setEdit((prev) => ({ ...prev, name: e.target.value }))}
            className="vaani-input h-9"
          />
        </div>

        <div>
          <label className="mb-1 block text-[11.5px] font-medium text-(--c-8b949e)">{t("Age")}</label>
          <input
            type="number"
            aria-label={t("Age")}
            placeholder={t("Age")}
            min={0}
            max={120}
            value={edit.age}
            onChange={(e) => setEdit((prev) => ({ ...prev, age: e.target.value }))}
            className="vaani-input h-9"
          />
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label className="text-[11.5px] font-medium text-(--c-8b949e)">{t("OPD")}</label>
            {isOverridden && (
              <span className="text-[11px] font-medium text-(--c-e5bc69)">{t("Override")}</span>
            )}
          </div>
          <select
            aria-label={t("OPD")}
            data-testid={`opd-${item.ref_code}`}
            value={edit.opd}
            onChange={(e) => setEdit((prev) => ({ ...prev, opd: e.target.value }))}
            className="vaani-input h-9"
          >
            {opds.map((o) => (
              <option key={o.code} value={o.code}>
                {o.code} — {o.name_en} (Rm {o.room_number})
                {o.code === item.suggested_opd ? " ★" : ""}
                {!o.is_open || o.doctor_status === "CLOSED" ? " [Closed]" : ""}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:col-span-3 xl:col-span-1">
          <label
            className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border px-3 text-[13px] font-medium transition ${
              edit.prio
                ? "border-(--c-d8a648)/40 bg-(--c-d8a648)/12 text-(--c-e5bc69)"
                : "border-(--c-ov)/[0.08] bg-(--c-12171e) text-(--c-8b949e) hover:border-(--c-ov)/[0.16] hover:text-(--c-e6edf3)"
            }`}
          >
            <input
              type="checkbox"
              data-testid={`prio-${item.ref_code}`}
              checked={edit.prio}
              onChange={(e) => setEdit((prev) => ({ ...prev, prio: e.target.checked }))}
              className="h-4 w-4 cursor-pointer accent-(--c-d8a648)"
            />
            <span>{t("Priority")}</span>
          </label>

          {edit.prio && (
            <select
              aria-label={t("Priority reason")}
              value={edit.reason}
              onChange={(e) => setEdit((prev) => ({ ...prev, reason: e.target.value }))}
              className="vaani-input !h-9 !w-auto min-w-[130px]"
            >
              {PRIO_OPTIONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* 4. Action Row — Clear primary dispatch + quiet discard */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            size="default"
            disabled={confirming}
            data-testid={`confirm-${item.ref_code}`}
            onClick={() => void handleConfirmClick()}
            className="h-10 px-4 text-[14px]"
          >
            <SvgIcon name="check" size={16} />
            {isPre ? "Check-In & Issue Token" : "Confirm & Issue Token"}
          </Button>

          {linkedMember && (
            <span className="text-[12.5px] text-(--c-5bb3b8)">
              {willAutoLink
                ? `Will auto-link: ${linkedMember.name}`
                : `Linked ready: ${linkedMember.name} (prompt on confirm)`}
            </span>
          )}
        </div>

        <Button
          variant="ghost"
          size="small"
          data-testid={`discard-${item.ref_code}`}
          onClick={() => void onDiscard(item)}
        >
          Discard
        </Button>
      </div>
    </article>
  );
}
