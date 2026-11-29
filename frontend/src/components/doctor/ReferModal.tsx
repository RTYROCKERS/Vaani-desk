import React, { useEffect, useState } from "react";
import { useToast } from "../../context/ToastContext";
import { api } from "../../services/api";
import type { DoctorActivePatient, OpdInfo, ReferResponse } from "../../types/api";
import { errText } from "../../utils/format";
import { Button } from "../common/Button";
import { Modal } from "../common/Modal";
import { useT } from "../../i18n";

interface ReferModalProps {
  open: boolean;
  activePatient: DoctorActivePatient | null;
  currentOpd: string;
  opds: OpdInfo[];
  nextStopOptions: Record<string, string>;
  onClose: () => void;
  onSuccess: () => void;
}

export function ReferModal({
  open,
  activePatient,
  currentOpd,
  opds,
  nextStopOptions,
  onClose,
  onSuccess,
}: ReferModalProps) {
  const t = useT();
  const toast = useToast();
  const [targetOpd, setTargetOpd] = useState("");
  const [note, setNote] = useState("");
  const [selectedStops, setSelectedStops] = useState<string[]>([]);
  const [formErr, setFormErr] = useState("");
  const [saving, setSaving] = useState(false);

  // Reset form cleanly whenever opened for a patient
  useEffect(() => {
    if (open) {
      setTargetOpd("");
      setNote("");
      setSelectedStops([]);
      setFormErr("");
    }
  }, [open, activePatient?.token_id]);

  if (!open || !activePatient) return null;

  const toggleStop = (code: string) => {
    setFormErr("");
    setSelectedStops((prev) =>
      prev.includes(code) ? prev.filter((x) => x !== code) : [...prev, code]
    );
  };

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!targetOpd && !selectedStops.length) {
      setFormErr("Select a cross-OPD referral or at least one next stop (Lab / X-Ray / Pharmacy).");
      return;
    }
    setFormErr("");
    setSaving(true);
    try {
      const r = await api<ReferResponse>(`/api/doctor/token/${activePatient.token_id}/refer`, {
        method: "POST",
        json: {
          target_opd: targetOpd || null,
          note: note.trim() || null,
          next_stops: selectedStops,
        },
      });
      onClose();
      if (r.referral) {
        toast(
          r.referral.next_day
            ? `${r.referral.token.opd_code} closed — next-day priority booked`
            : `Linked token ${r.referral.token.token_number} in ${r.referral.token.opd_code}`,
          "ok"
        );
      } else {
        toast(t("Next stop added"), "ok");
      }
      onSuccess();
    } catch (e) {
      toast(errText(e), "bad");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`Refer / Next Stop — Token ${activePatient.token_number}`} onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
        {/* Section 1: Cross-OPD Referral */}
        <div className="flex flex-col gap-3">
          <div className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-(--c-656d76)">
            {t("Cross-OPD Referral (linked token, zero re-registration)")}
          </div>

          <div>
            <label className="mb-1.5 block text-[13px] font-medium text-(--c-c9d1d9)">{t("Target OPD")}</label>
            <select
              name="target"
              data-testid="refer-target"
              value={targetOpd}
              onChange={(e) => {
                setTargetOpd(e.target.value);
                if (formErr) setFormErr("");
              }}
              className="vaani-input h-10"
            >
              <option value="">{t("— No cross-OPD referral —")}</option>
              {opds
                .filter((o) => o.code !== currentOpd)
                .map((o) => (
                  <option key={o.code} value={o.code}>
                    {o.code} — {o.name_en}
                    {o.is_open && o.doctor_status !== "CLOSED" ? "" : " (closed → next-day priority)"}
                  </option>
                ))}
            </select>
          </div>

          {targetOpd && (
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-(--c-c9d1d9)">
                1-line clinical note <span className="font-normal text-(--c-656d76)">{t("(optional)")}</span>
              </label>
              <input
                type="text"
                maxLength={200}
                placeholder={t("e.g. Knee X-ray review")}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="vaani-input h-10"
              />
            </div>
          )}
        </div>

        {/* Section 2: Lab / X-Ray / Pharmacy Next Stops */}
        <div className="flex flex-col gap-2.5 border-t border-(--c-ov)/[0.07] pt-4">
          <div className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-(--c-656d76)">
            {t("Lab / Pharmacy Next Stop (tracker instruction only)")}
          </div>
          <div className="flex flex-col gap-2">
            {Object.entries(nextStopOptions).map(([code, label]) => {
              const checked = selectedStops.includes(code);
              return (
                <label
                  key={code}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-[14px] transition ${
                    checked
                      ? "border-(--c-4ca3a8) bg-(--c-4ca3a8)/12 text-(--c-e6edf3)"
                      : "border-(--c-ov)/[0.07] bg-(--c-12171e) text-(--c-c9d1d9) hover:border-(--c-ov)/[0.15]"
                  }`}
                >
                  <input
                    type="checkbox"
                    value={code}
                    data-testid={`stop-${code}`}
                    checked={checked}
                    onChange={() => toggleStop(code)}
                    className="h-4 w-4 cursor-pointer accent-(--c-4ca3a8)"
                  />
                  <span>{label}</span>
                </label>
              );
            })}
          </div>
        </div>

        {formErr && (
          <p className="rounded-lg border border-(--c-d8a648)/35 bg-(--c-d8a648)/10 px-3.5 py-2.5 text-[13px] text-(--c-f0ca78)">
            {formErr}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--c-ov)/[0.07] pt-4">
          <span className="text-[12px] text-(--c-656d76)">{t("Loop guard: max depth 2")}</span>
          <Button
            type="submit"
            variant="primary"
            size="big"
            disabled={saving}
            data-testid="refer-submit"
            className="min-w-[180px]"
          >
            {saving ? "Saving…" : "Save referral / next stop"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
