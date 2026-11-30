import React from "react";

interface EmergencyOverlayProps {
  visible: boolean;
  testId: string;
  children: React.ReactNode;
}

export function EmergencyOverlay({ visible, testId, children }: EmergencyOverlayProps) {
  if (!visible) return null;
  return (
    <div
      role="alert"
      data-testid={testId}
      className="fixed inset-0 z-40 flex flex-col items-center justify-center gap-4 bg-gradient-to-b from-(--c-9e1b1b) to-(--c-7d1414) p-7 text-center text-white"
    >
      {children}
    </div>
  );
}
