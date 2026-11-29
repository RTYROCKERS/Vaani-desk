import { useEffect, useState } from "react";
import { useToast } from "../../context/ToastContext";
import { fetchBlobUrl } from "../../services/api";
import { errText } from "../../utils/format";
import { Button } from "../common/Button";

interface StaffAudioPlayerProps {
  intakeId: number;
  highlight?: boolean;
  compact?: boolean;
}

export function StaffAudioPlayer({
  intakeId,
  highlight = false,
  compact = false,
}: StaffAudioPlayerProps) {
  const toast = useToast();
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    return () => {
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          /* ignore */
        }
      }
    };
  }, [blobUrl]);

  const handleLoad = async () => {
    setLoading(true);
    try {
      const nextUrl = await fetchBlobUrl(`/api/counter/audio/${intakeId}`);
      setBlobUrl((prev) => {
        if (prev) {
          try {
            URL.revokeObjectURL(prev);
          } catch {
            /* ignore */
          }
        }
        return nextUrl;
      });
    } catch (e) {
      toast(errText(e), "bad");
    } finally {
      setLoading(false);
    }
  };

  if (compact) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={loading}
          onClick={() => void handleLoad()}
          className="inline-flex h-7 cursor-pointer items-center justify-center rounded-md border border-white/25 bg-white/15 px-2.5 text-[12.5px] font-semibold text-white transition hover:bg-white/25"
        >
          ▶ Audio
        </button>
        {blobUrl && <audio controls autoPlay src={blobUrl} className="h-[32px] max-w-full" />}
      </span>
    );
  }

  const inner = (
    <div
      className={`mt-3 flex flex-wrap items-center gap-3 rounded-lg border px-3.5 py-2.5 ${
        highlight
          ? "border-[#d8a648]/30 bg-[#d8a648]/[0.08]"
          : "border-white/[0.07] bg-[#12171e]"
      }`}
    >
      {highlight && (
        <span className="text-[13px] font-medium text-[#e5bc69]">
          Flagged clip — listen before confirming
        </span>
      )}
      <Button size="small" disabled={loading} onClick={() => void handleLoad()}>
        ▶ Play patient audio
      </Button>
      {blobUrl && <audio controls autoPlay src={blobUrl} className="h-[34px] max-w-full" />}
    </div>
  );

  if (highlight) return inner;

  return (
    <details className="mt-3">
      <summary className="cursor-pointer select-none text-[13px] text-[#656d76] hover:text-[#8b949e]">
        Audio clip (routine — click to expand)
      </summary>
      {inner}
    </details>
  );
}
