import React, { createContext, useCallback, useContext, useState } from "react";

export type ToastKind = "" | "ok" | "bad";

export interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

interface ToastContextValue {
  toasts: ToastItem[];
  toast: (message: string, kind?: ToastKind) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let nextId = 1;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string, kind: ToastKind = "") => {
    const id = nextId++;
    setToasts((prev) => [...prev, { id, message, kind }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((tm) => tm.id !== id));
    }, kind === "bad" ? 7000 : 4000);
  }, []);

  return (
    <ToastContext.Provider value={{ toasts, toast }}>
      {children}
      <div
        id="toasts"
        role="status"
        aria-live="polite"
        className="fixed right-4 bottom-4 z-[60] flex max-w-[min(420px,calc(100vw-32px))] flex-col gap-2"
      >
        {toasts.map((tm) => (
          <div
            key={tm.id}
            className={`rounded-[10px] border border-l-[3px] px-[15px] py-[11px] text-[0.9rem] font-semibold shadow-[0_16px_44px_rgba(0,0,0,0.48)] ${
              tm.kind === "bad"
                ? "border-[rgba(229,100,100,0.34)] border-l-(--c-e56464) bg-(--c-3b1c1e) text-(--c-ffd4d4)"
                : tm.kind === "ok"
                  ? "border-[rgba(90,196,141,0.28)] border-l-(--c-5ac48d) bg-(--c-1b3127) text-(--c-ccf2dd)"
                  : "border-(--c-444f60) border-l-(--c-4ca3a8) bg-(--c-2b3340) text-(--c-edf1f6)"
            }`}
          >
            {tm.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx.toast;
}
