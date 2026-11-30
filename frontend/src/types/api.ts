export type DoctorStatus = "IN_OPD" | "ON_BREAK" | "CLOSED";
export type OpdCode = "MED" | "ORTHO" | "ENT" | "GYN" | "PAED" | string;
export type WsRole =
  | "monitor"
  | "kiosk"
  | "call"
  | "web"
  | "counter"
  | "doctor"
  | "pharmacy"
  | "emergency"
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
  sms?: string;
  accounts?: "demo_accounts" | "ready" | "no_admin" | string;
  telephony?: string;
  [key: string]: string | undefined;
}

export interface PublicConfig {
  demo_mode: boolean;
  outage: boolean;
  ai_configured: boolean;
  features: FeatureFlags;
  app_env: string;
  /** demo logins (only outside production) */
  demo_accounts?: Array<{ code: string; label: string; password: string }> | null;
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
  understanding?: KioskUnderstanding | null;
}

/** Public OPD facts shown to the patient (no queue data). */
export interface PatientOpdInfo {
  opd_code: string;
  opd_name_en: string;
  opd_name_hi: string;
  room_number: string;
  wayfinding_hi: string;
}

/** What the kiosk could pre-fill from the patient's own words. */
export interface KioskUnderstanding {
  opd_code: string | null;
  confident: boolean;
  category: string | null;
  duration: string | null;
  age: number | null;
  opd?: PatientOpdInfo | null;
  red_flag?: boolean;
}

export interface KioskAnswerResponse {
  question_id: string;
  transcript: string;
  stt_ok: boolean;
  engine?: string;
  code: string | null;
  name: string | null;
  age: number | null;
  red_flag: boolean;
}

export interface KioskSubmitResponse {
  emergency: boolean;
  ref_code: string;
  duplicate_warning?: boolean;
  speak: SpeakBlock;
  suggested_opd?: PatientOpdInfo | null;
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
  track_url?: string;
  record_again?: boolean;
  hangup?: boolean;
  speak: SpeakBlock;
}

export interface DoctorCabin {
  id: number;
  user_code: string;
  name: string;
  room_number: string;
  duty_status: DoctorStatus;
  is_bot: boolean;
  queue_count: number;
}

export interface WebOtpResponse {
  sent: boolean;
  expires_in_s: number;
  channel?: "sms" | "demo" | string;
  sms_sent?: boolean;
  demo_otp?: string;
  demo_note?: string;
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
  track_url: string;
  sms_sent?: boolean;
  sms_status?: "sent" | "failed" | "not_configured" | string;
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
  token_id: number;
  token_number: number;
  opd_code: OpdCode;
  opd_name_hi: string;
  opd_name_en: string;
  room_number: string;
  doctor_id: number | null;
  doctor_name: string | null;
  wayfinding_hi: string;
  priority_reason?: string;
  qr_svg: string;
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
  room_number?: string;
  doctor_id?: number | null;
  doctor_name?: string | null;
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
  doctor_id?: number | null;
  doctor_name?: string | null;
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
  pharmacy?: TrackPharmacy | null;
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

// ------------------------------------------------------------------------------------------------ pharmacy

export interface RxItem {
  id: number;
  medicine_name: string;
  dosage: string;
  frequency: string;
  duration: string;
  prescribed_quantity: number;
  dispensed_quantity: number;
  doctor_notes: string;
  availability: "AVAILABLE" | "OUT_OF_STOCK" | "SUBSTITUTED";
  substitution_note: string;
  unit_price: number;
  tax_rate: number;
  discount: number;
}

export interface DeliveryAddressInput {
  house_flat: string;
  street_area: string;
  landmark: string;
  city: string;
  pin_code: string;
  receiver_phone: string;
}

export type PharmacyStatus = "NONE" | "PENDING" | "OUT_FOR_DELIVERY" | "SUPPLIED";

/** Staff view of one token's prescription / pharmacy order (PIN-protected endpoints). */
export interface PharmacyRecord {
  token: {
    id: number;
    token_number: number;
    opd_code: string;
    patient_name: string;
    age: number | null;
    gender: string;
    phone: string;
    doctor_name: string;
    visit_date: string;
  };
  status: PharmacyStatus;
  order: {
    id: number;
    status: PharmacyStatus;
    fulfilment: "COUNTER_PICKUP" | "HOME_DELIVERY";
    delivery_charge: number;
    subtotal: number;
    tax: number;
    discount: number;
    grand_total: number;
    payment_status: "PENDING" | "PAID" | "COD";
    payment_mode: "CASH" | "UPI" | "CARD" | null;
    doctor_name: string;
    supplied_at: string | null;
    supplied_by: string | null;
  } | null;
  delivery_address: DeliveryAddressInput | null;
  items: RxItem[];
  locked: boolean;
}

/** What the public tracker shows about medicines: status only. */
export interface TrackPharmacy {
  status: PharmacyStatus;
  fulfilment: "COUNTER_PICKUP" | "HOME_DELIVERY";
  payment_status: "PENDING" | "PAID" | "COD";
  amount_due: number | null;
  delivery_requested: boolean;
}

// ------------------------------------------------------------------ accounts

export type UserRole = "CLIENT" | "DOCTOR" | "STAFF" | "ADMIN";
export type Desk = "COUNTER" | "PHARMACY" | "EMERGENCY";

export interface FamilyMember {
  id: number;
  name: string;
  age: number | null;
  gender: string | null;
}

export interface User {
  id: number;
  user_code: string;
  role: UserRole;
  name: string;
  phone: string | null;
  opd_code: string | null;
  room_number: string | null;
  duty_status: DoctorStatus;
  desks: Desk[];
  on_call: boolean;
  active: boolean;
  /** synthetic demo-traffic account (no login possible) */
  is_bot?: boolean;
  created_at?: string;
  last_login_at?: string | null;
  family?: FamilyMember[];
}

export interface AuthResponse {
  user: User;
  token: string;
  expires_in_s: number;
}

export interface Visit {
  ref_code: string;
  patient_name: string | null;
  opd_code: string | null;
  service_date: string;
  stage: string;
  token_number: number | null;
  track_slug: string | null;
}

// ------------------------------------------------------------------ emergency ambulance

export type TripStatus = "DISPATCHED" | "ON_THE_WAY" | "ARRIVED_AT_PICKUP" | "TRANSPORTING" | "AT_HOSPITAL";
export const TRIP_STEPS: TripStatus[] = ["DISPATCHED", "ON_THE_WAY", "ARRIVED_AT_PICKUP", "TRANSPORTING", "AT_HOSPITAL"];

export interface EmergencyCreated {
  case_ref: string;
  slug: string;
  status: string;
  status_url: string;
  dispatch_phone: string;
}

/** /api/emergency/case/{slug} — no names, phones or address */
export interface EmergencyPublic {
  case_ref: string;
  status: "ACTIVE" | "RESOLVED" | string;
  trip_status: TripStatus | null;
  ambulance_code: string | null;
  eta_minutes: number | null;
  room_ready: boolean;
  room_status: string | null;
  doctor_assigned: boolean;
  updated_at: string;
  dispatch_phone: string;
}

export interface EmergencyCard {
  id: number;
  case_ref: string;
  public_slug: string;
  status: string;
  patient_name: string;
  phone: string;
  pickup_address: string;
  acknowledged_at: string | null;
  ambulance_id: number | null;
  ambulance_code: string | null;
  trip_status: TripStatus | null;
  eta_minutes: number | null;
  room_id: number | null;
  room_code: string | null;
  room_type: string | null;
  room_status: string | null;
  doctor_user_id: number | null;
  doctor_code: string | null;
  doctor_name: string | null;
  created_at: string;
}

export interface EmergencyResources {
  ambulances: Array<{ id: number; unit_code: string; status: string }>;
  rooms: Array<{ id: number; room_code: string; room_type: string; status: string }>;
  doctors: Array<{ id: number; user_code: string; name: string; opd_code: string | null; status: string }>;
}

export interface DoctorEmergency {
  id: number;
  case_ref: string;
  trip_status: TripStatus | null;
  eta_minutes: number | null;
  ambulance_code: string | null;
  room_code: string | null;
  room_type: string | null;
  room_status: string | null;
  pickup_address: string;
  created_at: string;
}

// ------------------------------------------------------------------ voice commands

export interface SpeakText {
  key: string;
  vars?: Record<string, string | number | null>;
}

export interface VoiceResult {
  transcript: string;
  stt: { engine: string; confidence: number; ok: boolean };
  page: string;
  intent: string;
  params: Record<string, unknown>;
  needs_confirm: boolean;
  confirm_text: SpeakText | null;
  speak: SpeakText | null;
  examples: string[];
}
