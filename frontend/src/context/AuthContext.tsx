import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, getPin, loadConfig, setPin } from "../services/api";
import type { PublicConfig } from "../types/api";
import { Modal } from "../components/common/Modal";

import { useT } from "../i18n";
interface AuthContextValue {
  hasPin: boolean;
  ensureStaff: (cfg?: PublicConfig | null) => Promise<boolean>;
  signOut: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const t = useT();
  const [hasPin, setHasPin] = useState<boolean>(() => Boolean(getPin()));
  const [showPinModal, setShowPinModal] = useState(false);
  const [showLockedModal, setShowLockedModal] = useState(false);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const resolverRef = useRef<((ok: boolean) => void) | null>(null);
  const pendingPromiseRef = useRef<Promise<boolean> | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const promptPin = useCallback((): Promise<boolean> => {
    if (pendingPromiseRef.current) return pendingPromiseRef.current;
    setPinInput("");
    setPinError("");
    setShowPinModal(true);
    window.setTimeout(() => inputRef.current?.focus(), 50);

    const p = new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
    });
    pendingPromiseRef.current = p;
    return p;
  }, []);

  useEffect(() => {
    let debounceTimer: number | null = null;
    const onAuthRequired = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        setPin("");
        setHasPin(false);
        promptPin().then(() => {
          window.location.reload();
        });
      }, 200);
    };
    window.addEventListener("opd:auth-required", onAuthRequired);
    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      window.removeEventListener("opd:auth-required", onAuthRequired);
    };
  }, [promptPin]);

  const ensureStaff = useCallback(
    async (cfgArg?: PublicConfig | null): Promise<boolean> => {
      const cfg = cfgArg || (await loadConfig());
      const mode = cfg.features?.staff_pin;
      if (mode === "not_set_locked") {
        setShowLockedModal(true);
        throw new Error("staff_locked");
      }
      if (mode !== "set") return true;
      if (getPin()) {
        setHasPin(true);
        return true;
      }
      await promptPin();
      setHasPin(Boolean(getPin()));
      return true;
    },
    [promptPin]
  );

  const signOut = useCallback(() => {
    setPin("");
    setHasPin(false);
    window.location.reload();
  }, []);

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api("/api/auth/check", { method: "POST", json: { pin: pinInput } });
      setPin(pinInput);
      setHasPin(true);
      setShowPinModal(false);
      setPinError("");
      pendingPromiseRef.current = null;
      resolverRef.current?.(true);
      resolverRef.current = null;
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      setPinError(status === 429 ? "Too many wrong PINs — wait 5 minutes." : "Wrong PIN — try again.");
      inputRef.current?.select();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthContext.Provider value={{ hasPin, ensureStaff, signOut }}>
      {children}

      {showLockedModal && (
        <Modal title={t("Staff screens locked")} onClose={() => setShowLockedModal(false)}>
          <p className="text-(--c-edf1f6)">
            {t("This server runs in production without STAFF_PIN, so staff screens are locked (fail-closed). Set")}
            {t("STAFF_PIN on the server.")}
          </p>
        </Modal>
      )}

      {showPinModal && (
        <Modal
          title={t("Staff login")}
          onClose={() => {
            setShowPinModal(false);
            pendingPromiseRef.current = null;
            resolverRef.current = null;
          }}
        >
          <form onSubmit={handlePinSubmit} className="space-y-3">
            {pinError ? (
              <p className="rounded-lg border border-[rgba(229,100,100,0.34)] bg-[rgba(229,100,100,0.14)] px-3 py-2.5 text-[0.9rem] font-semibold text-(--c-f59b9b)">
                {pinError}
              </p>
            ) : (
              <p className="text-[0.84rem] text-(--c-98a4b3)">
                {t("Enter the staff PIN. It stays only in this browser tab (sessionStorage).")}
              </p>
            )}
            <div>
              <label htmlFor="pin-input" className="mb-1 block text-[0.86rem] font-semibold text-(--c-c7d1dc)">
                {t("Staff PIN")}
              </label>
              <input
                ref={inputRef}
                id="pin-input"
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                data-testid="pin-input"
                aria-label={t("Staff PIN")}
                placeholder={t("Enter staff PIN")}
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                className="vaani-input"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              data-testid="pin-submit"
              className="inline-flex min-h-[50px] w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-(--c-4ca3a8) bg-(--c-4ca3a8) px-4 py-3 text-[1.05rem] font-bold text-(--c-0c1719) transition hover:border-(--c-5db5ba) hover:bg-(--c-5db5ba) disabled:cursor-not-allowed disabled:opacity-45"
            >
              {t("Unlock staff console")}
            </button>
          </form>
        </Modal>
      )}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
