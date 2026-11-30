import { useConnectionState } from "../../hooks/useWebSocket";

const BANNER_TEXT = "SERVER OFFLINE — USE PAPER TOKEN BOOK (MANUAL FALLBACK)";

export function OfflineBanner() {
  const conn = useConnectionState();
  // only pages with a live connection can tell (a page without one is not "offline")
  const hidden = !conn.outage && (!conn.watching || conn.online || conn.reconnecting);

  return (
    <div
      id="offline-banner"
      role="alert"
      data-testid="offline-banner"
      hidden={hidden}
      className="no-print border-b border-(--c-d8a648)/40 bg-(--c-261e0c) px-4 py-2.5 text-center text-[13.5px] font-semibold tracking-[0.02em] text-(--c-f2cf7c)"
    >
      {BANNER_TEXT}
    </div>
  );
}
