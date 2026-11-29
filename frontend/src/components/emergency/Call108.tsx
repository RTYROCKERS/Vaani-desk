import { Link } from "react-router-dom";
import { useT } from "../../i18n";

/** Always-visible "Call 108" bar (emergency help never waits for anything on our side). */
export function Call108Bar({ tel = "108" }: { tel?: string }) {
  const t = useT();
  return (
    <div className="sticky top-14 z-10 bg-(--c-0f1318) py-2">
      <a
        href={`tel:${tel}`}
        data-testid="call-108"
        className="flex min-h-[60px] items-center justify-center rounded-xl bg-(--c-a62020) px-5 text-[20px] font-bold text-(--c-fff2f2) no-underline shadow-[0_6px_20px_rgba(0,0,0,0.3)] hover:bg-(--c-be2626)"
      >
        📞 {t("Call 108")}
      </a>
    </div>
  );
}

/** Shown next to "Call 108" wherever a red flag is detected (kiosk, /web, /call). */
export function AmbulanceLink({ name, phone, token, className = "" }: { name?: string | null; phone?: string | null;
  token?: string | null; className?: string }) {
  const t = useT();
  const q = new URLSearchParams();
  if (name) q.set("name", name);
  if (phone) q.set("phone", phone);
  if (token) q.set("token", token);
  const qs = q.toString();
  return (
    <Link
      to={`/emergency${qs ? `?${qs}` : ""}`}
      data-testid="request-ambulance"
      className={`inline-flex min-h-14 items-center justify-center rounded-xl border-2 border-(--c-fff2f2) px-6 text-center text-[17px] font-bold text-(--c-fff2f2) no-underline ${className}`}
    >
      🚑 {t("Request ambulance to my location")}
    </Link>
  );
}
