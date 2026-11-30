import React, { useState } from "react";
import { PRIO_OPTIONS } from "../../constants/opd";
import { useToast } from "../../context/ToastContext";
import { api } from "../../services/api";
import type { BackfillResponse, OpdInfo } from "../../types/api";
import { errText } from "../../utils/format";
import { Button } from "../common/Button";
import { Modal } from "../common/Modal";
import { useT } from "../../i18n";

interface PaperBackfillModalProps {
  open: boolean;
  opds: OpdInfo[];
  onClose: () => void;
  onSuccess: () => void;
}

export function PaperBackfillModal({ open, opds, onClose, onSuccess }: PaperBackfillModalProps) {
  const t = useT();
  const toast = useToast();
  const [opdCode, setOpdCode] = useState(opds[0]?.code || "MED");
  const [paperToken, setPaperToken] = useState("");
  const [patientName, setPatientName] = useState("");
  const [patientAge, setPatientAge] = useState("");
  const [phone, setPhone] = useState("");
  const [complaint, setComplaint] = useState("");
  const [priorityReason, setPriorityReason] = useState("");
  const [formErr, setFormErr] = useState("");
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!patientName.trim()) {
      setFormErr("Patient name is required.");
      return;
    }
    if (patientAge.trim()) {
      const a = parseInt(patientAge.trim(), 10);
      if (!Number.isFinite(a) || a < 0 || a > 120) {
        setFormErr("Age must be between 0 and 120.");
        return;
      }
    }
    setFormErr("");
    setSaving(true);
    const body: Record<string, unknown> = {
      opd_code: opdCode || opds[0]?.code || "MED",
      patient_name: patientName.trim(),
      complaint: complaint.trim() || "",
    };
    if (paperToken) body.paper_token_number = parseInt(paperToken, 10);
    if (patientAge) body.patient_age = parseInt(patientAge, 10);
    if (phone.trim()) body.phone = phone.trim();
    if (priorityReason) body.priority_reason = priorityReason;

    try {
      const r = await api<BackfillResponse>("/api/counter/backfill", { method: "POST", json: body });
      setPaperToken("");
      setPatientName("");
      setPatientAge("");
      setPhone("");
      setComplaint("");
      setPriorityReason("");
      onClose();
      if (r.emergency) {
        toast(`CASUALTY: ${r.message}`, "bad");
      } else {
        toast(`Backfilled ${r.ref_code} → Token ${r.token_number} · Room ${r.room_number}${r.doctor_name ? ` · ${r.doctor_name}` : ""}`, "ok");
      }
      onSuccess();
    } catch (e) {
      toast(errText(e), "bad");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={t("Manual paper backfill")} onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate data-testid="backfill-form" className="flex flex-col gap-4">
        <p className="text-[13px] text-(--c-8b949e)">
          Enter paper tokens issued during a power or server outage (source = MANUAL).
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
          <div>
            <label className="mb-1.5 block text-[12.5px] font-medium text-(--c-8b949e)">{t("OPD")}</label>
            <select
              name="opd_code"
              value={opdCode || opds[0]?.code || "MED"}
              onChange={(e) => setOpdCode(e.target.value)}
              className="vaani-input h-9"
            >
              {opds.map((o) => (
                <option key={o.code} value={o.code}>
                  {o.code} — {o.name_en}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-[12.5px] font-medium text-(--c-8b949e)">
              {t("Paper token #")}
            </label>
            <input
              name="paper_token_number"
              type="number"
              min={1}
              value={paperToken}
              onChange={(e) => setPaperToken(e.target.value)}
              className="vaani-input h-9"
            />
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-[12.5px] font-medium text-(--c-8b949e)">
            Patient name <span className="text-(--c-e05d5d)">*</span>
          </label>
          <input
            name="patient_name"
            type="text"
            required
            maxLength={80}
            value={patientName}
            onChange={(e) => {
              setPatientName(e.target.value);
              if (formErr) setFormErr("");
            }}
            className="vaani-input h-9"
          />
        </div>

        <div className="grid grid-cols-[110px_1fr] gap-3">
          <div>
            <label className="mb-1.5 block text-[12.5px] font-medium text-(--c-8b949e)">{t("Age")}</label>
            <input
              name="patient_age"
              type="number"
              min={0}
              max={120}
              value={patientAge}
              onChange={(e) => {
                setPatientAge(e.target.value);
                if (formErr) setFormErr("");
              }}
              className="vaani-input h-9"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12.5px] font-medium text-(--c-8b949e)">{t("Phone")}</label>
            <input
              name="phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="vaani-input h-9"
            />
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-[12.5px] font-medium text-(--c-8b949e)">
            {t("Complaint (as written on paper)")}
          </label>
          <textarea
            name="complaint"
            maxLength={1000}
            value={complaint}
            onChange={(e) => setComplaint(e.target.value)}
            className="vaani-input min-h-[82px] resize-y"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[12.5px] font-medium text-(--c-8b949e)">{t("Priority")}</label>
          <select
            name="priority_reason"
            value={priorityReason}
            onChange={(e) => setPriorityReason(e.target.value)}
            className="vaani-input h-9"
          >
            <option value="">{t("Auto (age ≥ 60)")}</option>
            <option value="NONE">{t("None")}</option>
            {PRIO_OPTIONS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>

        {formErr && (
          <p className="rounded-lg border border-(--c-e05d5d)/30 bg-(--c-e05d5d)/10 px-3 py-2 text-[13px] text-(--c-f09090)">
            {formErr}
          </p>
        )}

        <div className="flex justify-end pt-1">
          <Button type="submit" variant="primary" size="big" disabled={saving} className="min-w-[160px]">
            {saving ? "Saving…" : "Save backfill"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
