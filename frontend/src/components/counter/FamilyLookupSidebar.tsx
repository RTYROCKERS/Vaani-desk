import React, { useState } from "react";
import { api } from "../../services/api";
import type { FamilyLookupResponse, FamilyMember } from "../../types/api";
import { errText } from "../../utils/format";
import { Button } from "../common/Button";
import { OpdDot } from "../common/OpdDot";

import { useT } from "../../i18n";
interface FamilyLookupSidebarProps {
  linked: FamilyMember | null;
  onSelectLinked: (member: FamilyMember | null) => void;
}

export function FamilyLookupSidebar({ linked, onSelectLinked }: FamilyLookupSidebarProps) {
  const t = useT();
  const [phone, setPhone] = useState("");
  const [result, setResult] = useState<FamilyLookupResponse | null>(null);
  const [error, setError] = useState("");
  const [searching, setSearching] = useState(false);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  const handleSearch = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10) {
      setError("Enter a valid 10-digit mobile number.");
      setResult(null);
      return;
    }
    setError("");
    setResult(null);
    setSearching(true);
    try {
      const r = await api<FamilyLookupResponse>(
        `/api/counter/lookup?phone=${encodeURIComponent(phone)}`
      );
      setResult(r);
    } catch (e) {
      setError(errText(e));
    } finally {
      setSearching(false);
    }
  };

  return (
    <aside className="flex flex-col gap-4 rounded-xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-[15px] font-semibold text-(--c-e6edf3)">{t("Family phone lookup")}</h2>
        <p className="text-[13px] leading-relaxed text-(--c-8b949e)">
          {t("Counter-only. Shared household numbers — select the right family member before confirming.")}
        </p>
      </div>

      <form onSubmit={handleSearch} noValidate className="flex items-center gap-2">
        <input
          type="tel"
          placeholder={t("10-digit mobile")}
          data-testid="lookup-phone"
          value={phone}
          onChange={(e) => {
            setPhone(e.target.value);
            if (error) setError("");
          }}
          className="vaani-input h-9 flex-1"
        />
        <Button type="submit" size="default" disabled={searching}>
          {searching ? "…" : "Search"}
        </Button>
      </form>

      {linked && (
        <div className="flex items-start justify-between gap-2.5 rounded-lg border border-(--c-4ca3a8)/30 bg-(--c-4ca3a8)/[0.08] px-3.5 py-2.5 text-[13px] text-(--c-c9d1d9)">
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold text-(--c-e6edf3)">
              Linked: {linked.name}
              {linked.age !== null ? ` (${linked.age})` : ""}
            </span>
            <span className="font-mono text-[12px] text-(--c-8b949e)">{linked.phone || ""}</span>
          </div>
          <button
            type="button"
            onClick={() => onSelectLinked(null)}
            className="cursor-pointer border-0 bg-transparent p-0 text-[12.5px] font-medium text-(--c-5bb3b8) hover:underline"
          >
            Unlink
          </button>
        </div>
      )}

      <div data-testid="lookup-results" className="divide-y divide-(--c-ov)/[0.06]">
        {error && (
          <p className="rounded-lg border border-(--c-e05d5d)/30 bg-(--c-e05d5d)/10 px-3 py-2 text-[13px] text-(--c-f09090)">
            {error}
          </p>
        )}
        {result && result.family.length === 0 && (
          <p className="py-2 text-[13px] text-(--c-656d76)">{t("No family members registered on this phone.")}</p>
        )}
        {result &&
          result.family.map((m) => {
            const isLinked = linked?.patient_id === m.patient_id;
            return (
              <div key={m.patient_id} className="py-3 first:pt-1 last:pb-0">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-medium text-(--c-e6edf3)">
                      {m.name}
                      {m.age !== null ? `, ${m.age}` : ""}
                      {m.gender ? ` (${m.gender})` : ""}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setExpanded((prev) => ({ ...prev, [m.patient_id]: !prev[m.patient_id] }))
                      }
                      className="mt-0.5 cursor-pointer border-0 bg-transparent p-0 text-[12px] text-(--c-8b949e) hover:text-(--c-e6edf3)"
                    >
                      {expanded[m.patient_id] ? "Hide" : "Show"} visits ({m.visits.length})
                    </button>
                  </div>
                  <Button
                    variant={isLinked ? "ok" : "default"}
                    size="small"
                    onClick={() =>
                      onSelectLinked(isLinked ? null : { ...m, phone: result.phone })
                    }
                  >
                    {isLinked ? "Linked ✓" : "Link"}
                  </Button>
                </div>
                {expanded[m.patient_id] && (
                  <div className="mt-2.5 flex flex-col gap-1.5 text-[12.5px]">
                    {m.visits.length > 0 ? (
                      m.visits.map((v, vi) => (
                        <div
                          key={vi}
                          className="flex flex-wrap items-center gap-2 rounded-md bg-(--c-12171e) px-2.5 py-1.5"
                        >
                          <OpdDot code={v.opd} />
                          <strong className="text-(--c-c9d1d9)">{v.opd}</strong>
                          <span className="font-mono text-[11.5px] text-(--c-656d76) tabular-nums">
                            {v.date}
                          </span>
                          <span className="min-w-0 flex-1 text-(--c-8b949e)">{v.summary || "—"}</span>
                        </div>
                      ))
                    ) : (
                      <p className="text-[12.5px] text-(--c-656d76)">{t("No past visits recorded.")}</p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </aside>
  );
}
