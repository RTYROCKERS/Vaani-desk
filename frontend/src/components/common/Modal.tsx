import React, { useEffect } from "react";

import { useT } from "../../i18n";
interface ModalProps {
  title: string;
  onClose: () => void;
  wide?: boolean;
  children: React.ReactNode;
}

export function Modal({ title, onClose, wide = false, children }: ModalProps) {
  const t = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="modal-back fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[4px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={`max-h-[92vh] w-full overflow-auto rounded-2xl border border-(--c-ov)/[0.1] bg-(--c-161b22) p-6 shadow-[0_24px_64px_rgba(0,0,0,0.6)] ${
          wide ? "max-w-[900px]" : "max-w-[540px]"
        }`}
      >
        <header className="mb-5 flex items-center justify-between gap-3 border-b border-(--c-ov)/[0.07] pb-3.5">
          <h2 className="m-0 text-[16px] font-semibold text-(--c-e6edf3)">{title}</h2>
          <button
            type="button"
            aria-label={t("Close")}
            onClick={onClose}
            className="no-print inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-[14px] text-(--c-8b949e) transition hover:bg-(--c-ov)/[0.07] hover:text-(--c-e6edf3)"
          >
            ✕
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
