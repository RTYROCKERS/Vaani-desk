
import { useT } from "../../i18n";export type PipelineNodeId = "kiosk" | "call" | "web" | "stt" | "rules" | "router" | "llm" | "tts";

export interface PipelineNodeState {
  cls?: "pass" | "async" | "block";
  label?: string;
  pulseKey?: number;
}

export function LivePipelineSvg({ nodes }: { nodes: Partial<Record<PipelineNodeId, PipelineNodeState>> }) {
  const t = useT();
  const clsOf = (id: PipelineNodeId) => {
    const s = nodes[id];
    return `pipe-node ${s?.cls ? `${s.cls} pulse` : ""}`.trim();
  };
  const latOf = (id: PipelineNodeId) => nodes[id]?.label || "";

  return (
    <svg
      id="pipeline"
      viewBox="0 0 920 310"
      role="img"
      aria-label={t("Pipeline: kiosk, call and web intake to STT, rules, token or casualty router, LLM brief and TTS queue")}
      className="block h-auto w-full"
    >
      <defs>
        <marker
          id="arr"
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M0,1 L9,5 L0,9 z" fill="rgba(148,163,184,0.45)" />
        </marker>
      </defs>

      {/* Subtle stage column labels */}
      <g fill="#656d76" fontSize="10" fontWeight="600" letterSpacing="0.08em">
        <text x="82" y="14" textAnchor="middle">{t("INTAKE")}</text>
        <text x="310" y="14" textAnchor="middle">{t("SPEECH")}</text>
        <text x="502" y="14" textAnchor="middle">{t("SAFETY & RULES")}</text>
        <text x="694" y="14" textAnchor="middle">{t("DISPATCH")}</text>
        <text x="844" y="14" textAnchor="middle">{t("ASYNC AI")}</text>
      </g>

      {/* Curved connectors */}
      <g stroke="rgba(148,163,184,0.32)" strokeWidth="1.4" fill="none" markerEnd="url(#arr)">
        <path d="M154,62 C196,62 198,136 236,144" />
        <path d="M154,158 L236,158" />
        <path d="M154,254 C318,254 366,210 426,182" />
        <path d="M382,158 L426,158" />
        <path d="M576,158 L620,158" />
        <path d="M764,142 C786,108 784,84 794,74" />
        <path d="M764,174 C786,208 784,232 794,242" />
      </g>

      <g key={`kiosk-${nodes.kiosk?.pulseKey || 0}`} className={clsOf("kiosk")} id="n-kiosk" data-node="kiosk">
        <rect x="10" y="34" width="144" height="56" rx="10" />
        <text x="82" y="59">{t("Kiosk Voice")}</text>
        <text className="lat" x="82" y="77">{latOf("kiosk")}</text>
      </g>

      <g key={`call-${nodes.call?.pulseKey || 0}`} className={clsOf("call")} id="n-call" data-node="call">
        <rect x="10" y="130" width="144" height="56" rx="10" />
        <text x="82" y="155">{t("Call 8 kHz IVR")}</text>
        <text className="lat" x="82" y="173">{latOf("call")}</text>
      </g>

      <g key={`web-${nodes.web?.pulseKey || 0}`} className={clsOf("web")} id="n-web" data-node="web">
        <rect x="10" y="226" width="144" height="56" rx="10" />
        <text x="82" y="251">{t("Web Text")}</text>
        <text className="lat" x="82" y="269">{latOf("web")}</text>
      </g>

      <g key={`stt-${nodes.stt?.pulseKey || 0}`} className={clsOf("stt")} id="n-stt" data-node="stt">
        <rect x="238" y="130" width="144" height="56" rx="10" />
        <text x="310" y="155">{t("Speech-to-Text")}</text>
        <text className="lat" x="310" y="173">{latOf("stt")}</text>
      </g>

      <g key={`rules-${nodes.rules?.pulseKey || 0}`} className={clsOf("rules")} id="n-rules" data-node="rules">
        <rect x="428" y="130" width="148" height="56" rx="10" />
        <text x="502" y="152">{t("Red-Flag & Routing")}</text>
        <text className="sub" x="502" y="167">{t("Deterministic rules")}</text>
        <text className="lat" x="502" y="181">{latOf("rules")}</text>
      </g>

      <g key={`router-${nodes.router?.pulseKey || 0}`} className={clsOf("router")} id="n-router" data-node="router">
        <rect x="622" y="130" width="144" height="56" rx="10" />
        <text x="694" y="155">{t("Token / Casualty")}</text>
        <text className="lat" x="694" y="173">{latOf("router")}</text>
      </g>

      <g key={`llm-${nodes.llm?.pulseKey || 0}`} className={clsOf("llm")} id="n-llm" data-node="llm">
        <rect x="776" y="34" width="136" height="56" rx="10" />
        <text x="844" y="59">{t("Doctor Brief")}</text>
        <text className="lat" x="844" y="77">{latOf("llm")}</text>
      </g>

      <g key={`tts-${nodes.tts?.pulseKey || 0}`} className={clsOf("tts")} id="n-tts" data-node="tts">
        <rect x="776" y="226" width="136" height="56" rx="10" />
        <text x="844" y="248">{t("Hindi TTS Queue")}</text>
        <text className="sub" x="844" y="263">{t("Lobby audio")}</text>
        <text className="lat" x="844" y="277">{latOf("tts")}</text>
      </g>
    </svg>
  );
}
