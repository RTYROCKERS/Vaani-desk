export type DoctorStatus = "IN_OPD" | "ON_BREAK" | "CLOSED";
export type OpdCode = "MED" | "ORTHO" | "ENT" | "GYN" | "PAED" | string;
export type WsRole =
  | "monitor"
  | "kiosk"
  | "call"
  | "web"
  | "counter"
  | "doctor"
  | "display"
  | "track"
  | "admin";

export interface OpdInfo {
  code: OpdCode;
  name_en: string;
  name_hi: string;
  room_number: string;
  wayfinding_hi: string;
  line_color?: string;
  doctor_status: DoctorStatus;
  is_open: boolean;
}

export interface FeatureFlags {
  stt?: string;
  tts?: string;
  llm?: string;
  sms_otp?: string;
  staff_pin?: "set" | "not_set_open_demo" | "not_set_locked" | string;
  telephony?: string;
  [key: string]: string | undefined;
}

export interface PublicConfig {
  demo_mode: boolean;
  outage: boolean;
  ai_configured: boolean;
  features: FeatureFlags;
  app_env: string;
  staff_auth: boolean;
  demo_otp_visible: boolean;
  hospital_name_hi: string;
  retention_days: number;
  opds: OpdInfo[];
  version: string;
  call_opening: string;
  call_opening_hi: string;
  call_opening_en: string;
}

export interface WsEvent {
  type: string;
  channel?: string;
  stage?: string;
  severity?: "INFO" | "WARN" | "EMERGENCY" | string;
  message?: string;
  latency_ms?: number | null;
  ts?: string;
  payload?: Record<string, unknown>;
}

export interface ScriptOption {
  code: string;
  label_hi: string;
  label_en: string;
  icon?: string;
}

export interface ScriptQuestion {
  id: string;
  text_hi: string;
  text_en?: string;
  options: ScriptOption[];
}

export interface QuestionScript {
  consent_hi?: string;
  consent_en?: string;
  questions: ScriptQuestion[];
  followups?: Record<string, ScriptQuestion[]>;
}

export interface SpeakBlock {
  text_hi?: string;
  text_en?: string;
}

export interface KioskTranscribeResponse {
  audio_ref: string | null;
  transcript: string;
  stt_ok: boolean;
  low_confidence?: boolean;
  latency_ms: number;
  engine?: string;
  red_flag_preview?: boolean;
}

export interface KioskSubmitResponse {
  emergency: boolean;
  ref_code: string;
  duplicate_warning?: boolean;
  speak: SpeakBlock;
}

export interface CallAudioResponse {
  intake_id: number;
  call_token: string;
  emergency: boolean;
  transcript?: string;
  engine?: string;
  expect_dtmf?: string[];
  speak: SpeakBlock;
}

export interface CallDtmfResponse {
  status?: string;
  ref_code?: string;
  checkin_cutoff_at?: string;
  track_slug?: string;
  track_url?: string;
  record_again?: boolean;
  hangup?: boolean;
  speak: SpeakBlock;
}

export interface WebOtpResponse {
  demo_otp?: string;
  demo_note?: string;
  channel?: "whatsapp" | "demo" | string;
  whatsapp_sent?: boolean;
}

export interface WebSubmitResponse {
  result: "PRE_BOOKED" | "108_BLOCK" | string;
  ref_code: string;
  opd: {
    code: OpdCode;
    name_hi: string;
    name_en: string;
    room_number: string;
    wayfinding_hi: string;
  };
  checkin_cutoff_at: string;
  checkin_note: string;
  qr_svg: string;
  track_slug?: string;
  track_url: string;
  whatsapp_sent?: boolean;
  whatsapp_status?: "sent" | "failed" | "not_configured" | string;
}

export interface BriefFact {
  label: string;
  value: string;
}

export interface StructuredBrief {
  summary?: string;
  line2_facts?: string;
  line3_brief?: string;
  raw_quote?: string;
  facts?: BriefFact[];
  flags?: string[];
  llm_status?: "READY" | "PENDING" | "FALLBACK" | "SKIPPED" | string;
  disclaimer?: string;
}

export interface CounterIntakeItem {
  id: number;
  ref_code: string;
  source: string;
  status: string;
  patient_name: string | null;
  patient_age: number | null;
  phone: string | null;
  raw_transcript: string | null;
  suggested_opd: OpdCode | null;
  priority_suggestion: string | null;
  duplicate_warning: boolean;
  needs_review: boolean;
  stt_confidence: number | null;
  is_red_flag: boolean;
  red_flag_source: string | null;
  red_flag_triggers: string[];
  retry_count: number;
  checkin_cutoff_at: string | null;
  created_at: string;
  answers_items?: BriefFact[];
  answers_text?: string;
  llm_status: string;
  brief: StructuredBrief;
  audio_available: boolean;
  audio_highlight: boolean;
}

export interface CounterQueueResponse {
  drafts: CounterIntakeItem[];
  prebooked: CounterIntakeItem[];
  escalated: CounterIntakeItem[];
  emergencies: CounterIntakeItem[];
}

export interface ConfirmTokenResponse {
  token_number: number;
  opd_code: OpdCode;
  opd_name_hi: string;
  opd_name_en: string;
  room_number: string;
  wayfinding_hi: string;
  priority_reason?: string;
  qr_svg: string;
  track_slug?: string;
  track_url: string;
  issue_latency_ms: number;
  llm_status: string;
}

export interface FamilyVisit {
  opd: OpdCode;
  date: string;
  summary?: string;
}

export interface FamilyMember {
  patient_id: number;
  name: string;
  age: number | null;
  gender: string | null;
  visits: FamilyVisit[];
  phone?: string;
}

export interface FamilyLookupResponse {
  phone: string;
  family: FamilyMember[];
}

export interface BackfillResponse {
  emergency: boolean;
  intake_id: number;
  ref_code: string;
  message?: string;
  token_id?: number;
  token_number?: number;
  opd_code?: OpdCode;
  track_slug?: string;
  track_url?: string;
}

export interface DoctorActivePatient {
  token_id: number;
  token_number: number;
  ref_code: string;
  patient_name: string | null;
  patient_age: number | null;
  bucket: string;
  priority_reason?: string;
  recalls_label: string;
  next_stops: string[];
  brief: StructuredBrief;
}

export interface DoctorWaitingToken {
  token_id: number;
  token_number: number;
  bucket: string;
}

export interface DoctorAbsentToken {
  token_id: number;
  token_number: number;
  recall_count: number;
  can_recall: boolean;
  recalls_label: string;
}

export interface DoctorStateResponse {
  opd: OpdInfo;
  active: DoctorActivePatient | null;
  waiting: DoctorWaitingToken[];
  absent: DoctorAbsentToken[];
  completed_count: number;
  next_stop_options: Record<string, string>;
}

export interface CallNextResponse {
  called?: {
    token_number: number;
    room_number: string;
  } | null;
  message?: string;
}

export interface ReferResponse {
  referral?: {
    next_day: boolean;
    token: {
      token_number: number;
      opd_code: OpdCode;
    };
  } | null;
}

export interface DisplayBoard {
  opd_code: OpdCode;
  name_en: string;
  name_hi: string;
  room_number: string;
  line_color?: string;
  doctor_status: DoctorStatus;
  now_serving: number | null;
  up_next: number[];
}

export interface DisplayStateResponse {
  boards: DisplayBoard[];
  last_announcement_seq: number;
  boot_id: string;
  outage: boolean;
}

export interface DisplayAnnouncement {
  seq: number;
  opd_code: OpdCode;
  token_number: number;
  room_number: string;
  line_hi?: string;
  line_hinglish?: string;
  chime?: boolean;
  repeat?: number;
  gap_ms?: number;
}

export interface TrackResponse {
  opd_code: OpdCode;
  opd_name_hi: string;
  opd_name_en: string;
  room_number: string;
  wayfinding_hi: string;
  doctor_status: DoctorStatus;
  stage: string;
  token_number?: number | null;
  patients_ahead?: number | null;
  checkin_cutoff_at?: string | null;
  referral?: {
    from_opd: string;
    to_opd: string;
    next_day?: boolean;
  } | null;
  next_stops?: string[];
}

export interface AdminQueueDepth {
  waiting: number;
  in_consult: number;
  absent: number;
  completed: number;
  avg_wait_min: number | null;
  called_count: number;
  doctor_status: DoctorStatus;
}

export interface AdminMetricsResponse {
  service_date: string;
  queue_depth: Record<string, AdminQueueDepth>;
  wait_time_note: string;
  channel_split: Record<string, number>;
  red_flags: {
    total: number;
    by_channel: Record<string, number>;
    by_source: Record<string, number>;
  };
  override: {
    override_rate: number | null;
    overridden: number;
    confirmed: number;
    note: string;
  };
  retention: {
    audio_clips: number;
    audio_bytes: number;
    oldest_clip_at: string | null;
    policy_days: number;
  };
  llm_status: Record<string, number>;
  ai: {
    configured: boolean;
    demo_mode: boolean;
  };
}

export interface DemoScenario {
  id: string;
  title: string;
  channel: string;
  expect: string;
}
