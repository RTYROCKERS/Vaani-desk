import React, { useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { AuthCard, BigField, errMessage, FormError, OtpNote, PrimaryButton } from "../components/auth/AuthBits";
import { PageShell } from "../components/layout/PageShell";
import { useAuth } from "../context/AuthContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useT } from "../i18n";
import { api, loadConfig } from "../services/api";
import type { AuthResponse, Desk, OpdInfo, WebOtpResponse } from "../types/api";
import { homeFor } from "../utils/roles";

type Kind = "CLIENT" | "DOCTOR" | "STAFF";
const KINDS: Array<{ code: Kind; label: string }> = [
  { code: "CLIENT", label: "Patient" },
  { code: "DOCTOR", label: "Doctor" },
  { code: "STAFF", label: "Staff" },
];
const DESKS: Array<{ code: Desk; label: string }> = [
  { code: "COUNTER", label: "Counter" },
  { code: "PHARMACY", label: "Pharmacy" },
  { code: "EMERGENCY", label: "Emergency desk" },
];

/** Register: patients (household) verify their phone by SMS OTP; doctors and staff need an admin to approve on the
 *  spot with the admin's own ID + password. */
export default function RegisterPage() {
  const t = useT();
  usePageMeta("Register");
  const { user, ready } = useAuth();
  const [kind, setKind] = useState<Kind>("CLIENT");

  if (ready && user) return <Navigate to="/" replace />;

  return (
    <PageShell title="Register">
      <AuthCard
        title={kind === "CLIENT" ? t("Create your family account") : t("Register as hospital staff")}
        subtitle={
          kind === "CLIENT"
            ? t("One account per mobile number. Add family members later.")
            : t("An admin must approve this with their admin ID and password.")
        }
      >
        <div role="radiogroup" aria-label={t("Who are you?")} className="flex flex-col gap-2">
          <span className="text-[15px] font-medium text-(--c-c9d1d9)">{t("Who are you?")}</span>
          <div className="grid grid-cols-3 gap-2">
            {KINDS.map((k) => (
              <button
                key={k.code}
                type="button"
                role="radio"
                aria-checked={kind === k.code}
                data-testid={`reg-kind-${k.code}`}
                onClick={() => setKind(k.code)}
                className={`min-h-12 cursor-pointer rounded-xl border px-3 text-[16px] font-medium ${
                  kind === k.code
                    ? "border-(--c-4ca3a8) bg-(--c-4ca3a8)/15 text-(--c-e6edf3)"
                    : "border-(--c-ov)/[0.1] bg-(--c-12171e) text-(--c-8b949e)"
                }`}
              >
                {t(k.label)}
              </button>
            ))}
          </div>
        </div>
        {kind === "CLIENT" ? <PatientForm /> : <StaffForm key={kind} role={kind} />}
        <Link to="/login" className="text-[15px] text-(--c-8b949e) no-underline hover:text-(--c-e6edf3)">
          {t("Already registered? Log in")}
        </Link>
      </AuthCard>
    </PageShell>
  );
}

/** Patient (household) account: phone → SMS OTP → name + password. One primary button per step. */
function PatientForm() {
  const t = useT();
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [phone, setPhone] = useState("");
  const [otpRes, setOtpRes] = useState<WebOtpResponse | null>(null);
  const [otp, setOtp] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError("");
    if (otpRes && password.length < 6) {
      setError(t("Password must be at least 6 characters"));
      return;
    }
    setBusy(true);
    try {
      if (!otpRes) {
        setOtpRes(await api<WebOtpResponse>("/api/auth/register/otp", { method: "POST", json: { phone } }));
      } else {
        const res = await api<AuthResponse>("/api/auth/register", {
          method: "POST",
          json: { phone, otp: otp.trim(), name: name.trim(), password },
        });
        signIn(res);
        navigate("/home", { replace: true });
      }
    } catch (e) {
      setError(errMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <BigField
        id="reg-phone"
        data-testid="reg-phone"
        label={t("Mobile number")}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder="98765 43210"
        value={phone}
        disabled={Boolean(otpRes)}
        onChange={(e) => setPhone(e.target.value)}
      />
      <OtpNote res={otpRes} onFill={setOtp} />
      {otpRes && (
        <>
          <BigField
            id="reg-otp"
            data-testid="reg-otp"
            label={t("4-digit OTP")}
            inputMode="numeric"
            maxLength={4}
            autoComplete="one-time-code"
            value={otp}
            onChange={(e) => setOtp(e.target.value)}
          />
          <BigField
            id="reg-name"
            data-testid="reg-name"
            label={t("Your name")}
            autoComplete="name"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <BigField
            id="reg-password"
            data-testid="reg-password"
            label={t("Choose a password (6+ characters)")}
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </>
      )}
      <FormError message={error} />
      <PrimaryButton busy={busy} data-testid="reg-submit">
        {busy ? t("Please wait…") : otpRes ? t("Create account") : t("Send OTP")}
      </PrimaryButton>
    </form>
  );
}

/** Doctor / staff account: details + an admin's ID and password to approve it. Signs in the new account. */
function StaffForm({ role }: { role: "DOCTOR" | "STAFF" }) {
  const t = useT();
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [opds, setOpds] = useState<OpdInfo[]>([]);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [opd, setOpd] = useState("MED");
  const [room, setRoom] = useState("");
  const [desks, setDesks] = useState<Desk[]>([]);
  const [adminId, setAdminId] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    loadConfig().then((c) => setOpds(c.opds || [])).catch(() => {});
  }, []);

  const toggleDesk = (d: Desk) => setDesks(desks.includes(d) ? desks.filter((x) => x !== d) : [...desks, d]);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError("");
    if (password.length < 8) {
      setError(t("Password must be at least 8 characters"));
      return;
    }
    if (role === "STAFF" && desks.length === 0) {
      setError(t("Choose at least one desk"));
      return;
    }
    if (!adminId.trim() || !adminPassword) {
      setError(t("An admin must approve this with their admin ID and password."));
      return;
    }
    setBusy(true);
    try {
      const res = await api<AuthResponse>("/api/auth/register/staff", {
        method: "POST",
        json: {
          role,
          name: name.trim(),
          password,
          phone: phone.trim() || null,
          opd_code: role === "DOCTOR" ? opd : null,
          room_number: role === "DOCTOR" && room.trim() ? room.trim() : null,
          desks: role === "STAFF" ? desks : [],
          admin_login: adminId.trim(),
          admin_password: adminPassword,
        },
      });
      signIn(res);
      navigate(homeFor(res.user), { replace: true });
    } catch (e) {
      setAdminPassword("");
      setError(errMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <BigField id="reg-name" data-testid="reg-name" label={t("Your name")} autoComplete="name" maxLength={80}
        value={name} onChange={(e) => setName(e.target.value)} />
      <BigField id="reg-phone" data-testid="reg-phone" label={`${t("Mobile number")} ${t("(optional)")}`} type="tel"
        inputMode="tel" autoComplete="tel" placeholder="98765 43210" value={phone}
        onChange={(e) => setPhone(e.target.value)} />
      <BigField id="reg-password" data-testid="reg-password" label={`${t("Password")} (${t("8+ characters")})`}
        type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      {role === "DOCTOR" ? (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="reg-opd" className="text-[15px] font-medium text-(--c-c9d1d9)">{t("Department")}</label>
            <select id="reg-opd" data-testid="reg-opd" className="vaani-input h-13 min-h-[52px] text-[18px]" value={opd}
              onChange={(e) => setOpd(e.target.value)}>
              {(opds.length ? opds : [{ code: "MED", name_en: "General Medicine" } as OpdInfo]).map((o) => (
                <option key={o.code} value={o.code}>
                  {o.code} — {t(o.name_en)}
                </option>
              ))}
            </select>
          </div>
          <BigField id="reg-room" data-testid="reg-room" label={`${t("Cabin / room number")} ${t("(optional)")}`}
            maxLength={20} placeholder={opds.find((o) => o.code === opd)?.room_number || ""} value={room}
            onChange={(e) => setRoom(e.target.value)} />
        </>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-[15px] font-medium text-(--c-c9d1d9)">{t("Desks")}</legend>
          {DESKS.map((d) => (
            <label key={d.code} className="flex min-h-11 items-center gap-3 text-[17px] text-(--c-c9d1d9)">
              <input type="checkbox" className="h-5 w-5" data-testid={`reg-desk-${d.code}`}
                checked={desks.includes(d.code)} onChange={() => toggleDesk(d.code)} />
              {t(d.label)}
            </label>
          ))}
        </fieldset>
      )}
      <section className="flex flex-col gap-3 rounded-xl border border-(--c-d8a648)/25 bg-(--c-d8a648)/[0.06] p-3.5">
        <h2 className="text-[15px] font-semibold text-(--c-e5bc69)">{t("Admin approval")}</h2>
        <BigField id="reg-admin-id" data-testid="reg-admin-id" label={t("Admin ID")} placeholder="A0001"
          autoCapitalize="characters" autoComplete="off" value={adminId} onChange={(e) => setAdminId(e.target.value)} />
        <BigField id="reg-admin-password" data-testid="reg-admin-password" label={t("Admin password")} type="password"
          autoComplete="off" value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} />
      </section>
      <FormError message={error} />
      <PrimaryButton busy={busy} data-testid="reg-submit">
        {busy ? t("Please wait…") : t("Create account")}
      </PrimaryButton>
    </form>
  );
}
