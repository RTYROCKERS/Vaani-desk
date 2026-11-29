import React, { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Call108Bar } from "../components/emergency/Call108";
import { PageShell } from "../components/layout/PageShell";
import { VoiceCommand } from "../components/voice/VoiceCommand";
import { useAuth } from "../context/AuthContext";
import { usePageMeta } from "../hooks/useBodyClass";
import { useT } from "../i18n";
import { api } from "../services/api";
import type { EmergencyCreated } from "../types/api";
import { errText } from "../utils/format";

/** /emergency — public, never behind a login. Name/phone/token come prefilled from a red-flag screen or the
 *  logged-in household; "Use my current location" adds a maps link to the address. */
export default function EmergencyPage() {
  const t = useT();
  usePageMeta("Emergency");
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const tokenSlug = params.get("token") || "";
  const [name, setName] = useState(params.get("name") || "");
  const [phone, setPhone] = useState(params.get("phone") || "");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (user?.role === "CLIENT") {
      setName((n) => n || user.name);
      setPhone((p) => p || user.phone || "");
    }
  }, [user]);

  const shareLocation = () => {
    if (!navigator.geolocation) {
      setError(t("This phone cannot share its location. Please type the address."));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        const link = `https://maps.google.com/?q=${latitude.toFixed(5)},${longitude.toFixed(5)}`;
        setAddress((a) => (a.includes("maps.google.com") ? a : `${a.trim()}${a.trim() ? "\n" : ""}${link}`));
        setLocating(false);
      },
      () => {
        setError(t("Could not get your location. Please type the address."));
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
    );
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError("");
    if (address.trim().length < 5) {
      setError(t("Please write where the ambulance should come."));
      return;
    }
    setBusy(true);
    try {
      const res = await api<EmergencyCreated>("/api/emergency/cases", {
        method: "POST",
        json: { patient_name: name.trim() || null, phone: phone.trim() || null, pickup_address: address.trim(),
          token_slug: tokenSlug || null },
      });
      navigate(`/emergency/case/${res.slug}`, { replace: true });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const field = "vaani-input min-h-[52px] w-full text-[18px]";
  return (
    <PageShell title="Emergency">
      <main className="mx-auto flex w-full max-w-[560px] flex-col gap-4 px-4 pb-10">
        <Call108Bar />
        <p className="text-[16px] leading-relaxed text-(--c-c9d1d9)">
          {t("If someone may die, call 108 first. This form also alerts our emergency desk to send an ambulance.")}
        </p>
        <VoiceCommand
          page="emergency"
          big
          onIntent={(r) => {
            if (r.intent === "dictate_address") {
              const said = String(r.params.text || "");
              setAddress((a) => (a.trim() ? `${a.trim()}, ${said}` : said));
            }
          }}
        />
        <form onSubmit={submit} noValidate className="flex flex-col gap-4 rounded-2xl border border-(--c-ov)/[0.08] bg-(--c-161b22) p-5">
          <h1 className="text-[22px] font-semibold text-(--c-e6edf3)">{t("Request ambulance")}</h1>
          {tokenSlug && (
            <p className="rounded-lg bg-(--c-7ea9d1)/10 px-3 py-2 text-[14px] text-(--c-b5d3ec)">
              {t("Your hospital token will be linked to this request.")}
            </p>
          )}
          <label className="flex flex-col gap-1.5 text-[15px] font-medium text-(--c-c9d1d9)">
            {t("Patient name")}
            <input data-testid="em-name" className={field} autoComplete="name" maxLength={80} value={name}
              onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1.5 text-[15px] font-medium text-(--c-c9d1d9)">
            {t("Mobile number to call back")}
            <input data-testid="em-phone" className={field} type="tel" inputMode="tel" autoComplete="tel" maxLength={20}
              value={phone} onChange={(e) => setPhone(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1.5 text-[15px] font-medium text-(--c-c9d1d9)">
            {t("Where should the ambulance come?")}
            <textarea data-testid="em-address" className="vaani-input min-h-28 w-full resize-y text-[18px]"
              autoComplete="street-address" maxLength={600} value={address} onChange={(e) => setAddress(e.target.value)}
              placeholder={t("House, street, landmark, village / town")} />
          </label>
          <button
            type="button"
            data-testid="em-locate"
            onClick={shareLocation}
            disabled={locating}
            className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-(--c-ov)/[0.14] bg-(--c-12171e) text-[16px] font-medium text-(--c-e6edf3) disabled:opacity-50"
          >
            📍 {locating ? t("Finding you…") : t("Use my current location")}
          </button>
          {error && (
            <p role="alert" className="rounded-lg border border-(--c-e05d5d)/30 bg-(--c-e05d5d)/10 px-3 py-2.5 text-[15px] text-(--c-f09090)">
              {error}
            </p>
          )}
          <button
            type="submit"
            data-testid="em-submit"
            disabled={busy}
            className="inline-flex min-h-[64px] cursor-pointer items-center justify-center rounded-xl border-0 bg-(--c-a62020) text-[20px] font-bold text-(--c-fff2f2) hover:bg-(--c-be2626) disabled:opacity-60"
          >
            {busy ? t("Sending…") : `🚑 ${t("Send ambulance")}`}
          </button>
        </form>
      </main>
    </PageShell>
  );
}
