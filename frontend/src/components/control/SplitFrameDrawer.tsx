import { useState } from "react";
import { appUrl } from "../../utils/base";
import { Button } from "../common/Button";

const FRAME_PAGES: Array<[string, string]> = [
  ["/kiosk", "Walk-in Kiosk (/kiosk)"],
  ["/call", "Phone IVR (/call)"],
  ["/web", "Family Booking (/web)"],
  ["/counter", "Registration Counter (/counter)"],
  ["/doctor", "Doctor Console (/doctor)"],
  ["/display", "Lobby TV (/display)"],
  ["/admin", "Analytics (/admin)"],
];

const PRESETS: Array<{ label: string; left: string; right: string }> = [
  { label: "Kiosk + Counter", left: "/kiosk", right: "/counter" },
  { label: "Counter + Doctor", left: "/counter", right: "/doctor" },
  { label: "Doctor + TV", left: "/doctor", right: "/display" },
];

interface SplitFrameDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function SplitFrameDrawer({ open, onClose }: SplitFrameDrawerProps) {
  const [leftSrc, setLeftSrc] = useState("/kiosk");
  const [rightSrc, setRightSrc] = useState("/counter");

  if (!open) return null;

  return (
    <aside
      aria-label="Split-screen preview"
      data-testid="split-drawer"
      className="fixed inset-x-0 bottom-0 z-30 flex h-[74vh] flex-col border-t border-white/[0.12] bg-[#0f1318] shadow-[0_-16px_48px_rgba(0,0,0,0.6)]"
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.08] bg-[#161b22] px-5 py-2.5">
        <span className="text-[13px] font-semibold text-[#e6edf3]">Split Preview</span>

        <div className="flex items-center gap-2">
          <select
            aria-label="Left frame"
            value={leftSrc}
            onChange={(e) => setLeftSrc(e.target.value)}
            className="vaani-input !h-8 !w-auto !py-0 !text-[13px]"
          >
            {FRAME_PAGES.map(([p, t]) => (
              <option key={p} value={p}>
                {t}
              </option>
            ))}
          </select>
          <span className="text-xs text-[#656d76]">+</span>
          <select
            aria-label="Right frame"
            value={rightSrc}
            onChange={(e) => setRightSrc(e.target.value)}
            className="vaani-input !h-8 !w-auto !py-0 !text-[13px]"
          >
            {FRAME_PAGES.map(([p, t]) => (
              <option key={p} value={p}>
                {t}
              </option>
            ))}
          </select>
        </div>

        <div className="hidden h-4 w-px bg-white/[0.08] sm:block" />

        <div className="flex flex-wrap items-center gap-1">
          {PRESETS.map((p) => {
            const active = leftSrc === p.left && rightSrc === p.right;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setLeftSrc(p.left);
                  setRightSrc(p.right);
                }}
                className={`cursor-pointer rounded-md border-0 px-2.5 py-1 text-[12.5px] font-medium transition ${
                  active
                    ? "bg-white/[0.09] text-[#e6edf3]"
                    : "bg-transparent text-[#8b949e] hover:bg-white/[0.05] hover:text-[#e6edf3]"
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1" />

        <Button variant="ghost" size="small" onClick={onClose}>
          Close
        </Button>
      </div>

      <div className="grid flex-1 grid-cols-1 gap-px bg-white/[0.08] min-[721px]:grid-cols-2">
        <iframe
          src={appUrl(leftSrc)}
          title="Left preview"
          allow="microphone; autoplay"
          className="h-full w-full border-0 bg-[#0f1318]"
        />
        <iframe
          src={appUrl(rightSrc)}
          title="Right preview"
          allow="microphone; autoplay"
          className="h-full w-full border-0 bg-[#0f1318]"
        />
      </div>
    </aside>
  );
}
