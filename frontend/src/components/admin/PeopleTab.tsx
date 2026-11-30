import React, { useCallback, useEffect, useState } from "react";
import { useToast } from "../../context/ToastContext";
import { useT } from "../../i18n";
import { api, loadConfig } from "../../services/api";
import type { Desk, OpdInfo, User, UserRole } from "../../types/api";
import { errText } from "../../utils/format";
import { ROLE_LABEL } from "../../utils/roles";
import { Button } from "../common/Button";

const ROLES: UserRole[] = ["DOCTOR", "STAFF", "ADMIN", "CLIENT"];
const DESKS: Array<{ code: Desk; label: string }> = [
  { code: "COUNTER", label: "Counter" },
  { code: "PHARMACY", label: "Pharmacy" },
  { code: "EMERGENCY", label: "Emergency desk" },
];

interface Draft {
  role: UserRole;
  name: string;
  phone: string;
  password: string;
  opd_code: string;
  room_number: string;
  duty_status: "IN_OPD" | "ON_BREAK" | "CLOSED";
  desks: Desk[];
  on_call: boolean;
}

const EMPTY: Draft = { role: "DOCTOR", name: "", phone: "", password: "", opd_code: "MED", room_number: "11", duty_status: "IN_OPD", desks: [], on_call: false };

/** Admin → People: create doctors / staff / admins, set desks, department, on-call, reset password, deactivate. */
export function PeopleTab() {
  const t = useT();
  const toast = useToast();
  const [users, setUsers] = useState<User[]>([]);
  const [opds, setOpds] = useState<OpdInfo[]>([]);
  const [filter, setFilter] = useState<UserRole | "ALL">("ALL");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState<Partial<Draft> & { active?: boolean }>({});

  const load = useCallback(async () => {
    try {
      setUsers(await api<User[]>("/api/admin/users"));
    } catch (e) {
      toast(errText(e), "bad");
    }
  }, [toast]);

  useEffect(() => {
    void load();
    loadConfig().then((c) => setOpds(c.opds || [])).catch(() => {});
  }, [load]);

  const create = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!draft) return;
    try {
      const u = await api<User>("/api/admin/users", {
        method: "POST",
        json: {
          role: draft.role,
          name: draft.name.trim(),
          password: draft.password,
          phone: draft.phone.trim() || null,
          opd_code: draft.role === "DOCTOR" ? draft.opd_code : null,
          room_number: draft.role === "DOCTOR" ? draft.room_number.trim() : null,
          duty_status: draft.role === "DOCTOR" ? draft.duty_status : "IN_OPD",
          desks: draft.role === "STAFF" ? draft.desks : [],
          on_call: draft.role === "DOCTOR" && draft.on_call,
        },
      });
      toast(t("Created {code} · {name}", { code: u.user_code, name: u.name }), "ok");
      setDraft(null);
      void load();
    } catch (e) {
      toast(errText(e), "bad");
    }
  };

  const save = async (code: string, changes: Record<string, unknown>) => {
    try {
      await api(`/api/admin/users/${code}`, { method: "PATCH", json: changes });
      toast(t("Saved"), "ok");
      setEditing(null);
      setEdit({});
      void load();
    } catch (e) {
      toast(errText(e), "bad");
    }
  };

  const shown = users.filter((u) => filter === "ALL" || u.role === filter);
  const deskToggle = (list: Desk[], d: Desk) => (list.includes(d) ? list.filter((x) => x !== d) : [...list, d]);

  return (
    <section data-testid="people-tab" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {(["ALL", ...ROLES] as const).map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={filter === r}
            onClick={() => setFilter(r)}
            className={`h-9 cursor-pointer rounded-full border px-3.5 text-[13px] font-medium ${
              filter === r
                ? "border-(--c-4ca3a8) bg-(--c-4ca3a8)/15 text-(--c-e6edf3)"
                : "border-(--c-ov)/[0.1] bg-transparent text-(--c-8b949e)"
            }`}
          >
            {r === "ALL" ? t("Everyone") : t(ROLE_LABEL[r])}
          </button>
        ))}
        <div className="flex-1" />
        <Button variant="primary" data-testid="people-add" onClick={() => setDraft(draft ? null : { ...EMPTY })}>
          + {t("Add person")}
        </Button>
      </div>

      {draft && (
        <form
          onSubmit={create}
          data-testid="people-form"
          className="grid grid-cols-1 gap-3 rounded-xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          <label className="flex flex-col gap-1 text-[13px] text-(--c-8b949e)">
            {t("Role")}
            <select
              data-testid="people-role"
              value={draft.role}
              onChange={(e) => setDraft({ ...draft, role: e.target.value as UserRole })}
              className="vaani-input h-10"
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(ROLE_LABEL[r])}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[13px] text-(--c-8b949e)">
            {t("Name")}
            <input data-testid="people-name" className="vaani-input h-10" maxLength={80} value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-[13px] text-(--c-8b949e)">
            {t("Mobile number")} {draft.role !== "CLIENT" && <span className="text-(--c-656d76)">{t("(optional)")}</span>}
            <input data-testid="people-phone" className="vaani-input h-10" type="tel" value={draft.phone}
              onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-[13px] text-(--c-8b949e)">
            {t("Password")} <span className="text-(--c-656d76)">{draft.role === "CLIENT" ? t("6+ characters") : t("8+ characters")}</span>
            <input data-testid="people-password" className="vaani-input h-10" type="password" autoComplete="new-password"
              value={draft.password} onChange={(e) => setDraft({ ...draft, password: e.target.value })} />
          </label>
          {draft.role === "DOCTOR" && (
            <>
              <label className="flex flex-col gap-1 text-[13px] text-(--c-8b949e)">
                {t("Department")}
                <select data-testid="people-opd" className="vaani-input h-10" value={draft.opd_code}
                  onChange={(e) => setDraft({ ...draft, opd_code: e.target.value,
                    room_number: opds.find((o) => o.code === e.target.value)?.room_number || draft.room_number })}>
                  {opds.map((o) => (
                    <option key={o.code} value={o.code}>
                      {o.code} — {t(o.name_en)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[13px] text-(--c-8b949e)">{t("Cabin / room number")}
                <input required className="vaani-input h-10" maxLength={20} value={draft.room_number}
                  onChange={(e) => setDraft({ ...draft, room_number: e.target.value })} />
              </label>
              <label className="flex items-center gap-2 self-end text-[14px] text-(--c-c9d1d9)">
                <input type="checkbox" checked={draft.on_call} onChange={(e) => setDraft({ ...draft, on_call: e.target.checked })} />
                {t("On call for emergencies")}
              </label>
              <label className="flex flex-col gap-1 text-[13px] text-(--c-8b949e)">{t("Duty status")}
                <select className="vaani-input h-10" value={draft.duty_status}
                  onChange={(e) => setDraft({ ...draft, duty_status: e.target.value as Draft["duty_status"] })}>
                  <option value="IN_OPD">{t("IN_OPD")}</option><option value="ON_BREAK">{t("ON_BREAK")}</option><option value="CLOSED">{t("CLOSED")}</option>
                </select>
              </label>
            </>
          )}
          {draft.role === "STAFF" && (
            <fieldset className="flex flex-wrap items-center gap-3 text-[14px] text-(--c-c9d1d9)">
              <legend className="mb-1 text-[13px] text-(--c-8b949e)">{t("Desks")}</legend>
              {DESKS.map((d) => (
                <label key={d.code} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    data-testid={`people-desk-${d.code}`}
                    checked={draft.desks.includes(d.code)}
                    onChange={() => setDraft({ ...draft, desks: deskToggle(draft.desks, d.code) })}
                  />
                  {t(d.label)}
                </label>
              ))}
            </fieldset>
          )}
          <div className="flex items-end justify-end gap-2 sm:col-span-2 lg:col-span-3">
            <Button variant="ghost" onClick={() => setDraft(null)}>
              {t("Cancel")}
            </Button>
            <Button variant="primary" type="submit" data-testid="people-create">
              {t("Create account")}
            </Button>
          </div>
        </form>
      )}

      {shown.length === 0 && (
        <p className="rounded-xl border border-dashed border-(--c-ov)/[0.14] px-4 py-6 text-center text-[14px] text-(--c-8b949e)">
          {t("Nobody here yet. Tap “Add person” to create an account.")}
        </p>
      )}

      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {shown.map((u) => (
          <li
            key={u.user_code}
            data-testid={`person-${u.user_code}`}
            className={`rounded-xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-3.5 ${u.active ? "" : "opacity-60"}`}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span dir="ltr" className="font-mono text-[14px] font-semibold text-(--c-e6edf3)">{u.user_code}</span>
              <span className="text-[15px] text-(--c-e6edf3)">{u.name}</span>
              {u.is_bot && (
                <span className="rounded-full border border-(--c-d8a648)/30 px-2 text-[11.5px] text-(--c-e5bc69)">{t("demo bot")}</span>
              )}
              <span className="text-[13px] text-(--c-8b949e)">
                {t(ROLE_LABEL[u.role])}
                {u.opd_code ? ` · ${u.opd_code}` : ""}
                {u.role === "DOCTOR" && u.room_number ? ` · Room ${u.room_number} · ${u.duty_status.replace("_", " ")}` : ""}
                {u.desks.length ? ` · ${u.desks.map((d) => t(DESKS.find((x) => x.code === d)?.label || d)).join(", ")}` : ""}
                {u.on_call ? ` · ${t("on call")}` : ""}
                {!u.active ? ` · ${t("deactivated")}` : ""}
              </span>
              <div className="flex-1" />
              <Button
                size="small"
                variant="ghost"
                data-testid={`person-edit-${u.user_code}`}
                onClick={() => {
                  setEditing(editing === u.user_code ? null : u.user_code);
                  setEdit({ name: u.name, phone: u.phone || "", opd_code: u.opd_code || "MED", room_number: u.room_number || "", duty_status: u.duty_status, desks: u.desks, on_call: u.on_call });
                }}
              >
                {t("Edit")}
              </Button>
            </div>
            {editing === u.user_code && (
              <div className="mt-3 grid grid-cols-1 gap-3 border-t border-(--c-ov)/[0.07] pt-3 sm:grid-cols-2 lg:grid-cols-3">
                <input aria-label={t("Name")} className="vaani-input h-10" value={edit.name || ""}
                  onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                <input aria-label={t("Mobile number")} placeholder={t("Mobile number")} className="vaani-input h-10" type="tel"
                  value={edit.phone || ""} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
                <input aria-label={t("New password")} placeholder={t("New password (optional)")} className="vaani-input h-10"
                  type="password" autoComplete="new-password" data-testid="person-password"
                  value={edit.password || ""} onChange={(e) => setEdit({ ...edit, password: e.target.value })} />
                {u.role === "DOCTOR" && (
                  <>
                    <select aria-label={t("Department")} className="vaani-input h-10" value={edit.opd_code}
                      onChange={(e) => setEdit({ ...edit, opd_code: e.target.value })}>
                      {opds.map((o) => (
                        <option key={o.code} value={o.code}>
                          {o.code} — {t(o.name_en)}
                        </option>
                      ))}
                    </select>
                    <input aria-label={t("Cabin / room number")} className="vaani-input h-10" maxLength={20}
                      value={edit.room_number || ""} onChange={(e) => setEdit({ ...edit, room_number: e.target.value })} />
                    <select aria-label={t("Duty status")} className="vaani-input h-10" value={edit.duty_status}
                      onChange={(e) => setEdit({ ...edit, duty_status: e.target.value as Draft["duty_status"] })}>
                      <option value="IN_OPD">{t("IN_OPD")}</option><option value="ON_BREAK">{t("ON_BREAK")}</option><option value="CLOSED">{t("CLOSED")}</option>
                    </select>
                    <label className="flex items-center gap-2 text-[14px] text-(--c-c9d1d9)">
                      <input type="checkbox" data-testid="person-oncall" checked={Boolean(edit.on_call)}
                        onChange={(e) => setEdit({ ...edit, on_call: e.target.checked })} />
                      {t("On call for emergencies")}
                    </label>
                  </>
                )}
                {u.role === "STAFF" && (
                  <div className="flex flex-wrap items-center gap-3 text-[14px] text-(--c-c9d1d9)">
                    {DESKS.map((d) => (
                      <label key={d.code} className="flex items-center gap-1.5">
                        <input type="checkbox" checked={(edit.desks || []).includes(d.code)}
                          onChange={() => setEdit({ ...edit, desks: deskToggle(edit.desks || [], d.code) })} />
                        {t(d.label)}
                      </label>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-end gap-2 sm:col-span-2 lg:col-span-3">
                  <Button
                    variant={u.active ? "warn" : "ok"}
                    size="small"
                    data-testid={`person-active-${u.user_code}`}
                    onClick={() => void save(u.user_code, { active: !u.active })}
                  >
                    {u.active ? t("Deactivate") : t("Reactivate")}
                  </Button>
                  <Button
                    variant="primary"
                    size="small"
                    data-testid={`person-save-${u.user_code}`}
                    onClick={() => {
                      const changes: Record<string, unknown> = { name: edit.name, phone: edit.phone || null };
                      if (edit.password) changes.password = edit.password;
                      if (u.role === "DOCTOR") Object.assign(changes, { opd_code: edit.opd_code, room_number: edit.room_number, duty_status: edit.duty_status, on_call: edit.on_call });
                      if (u.role === "STAFF") changes.desks = edit.desks;
                      void save(u.user_code, changes);
                    }}
                  >
                    {t("Save")}
                  </Button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
