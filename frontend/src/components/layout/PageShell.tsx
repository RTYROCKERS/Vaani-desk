import React from "react";
import { OfflineBanner } from "./OfflineBanner";
import { StatusBar } from "./StatusBar";

interface PageShellProps {
  title: string;
  showHome?: boolean;
  topSlot?: React.ReactNode;
  children: React.ReactNode;
}

export function PageShell({ title, showHome = true, topSlot, children }: PageShellProps) {
  return (
    <>
      <StatusBar title={title} showHome={showHome} />
      <OfflineBanner />
      {topSlot}
      {children}
    </>
  );
}
