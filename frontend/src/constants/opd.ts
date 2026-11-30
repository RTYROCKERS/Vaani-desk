export interface OpdTheme {
  color: string;
  bg: string;
  line: string;
}

export const OPD_COLORS: Record<string, OpdTheme> = {
  MED: { color: "#62a0d8", bg: "rgba(98, 160, 216, .14)", line: "Blue Line" },
  ORTHO: { color: "#5ac48d", bg: "rgba(90, 196, 141, .14)", line: "Green Line" },
  ENT: { color: "#e2b354", bg: "rgba(226, 179, 84, .14)", line: "Yellow Line" },
  GYN: { color: "#d978a0", bg: "rgba(217, 120, 160, .14)", line: "Pink Line" },
  PAED: { color: "#e08b55", bg: "rgba(224, 139, 85, .14)", line: "Orange Line" },
};

export const PRIORITY_LABELS: Record<string, string> = {
  SENIOR_60_PLUS: "Senior 60+",
  PREGNANT: "Pregnant",
  DISABLED: "Disabled",
  NEXT_DAY_REFERRAL: "Next-Day Priority",
};

export const PRIO_OPTIONS: Array<[string, string]> = [
  ["SENIOR_60_PLUS", "Senior 60+"],
  ["PREGNANT", "Pregnant"],
  ["DISABLED", "Disabled"],
];

export const CHANNEL_LABELS: Record<string, string> = {
  KIOSK: "Walk-in Kiosk",
  PHONE: "Phone IVR",
  WEB: "Family Web",
  MANUAL: "Paper Backfill",
};

export const SRC_LABELS: Record<string, string> = {
  KIOSK: "Kiosk",
  PHONE: "Phone",
  WEB: "Web",
  MANUAL: "Paper",
};

export const RULE_SOURCE_LABELS: Record<string, string> = {
  RAW_RULES: "Raw Text Rules (Pass 1)",
  LLM_RULES: "AI Brief Rules (Pass 2)",
  BOTH: "Both Passes",
};

export const FEATURE_LABELS: Record<string, string> = {
  stt: "Speech-to-text (faster-whisper)",
  tts: "Text-to-speech (Piper)",
  llm: "LLM brief (Ollama)",
  sms: "SMS alerts (TextBee)",
  accounts: "Staff accounts",
  telephony: "Telephony",
};
