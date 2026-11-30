import { useEffect, useState } from "react";
import { useToast } from "../../context/ToastContext";
import { fetchBlobUrl } from "../../services/api";
import { errText } from "../../utils/format";
import { Button } from "../common/Button";
import { useT } from "../../i18n";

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
  const t = useT();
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
          className="inline-flex h-7 cursor-pointer items-center justify-center rounded-md border border-(--c-ov)/25 bg-(--c-ov)/15 px-2.5 text-[12.5px] font-semibold text-white transition hover:bg-(--c-ov)/25"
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
          ? "border-(--c-d8a648)/30 bg-(--c-d8a648)/[0.08]"
          : "border-(--c-ov)/[0.07] bg-(--c-12171e)"
      }`}
    >
      {highlight && (
        <span className="text-[13px] font-medium text-(--c-e5bc69)">
          {t("Flagged clip — listen before confirming")}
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
      <summary className="cursor-pointer select-none text-[13px] text-(--c-656d76) hover:text-(--c-8b949e)">
        {t("Audio clip (routine — click to expand)")}
      </summary>
      {inner}
    </details>
  );
}
