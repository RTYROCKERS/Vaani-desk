import React from "react";
import { OfflineBanner } from "./OfflineBanner";
import { StatusBar } from "./StatusBar";

interface PageShellProps {
  title: string;
  /** kept for older call sites; the top bar no longer carries a separate "home" link */
  showHome?: boolean;
  /** extra top-bar controls (the voice mic) */
  actions?: React.ReactNode;
  topSlot?: React.ReactNode;
  children: React.ReactNode;
}

export function PageShell({ title, actions, topSlot, children }: PageShellProps) {
  return (
    <>
      <StatusBar title={title} actions={actions} />
      <OfflineBanner />
      {topSlot}
      {children}
    </>
  );
}
