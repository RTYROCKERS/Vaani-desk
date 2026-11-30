import { useEffect, useRef, useState } from "react";
import { Button } from "../common/Button";
import { useToast } from "../../context/ToastContext";
import { api } from "../../services/api";
import type { PharmacyRecord } from "../../types/api";
import { errText } from "../../utils/format";
import { useT } from "../../i18n";

interface Row {
  medicine_name: string;
  dosage: string;
  frequency: string;
  duration: string;
  quantity: string;
  doctor_notes: string;
}

const blank = (): Row => ({ medicine_name: "", dosage: "", frequency: "", duration: "", quantity: "1", doctor_notes: "" });

/**
 * Prescription editor shared by /doctor (writes it) and /pharmacy (can enter a paper prescription).
 * Saving creates / replaces the PENDING pharmacy order; it locks once dispensing starts.
 */
export function PrescriptionEditor({
  tokenId,
  endpoint,
  record,
  defaultDoctor = "",
  onSaved,
  dictation,
}: {
  tokenId: number;
  endpoint: "doctor" | "pharmacy";
  record: PharmacyRecord | null;
  defaultDoctor?: string;
  onSaved: (r: PharmacyRecord) => void;
  /** voice dictation ("note: after food, twice a day") appended to the last medicine's notes */
  dictation?: { seq: number; text: string } | null;
}) {
  const t = useT();
  const toast = useToast();
  const locked = Boolean(record?.locked);
  const [doctor, setDoctor] = useState(defaultDoctor);
  const [rows, setRows] = useState<Row[]>([blank()]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const items = record?.items || [];
    setRows(
      items.length
        ? items.map((i) => ({
            medicine_name: i.medicine_name,
            dosage: i.dosage,
            frequency: i.frequency,
            duration: i.duration,
            quantity: String(i.prescribed_quantity),
            doctor_notes: i.doctor_notes,
          }))
        : [blank()]
    );
    setDoctor(record?.token.doctor_name || record?.order?.doctor_name || defaultDoctor);
  }, [record, defaultDoctor, tokenId]);

  const seenDictation = useRef(dictation?.seq ?? 0); // a remount never re-appends old dictation
  useEffect(() => {
    if (!dictation?.text || locked || dictation.seq <= seenDictation.current) return;
    seenDictation.current = dictation.seq;
    setRows((rs) => {
      const i = rs.length - 1;
      return rs.map((r, j) => (j === i ? { ...r, doctor_notes: `${r.doctor_notes ? `${r.doctor_notes} ` : ""}${dictation.text}`.slice(0, 500) } : r));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dictation?.seq]);

  const set = (i: number, k: keyof Row, v: string) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  const save = async () => {
    const items = rows
      .filter((r) => r.medicine_name.trim())
      .map((r) => ({
        medicine_name: r.medicine_name.trim(),
        dosage: r.dosage.trim(),
        frequency: r.frequency.trim(),
        duration: r.duration.trim(),
        quantity: Math.max(1, parseInt(r.quantity, 10) || 1),
        doctor_notes: r.doctor_notes.trim(),
      }));
    if (!doctor.trim()) return toast(t("Enter the prescribing doctor's name"), "bad");
    if (!items.length) return toast(t("Add at least one medicine"), "bad");
    setSaving(true);
    try {
      const r = await api<PharmacyRecord>(`/api/${endpoint}/token/${tokenId}/prescription`, {
        method: "PUT",
        json: { doctor_name: doctor.trim(), items },
      });
      onSaved(r);
      toast(t("Prescription saved — sent to the medicine counter"), "ok");
    } catch (e) {
      toast(errText(e), "bad");
    } finally {
      setSaving(false);
    }
  };

  const input = "vaani-input h-9 text-[14px]";
  return (
    <div data-testid="rx-editor" className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-[220px] flex-1 text-[12.5px] text-(--c-8b949e)">
          Doctor
          <input
            data-testid="rx-doctor"
            className={`${input} mt-1`}
            value={doctor}
            disabled={locked}
            maxLength={100}
            placeholder={t("Dr. …")}
            onChange={(e) => setDoctor(e.target.value)}
          />
        </label>
        {record && record.status !== "NONE" && (
          <span className="rounded-full border border-(--c-ov)/[0.1] px-3 py-1 text-[12px] text-(--c-c9d1d9)">
            {record.status === "PENDING" ? "At medicine counter" : record.status.replaceAll("_", " ").toLowerCase()}
          </span>
        )}
      </div>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 rounded-lg border border-(--c-ov)/[0.06] bg-(--c-12171e) p-2.5 sm:grid-cols-[2fr_1fr_1fr_1fr_80px_auto]">
            <input data-testid={`rx-name-${i}`} className={`${input} col-span-2 sm:col-span-1`} placeholder={t("Medicine")} value={r.medicine_name} disabled={locked} maxLength={120} onChange={(e) => set(i, "medicine_name", e.target.value)} />
            <input className={input} placeholder={t("Dose (1 tab)")} value={r.dosage} disabled={locked} maxLength={80} onChange={(e) => set(i, "dosage", e.target.value)} />
            <input className={input} placeholder={t("How often (TDS)")} value={r.frequency} disabled={locked} maxLength={80} onChange={(e) => set(i, "frequency", e.target.value)} />
            <input className={input} placeholder={t("Days (5 days)")} value={r.duration} disabled={locked} maxLength={80} onChange={(e) => set(i, "duration", e.target.value)} />
            <input data-testid={`rx-qty-${i}`} className={input} type="number" min={1} placeholder={t("Qty")} value={r.quantity} disabled={locked} onChange={(e) => set(i, "quantity", e.target.value)} />
            {!locked && (
              <button
                type="button"
                aria-label={t("Remove medicine")}
                className="cursor-pointer rounded-md border border-(--c-ov)/[0.08] bg-transparent px-2 text-(--c-8b949e) hover:text-(--c-e05d5d)"
                onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, j) => j !== i) : [blank()]))}
              >
                ✕
              </button>
            )}
            <input className={`${input} col-span-2 sm:col-span-6`} placeholder={t("Notes (after food…)")} value={r.doctor_notes} disabled={locked} maxLength={500} onChange={(e) => set(i, "doctor_notes", e.target.value)} />
          </div>
        ))}
      </div>
      {!locked ? (
        <div className="flex flex-wrap justify-between gap-2">
          <Button size="small" onClick={() => setRows((rs) => [...rs, blank()])}>
            + Add medicine
          </Button>
          <Button variant="primary" size="small" data-testid="rx-save" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save prescription"}
          </Button>
        </div>
      ) : (
        <p className="text-[12.5px] text-(--c-8b949e)">{t("Locked — the medicine counter has started dispensing.")}</p>
      )}
    </div>
  );
}
