"""Intake & token lifecycle: creation with dual-pass red flags, counter confirmation, queue interleaving,
absent/recall, referrals, day rollover and expiry. Pure synchronous SQLite logic (<50 ms) — never waits on AI."""
from __future__ import annotations

import json
import re
import secrets
import sqlite3
from datetime import timedelta
from typing import Any

from . import clock
from .config import Settings
from .database import OPD_CODES, get_meta, set_meta
from .services import question_scripts as qs
from .services import rules_engine as rules

# Intake statuses
DRAFT, PRE_BOOKED, ESCALATED, CONFIRMED, EMERGENCY = "DRAFT", "PRE_BOOKED", "ESCALATED", "CONFIRMED", "EMERGENCY"
DISCARDED, EXPIRED, IN_PROGRESS = "DISCARDED", "EXPIRED", "IN_PROGRESS"   # IN_PROGRESS = phone call awaiting DTMF
OPEN_INTAKE = (DRAFT, PRE_BOOKED, ESCALATED, IN_PROGRESS)
CONFIRMABLE = (DRAFT, PRE_BOOKED, ESCALATED)

# Token statuses
WAITING, CALLING, IN_CONSULT, ABSENT, COMPLETED = "WAITING", "CALLING", "IN_CONSULT", "ABSENT", "COMPLETED"
SCHEDULED, REMOVED_EMERGENCY = "SCHEDULED", "REMOVED_EMERGENCY"  # next-day referral / pulled out by LLM pass 2
ACTIVE_TOKEN = (CALLING, IN_CONSULT)
LIVE_TOKEN = (WAITING, CALLING, IN_CONSULT, ABSENT)

BUCKET_GROUP = {"PRIORITY": "P", "WALKIN": "W", "REFERRAL": "W", "PREBOOKED": "B"}
MAX_RECALLS = 2
RECALL_OFFSET = 3
MAX_REFERRAL_DEPTH = 2
NEXT_STOPS = {"LAB": "Next: Lab — Counter 4", "XRAY": "Next: X-Ray — Room 05", "PHARMACY": "Next: Pharmacy — Ground Floor"}
REF_PREFIX = {"KIOSK": "#", "PHONE": "CALL-", "WEB": "WEB-", "MANUAL": "MAN-"}


class DomainError(Exception):
    def __init__(self, code: str, message: str, status: int = 409):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


# --------------------------------------------------------------------------- helpers


def new_slug() -> str:
    """12-char URL-safe slug from 72 bits of CSPRNG entropy."""
    return secrets.token_urlsafe(9)


_PHONE_RE = re.compile(r"^[6-9]\d{9}$")


def normalize_phone(raw: str | None, *, required: bool = False) -> str | None:
    if raw is None or not str(raw).strip():
        if required:
            raise DomainError("invalid_phone", "Phone number is required", 422)
        return None
    digits = re.sub(r"\D", "", str(raw))
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if not _PHONE_RE.match(digits):
        raise DomainError("invalid_phone", "Enter a valid 10-digit Indian mobile number", 422)
    return digits


def mask_phone(phone: str | None) -> str | None:
    return f"XXXXXX{phone[-4:]}" if phone else None


def row(r: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(r) if r is not None else None


def get_intake(conn: sqlite3.Connection, intake_id: int) -> dict[str, Any]:
    r = row(conn.execute("SELECT * FROM intakes WHERE id=?", (intake_id,)).fetchone())
    if not r:
        raise DomainError("not_found", "Intake not found", 404)
    return r


def get_token(conn: sqlite3.Connection, token_id: int) -> dict[str, Any]:
    r = row(conn.execute("SELECT * FROM tokens WHERE id=?", (token_id,)).fetchone())
    if not r:
        raise DomainError("not_found", "Token not found", 404)
    return r


def get_opd(conn: sqlite3.Connection, code: str) -> dict[str, Any]:
    r = row(conn.execute("SELECT * FROM opd_config WHERE code=?", (code,)).fetchone())
    if not r:
        raise DomainError("unknown_opd", f"Unknown OPD {code}", 404)
    return r


def list_opds(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute("SELECT * FROM opd_config").fetchall()
    order = {c: i for i, c in enumerate(OPD_CODES)}
    return sorted((dict(r) for r in rows), key=lambda o: order.get(o["code"], 99))


def opd_public(o: dict[str, Any]) -> dict[str, Any]:
    return {k: o[k] for k in ("code", "name_en", "name_hi", "room_number", "wayfinding_hi", "line_color",
                              "is_open", "doctor_status")}


def _today() -> str:
    return clock.today().isoformat()


def _day_end(settings: Settings, days: int = 0) -> str:
    return clock.ts(clock.day_end(clock.today() + timedelta(days=days), settings.service_day_end))


def checkin_cutoff(settings: Settings) -> str:
    cutoff = clock.now() + timedelta(hours=settings.checkin_window_hours)
    end = clock.day_end(clock.today(), settings.service_day_end)
    return clock.ts(min(cutoff, end))


def _loads(s: str | None, default: Any) -> Any:
    try:
        return json.loads(s) if s else default
    except ValueError:
        return default


# --------------------------------------------------------------------------- service-day housekeeping


def tick(conn: sqlite3.Connection, settings: Settings) -> dict[str, int]:
    """Cheap housekeeping run at the start of every transaction: day rollover + lapsed pre-bookings."""
    out = {"rolled_over": 0, "lapsed": 0}
    today = _today()
    if get_meta(conn, "service_day") != today:
        out["rolled_over"] = 1
        rollover(conn, settings, today)
    cur = conn.execute("UPDATE intakes SET status=? WHERE status=? AND checkin_cutoff_at IS NOT NULL AND checkin_cutoff_at < ?",
                       (EXPIRED, PRE_BOOKED, clock.ts()))
    out["lapsed"] = cur.rowcount
    return out


def rollover(conn: sqlite3.Connection, settings: Settings, today: str) -> None:
    conn.execute(f"UPDATE intakes SET status=? WHERE status IN ({','.join('?' * len(OPEN_INTAKE))}) AND service_date < ?",
                 (EXPIRED, *OPEN_INTAKE, today))
    conn.execute(f"UPDATE tokens SET status=? WHERE status IN ({','.join('?' * len(LIVE_TOKEN))}) AND service_date < ?",
                 (EXPIRED, *LIVE_TOKEN, today))
    conn.execute("UPDATE opd_config SET next_token_seq=token_seq_base, last_was_priority=0, cycle_pos=0, "
                 "is_open=1, doctor_status='IN_OPD'")
    # Next-day priority referrals become live tokens at the FRONT of today's priority lane.
    sched = conn.execute("SELECT * FROM tokens WHERE status=? AND service_date<=? ORDER BY id", (SCHEDULED, today)).fetchall()
    for t in sched:
        opd = get_opd(conn, t["opd_code"])
        doctor_id, doctor_name, room_number = _select_doctor(conn, opd["code"], strict=False)
        number = _next_number(conn, opd["code"])
        front = conn.execute("SELECT MIN(queue_position) FROM tokens WHERE opd_code=? AND service_date=?",
                             (opd["code"], today)).fetchone()[0]
        pos = (front if front is not None else 1.0) - 1.0
        conn.execute("UPDATE tokens SET status=?, token_number=?, queue_position=?, service_date=?, checked_in_at=?, "
                     "expires_at=?, room_number=?, doctor_user_id=?, doctor_name=? WHERE id=?",
                     (WAITING, number, pos, today, clock.ts(), _day_end(settings), room_number, doctor_id,
                      doctor_name, t["id"]))
    set_meta(conn, "service_day", today)


def _next_number(conn: sqlite3.Connection, opd_code: str) -> int:
    n = conn.execute("SELECT next_token_seq FROM opd_config WHERE code=?", (opd_code,)).fetchone()[0]
    conn.execute("UPDATE opd_config SET next_token_seq=next_token_seq+1 WHERE code=?", (opd_code,))
    return int(n)


def _next_position(conn: sqlite3.Connection, opd_code: str) -> float:
    m = conn.execute("SELECT MAX(queue_position) FROM tokens WHERE opd_code=? AND service_date=?",
                     (opd_code, _today())).fetchone()[0]
    return float(m) + 1.0 if m is not None else 1.0


def demo_traffic_on(conn: sqlite3.Connection) -> bool:
    return get_meta(conn, "demo_traffic") == "on"


def _select_doctor(conn: sqlite3.Connection, opd_code: str, *, strict: bool = True,
                   bot: bool = False) -> tuple[int | None, str | None, str]:
    """Least-loaded available doctor of the OPD. Demo traffic (bot=True) goes only to bot doctors. A real patient
    goes to a human doctor when one is on duty, otherwise to a bot doctor while demo traffic runs (bot doctors serve
    real patients first); load counts only patients of the same kind, so bot patients never delay a real one."""
    opd = get_opd(conn, opd_code)
    doctors = conn.execute(
        "SELECT id, name, room_number, duty_status, last_assigned_at, is_bot FROM users "
        "WHERE role='DOCTOR' AND active=1 AND opd_code=? AND room_number IS NOT NULL ORDER BY id", (opd_code,)
    ).fetchall()
    if bot:
        doctors = [d for d in doctors if d["is_bot"]]
    else:
        humans = [d for d in doctors if not d["is_bot"]]
        on_duty = [d for d in humans if d["duty_status"] == "IN_OPD"]
        bots = [d for d in doctors if d["is_bot"]] if demo_traffic_on(conn) else []
        doctors = humans if (on_duty or not bots) else bots
    available = [d for d in doctors if d["duty_status"] == "IN_OPD"]
    if doctors and not available:
        if strict:
            raise DomainError("doctor_unavailable", f"No doctor is currently available for {opd_code}", 409)
        return None, None, opd["room_number"]
    candidates = []
    for doctor in available:
        count = conn.execute(
            "SELECT COUNT(*) FROM tokens WHERE doctor_user_id=? AND service_date=? AND status IN (?,?,?) AND is_bot=?",
            (doctor["id"], _today(), WAITING, CALLING, IN_CONSULT, int(bot)),
        ).fetchone()[0]
        candidates.append((int(count), doctor["last_assigned_at"] or "", int(doctor["id"]), doctor))
    if not candidates:
        return None, None, opd["room_number"]
    _, _, doctor_id, selected = min(candidates, key=lambda x: (x[0], x[1], x[2]))
    room = selected["room_number"]
    conn.execute("UPDATE users SET last_assigned_at=? WHERE id=?", (clock.ts(), doctor_id))
    return doctor_id, selected["name"], room


# --------------------------------------------------------------------------- intake creation


def find_duplicate(conn: sqlite3.Connection, phone: str | None, name: str | None, age: int | None,
                   exclude_id: int | None = None) -> bool:
    """Same-day duplicate: same phone + name + age with an active record today."""
    if not (phone and name and age is not None):
        return False
    r = conn.execute(
        f"""SELECT 1 FROM intakes WHERE phone=? AND lower(trim(patient_name))=lower(trim(?)) AND patient_age=?
            AND service_date=? AND status IN ({','.join('?' * 5)}) AND id != ? LIMIT 1""",
        (phone, name, age, _today(), *OPEN_INTAKE, CONFIRMED, exclude_id or -1)).fetchone()
    return r is not None


def evaluate(raw_transcript: str, answers: dict[str, Any], age: int | None,
             extra_texts: tuple[str, ...] = ()) -> dict[str, Any]:
    """Pass-1 rules: synchronous, deterministic, raw text first."""
    complaint = answers.get("complaint", "")
    full = " ".join(x for x in (raw_transcript, complaint, *extra_texts) if x)
    normalized = rules.normalize_text(full)
    rf = rules.detect_red_flags(raw_transcript, normalized, answers)
    for t in extra_texts:
        rf = rf.merge(rules.scan_red_flags(t))
    route = rules.route_opd(full, answers.get("category"), age)
    return {"normalized": normalized, "red_flag": rf, "route": route, "tokens": rules.canonical_tokens(full)}


def create_intake(conn: sqlite3.Connection, settings: Settings, *, source: str, raw_transcript: str,
                  answers: dict[str, Any] | None = None, name: str | None = None, age: int | None = None,
                  gender: str | None = None, phone: str | None = None, stt_confidence: float | None = None,
                  stt_latency_ms: int | None = None, audio_path: str | None = None, consent: bool = True,
                  status: str | None = None, extra_texts: tuple[str, ...] = (), llm_status: str = "PENDING",
                  session_secret: str | None = None) -> dict[str, Any]:
    answers = qs.validate_answers(answers)
    raw_transcript = (raw_transcript or "").strip()[:4000]
    if age is None:
        age = rules.extract_age(raw_transcript)
    ev = evaluate(raw_transcript, answers, age, extra_texts)
    rf, route = ev["red_flag"], ev["route"]
    default_status = {"KIOSK": DRAFT, "WEB": PRE_BOOKED, "PHONE": IN_PROGRESS, "MANUAL": CONFIRMED}[source]
    final_status = EMERGENCY if rf.is_red_flag else (status or default_status)
    needs_review = route.needs_review or (stt_confidence is not None and stt_confidence < settings.stt_low_confidence)
    now = clock.ts()
    dup = find_duplicate(conn, phone, name, age)
    cutoff = checkin_cutoff(settings) if final_status == PRE_BOOKED else None
    slug = new_slug() if final_status == PRE_BOOKED else None
    cur = conn.execute(
        """INSERT INTO intakes (source, status, phone, patient_name, patient_age, gender, raw_transcript,
           normalized_text, answers_json, stt_confidence, stt_latency_ms, audio_path, audio_expires_at,
           is_red_flag, red_flag_source, red_flag_triggers, suggested_opd, needs_review, llm_status,
           consent_given, duplicate_warning, session_secret, track_slug, service_date, created_at, checkin_cutoff_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (source, final_status, phone, name, age, gender, raw_transcript, ev["normalized"],
         json.dumps(answers, ensure_ascii=False), stt_confidence, stt_latency_ms, audio_path,
         clock.ts(clock.now() + timedelta(days=settings.retention_days)) if audio_path else None,
         int(rf.is_red_flag), "RAW_RULES" if rf.is_red_flag else None, json.dumps(rf.triggers, ensure_ascii=False),
         route.opd, int(needs_review), "SKIPPED" if rf.is_red_flag else llm_status, int(consent), int(dup),
         session_secret, slug, _today(), now, cutoff))
    intake_id = cur.lastrowid
    conn.execute("UPDATE intakes SET ref_code=? WHERE id=?", (f"{REF_PREFIX[source]}{intake_id}", intake_id))
    out = get_intake(conn, intake_id)
    out["_route"] = route
    out["_red_flag"] = rf
    return out


def update_call_transcript(conn: sqlite3.Connection, settings: Settings, intake: dict[str, Any], new_text: str,
                           stt_confidence: float, stt_latency_ms: int, audio_path: str | None,
                           age: int | None) -> dict[str, Any]:
    """Phone re-record: keep every attempt verbatim and re-run rules over all of them."""
    attempts = f"{intake['raw_transcript']} || {new_text}".strip(" |") if intake["raw_transcript"] else new_text
    answers = _loads(intake["answers_json"], {})
    age = age if age is not None else (intake["patient_age"] or rules.extract_age(attempts))
    ev = evaluate(attempts, answers, age)
    rf, route = ev["red_flag"], ev["route"]
    needs_review = route.needs_review or stt_confidence < settings.stt_low_confidence
    status = EMERGENCY if rf.is_red_flag else intake["status"]
    conn.execute(
        """UPDATE intakes SET raw_transcript=?, normalized_text=?, stt_confidence=?, stt_latency_ms=?,
           audio_path=COALESCE(?, audio_path), audio_expires_at=COALESCE(?, audio_expires_at), patient_age=?,
           is_red_flag=?, red_flag_source=?, red_flag_triggers=?, suggested_opd=?, needs_review=?, status=?,
           llm_status=? WHERE id=?""",
        (attempts, ev["normalized"], stt_confidence, stt_latency_ms, audio_path,
         clock.ts(clock.now() + timedelta(days=settings.retention_days)) if audio_path else None, age,
         int(rf.is_red_flag), "RAW_RULES" if rf.is_red_flag else None, json.dumps(rf.triggers, ensure_ascii=False),
         route.opd, int(needs_review), status, "SKIPPED" if rf.is_red_flag else intake["llm_status"], intake["id"]))
    out = get_intake(conn, intake["id"])
    out["_route"], out["_red_flag"] = route, rf
    return out


def set_prebooked(conn: sqlite3.Connection, settings: Settings, intake_id: int) -> dict[str, Any]:
    conn.execute("UPDATE intakes SET status=?, checkin_cutoff_at=?, track_slug=COALESCE(track_slug, ?) WHERE id=?",
                 (PRE_BOOKED, checkin_cutoff(settings), new_slug(), intake_id))
    return get_intake(conn, intake_id)


def set_escalated(conn: sqlite3.Connection, intake_id: int, retry_count: int | None = None) -> dict[str, Any]:
    if retry_count is None:
        conn.execute("UPDATE intakes SET status=? WHERE id=?", (ESCALATED, intake_id))
    else:
        conn.execute("UPDATE intakes SET status=?, retry_count=? WHERE id=?", (ESCALATED, retry_count, intake_id))
    return get_intake(conn, intake_id)


# --------------------------------------------------------------------------- counter actions


def _upsert_patient(conn: sqlite3.Connection, intake: dict[str, Any], patient_id: int | None) -> int | None:
    name, age, phone, gender = intake["patient_name"], intake["patient_age"], intake["phone"], intake["gender"]
    if patient_id is not None:
        p = conn.execute("SELECT * FROM patients WHERE id=?", (patient_id,)).fetchone()
        if not p:
            raise DomainError("not_found", "Selected family member not found", 404)
        if phone and p["phone"] and p["phone"] != phone:
            raise DomainError("patient_mismatch", "Selected patient is registered under a different phone", 409)
        return int(p["id"])
    if not name:
        return None
    if phone:
        p = conn.execute("SELECT id FROM patients WHERE phone=? AND lower(trim(name))=lower(trim(?)) AND "
                         "(age IS ? OR age=?)", (phone, name, age, age)).fetchone()
        if p:
            return int(p["id"])
    cur = conn.execute("INSERT INTO patients(phone, name, age, gender, created_at) VALUES(?,?,?,?,?)",
                       (phone, name, age, gender, clock.ts()))
    return int(cur.lastrowid)


def issue_token(conn: sqlite3.Connection, settings: Settings, *, intake_id: int, patient_id: int | None, opd_code: str,
                bucket: str, priority_reason: str | None, slug: str | None = None, parent_token_id: int | None = None,
                referral_depth: int = 0, referral_note: str | None = None,
                token_number: int | None = None) -> dict[str, Any]:
    opd = get_opd(conn, opd_code)
    is_bot = bool(conn.execute("SELECT is_bot FROM intakes WHERE id=?", (intake_id,)).fetchone()[0])
    doctor_id, doctor_name, room_number = _select_doctor(conn, opd_code, strict=not is_bot, bot=is_bot)
    if is_bot and doctor_id is None:
        raise DomainError("no_bot_doctor", "No demo doctor is free in this department", 409)
    if token_number is not None:
        dup = conn.execute("SELECT 1 FROM tokens WHERE opd_code=? AND service_date=? AND token_number=? LIMIT 1",
                           (opd_code, _today(), token_number)).fetchone()
        if dup:
            raise DomainError("duplicate_token", f"Token {token_number} already exists in {opd_code} today", 409)
        number = int(token_number)
        if number >= int(opd["next_token_seq"]):
            conn.execute("UPDATE opd_config SET next_token_seq=? WHERE code=?", (number + 1, opd_code))
    else:
        number = _next_number(conn, opd_code)
    cur = conn.execute(
        """INSERT INTO tokens (token_number, track_slug, intake_id, patient_id, opd_code, room_number, queue_bucket,
           priority_reason, queue_position, status, referral_depth, parent_token_id, referral_note, service_date,
           checked_in_at, expires_at, doctor_user_id, doctor_name, is_bot) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (number, slug or new_slug(), intake_id, patient_id, opd_code, room_number, bucket, priority_reason,
         _next_position(conn, opd_code), WAITING, referral_depth, parent_token_id, referral_note, _today(),
         clock.ts(), _day_end(settings), doctor_id, doctor_name, int(is_bot)))
    return get_token(conn, int(cur.lastrowid))


def confirm_intake(conn: sqlite3.Connection, settings: Settings, intake_id: int, *, final_opd: str | None = None,
                   priority_reason: str | None = None, clerk_note: str | None = None, patient_name: str | None = None,
                   patient_age: int | None = None, gender: str | None = None,
                   patient_id: int | None = None, token_number: int | None = None) -> dict[str, Any]:
    intake = get_intake(conn, intake_id)
    if intake["status"] == EMERGENCY:
        raise DomainError("emergency", "Red-flag intake: route to Casualty, never to an OPD queue", 409)
    if intake["status"] not in CONFIRMABLE:
        raise DomainError("invalid_state", f"Intake is {intake['status']}; cannot confirm", 409)
    if intake["status"] == PRE_BOOKED and intake["checkin_cutoff_at"] and intake["checkin_cutoff_at"] < clock.ts():
        conn.execute("UPDATE intakes SET status=? WHERE id=?", (EXPIRED, intake_id))
        raise DomainError("booking_lapsed", "Pre-booking lapsed after check-in cutoff; register as walk-in", 409)
    opd_code = final_opd or intake["suggested_opd"] or "MED"
    opd = get_opd(conn, opd_code)
    if not opd["is_open"] or opd["doctor_status"] == "CLOSED":
        raise DomainError("opd_closed", f"{opd_code} OPD is closed today", 409)
    name = patient_name or intake["patient_name"]
    age = patient_age if patient_age is not None else intake["patient_age"]
    answers = _loads(intake["answers_json"], {})
    if priority_reason is None:
        priority_reason = qs.priority_suggestion(age, answers, intake["normalized_text"].split())
    elif priority_reason == "NONE":
        priority_reason = None
    if priority_reason:
        bucket = "PRIORITY"
    elif intake["source"] in ("WEB", "PHONE"):
        bucket = "PREBOOKED"
    else:
        bucket = "WALKIN"
    conn.execute("UPDATE intakes SET patient_name=?, patient_age=?, gender=COALESCE(?, gender) WHERE id=?",
                 (name, age, gender, intake_id))
    pid = _upsert_patient(conn, get_intake(conn, intake_id), patient_id)
    token = issue_token(conn, settings, intake_id=intake_id, patient_id=pid, opd_code=opd_code, bucket=bucket,
                        priority_reason=priority_reason, slug=intake["track_slug"], token_number=token_number)
    overridden = int(intake["suggested_opd"] is not None and opd_code != intake["suggested_opd"])
    conn.execute("UPDATE intakes SET status=?, final_opd=?, opd_overridden=?, confirmed_at=?, clerk_note=?, "
                 "patient_id=? WHERE id=?",
                 (CONFIRMED, opd_code, overridden, clock.ts(), clerk_note, pid, intake_id))
    token["opd"] = opd_public(opd)
    return token


def discard_intake(conn: sqlite3.Connection, intake_id: int, note: str | None = None) -> dict[str, Any]:
    intake = get_intake(conn, intake_id)
    if intake["status"] not in OPEN_INTAKE:
        raise DomainError("invalid_state", f"Intake is {intake['status']}; cannot discard", 409)
    conn.execute("UPDATE intakes SET status=?, clerk_note=COALESCE(?, clerk_note) WHERE id=?", (DISCARDED, note, intake_id))
    return get_intake(conn, intake_id)


def ack_emergency(conn: sqlite3.Connection, intake_id: int, note: str | None = None) -> dict[str, Any]:
    intake = get_intake(conn, intake_id)
    if intake["status"] != EMERGENCY:
        raise DomainError("invalid_state", "Not an emergency alert", 409)
    conn.execute("UPDATE intakes SET emergency_acked_at=COALESCE(emergency_acked_at, ?), "
                 "clerk_note=COALESCE(?, clerk_note) WHERE id=?", (clock.ts(), note, intake_id))
    return get_intake(conn, intake_id)


def backfill(conn: sqlite3.Connection, settings: Settings, *, opd_code: str, name: str, age: int | None,
             gender: str | None, phone: str | None, complaint: str, paper_token_number: int | None,
             priority_reason: str | None, clerk_note: str | None) -> dict[str, Any]:
    """Paper-token backfill after an outage. Red flags still never enter an OPD queue."""
    intake = create_intake(conn, settings, source="MANUAL", raw_transcript=complaint, name=name, age=age,
                           gender=gender, phone=phone, status=DRAFT, consent=False)
    if intake["status"] == EMERGENCY:
        return {"emergency": True, "intake": intake}
    conn.execute("UPDATE intakes SET suggested_opd=? WHERE id=?", (opd_code, intake["id"]))
    token = confirm_intake(conn, settings, intake["id"], final_opd=opd_code, priority_reason=priority_reason,
                           clerk_note=clerk_note or "Paper token backfill", token_number=paper_token_number)
    return {"emergency": False, "intake": get_intake(conn, intake["id"]), "token": token}


# --------------------------------------------------------------------------- queue selection


def waiting_tokens(conn: sqlite3.Connection, opd_code: str, doctor_id: int | None = None) -> list[dict[str, Any]]:
    sql = "SELECT * FROM tokens WHERE opd_code=? AND status=? AND service_date=?"
    args: tuple[Any, ...] = (opd_code, WAITING, _today())
    if doctor_id is not None:
        sql += " AND doctor_user_id=?"
        args += (doctor_id,)
    return [dict(r) for r in conn.execute(sql + " ORDER BY queue_position, id", args).fetchall()]


def _pick(waiting: list[dict[str, Any]], last_was_priority: bool, cycle_pos: int, walkin_ratio: int,
          booked_ratio: int) -> tuple[dict[str, Any] | None, bool, int]:
    """Priority lane alternates 1:1 with regular patients; regular patients follow walk-in:booked ratio (2:1).
    Real patients always go before demo-traffic (bot) patients."""
    real = [t for t in waiting if not t.get("is_bot")]
    if real and len(real) < len(waiting):
        waiting = real
    pri = [t for t in waiting if BUCKET_GROUP[t["queue_bucket"]] == "P"]
    walk = [t for t in waiting if BUCKET_GROUP[t["queue_bucket"]] == "W"]
    book = [t for t in waiting if BUCKET_GROUP[t["queue_bucket"]] == "B"]
    if pri and (not last_was_priority or not (walk or book)):
        return pri[0], True, cycle_pos
    pattern = ["W"] * max(walkin_ratio, 1) + ["B"] * max(booked_ratio, 1)
    want = pattern[cycle_pos % len(pattern)]
    nxt = (cycle_pos + 1) % len(pattern)
    if want == "W" and walk:
        return walk[0], False, nxt
    if want == "B" and book:
        return book[0], False, nxt
    # desired lane empty: serve the other lane without advancing the cycle
    if walk:
        return walk[0], False, cycle_pos
    if book:
        return book[0], False, cycle_pos
    return None, last_was_priority, cycle_pos


def preview_order(conn: sqlite3.Connection, opd_code: str, limit: int | None = None,
                  doctor_id: int | None = None) -> list[dict[str, Any]]:
    """Simulate future Call-Next picks without mutating state (Up Next strip and 'N ahead')."""
    opd = get_opd(conn, opd_code)
    waiting = waiting_tokens(conn, opd_code, doctor_id)
    lwp, pos = bool(opd["last_was_priority"]), int(opd["cycle_pos"])
    order = []
    while waiting and (limit is None or len(order) < limit):
        t, lwp, pos = _pick(waiting, lwp, pos, opd["walkin_ratio"], opd["booked_ratio"])
        if t is None:
            break
        order.append(t)
        waiting = [w for w in waiting if w["id"] != t["id"]]
    return order


def active_token(conn: sqlite3.Connection, opd_code: str, doctor_id: int | None = None) -> dict[str, Any] | None:
    sql = f"SELECT * FROM tokens WHERE opd_code=? AND status IN ({','.join('?' * len(ACTIVE_TOKEN))}) AND service_date=?"
    args: tuple[Any, ...] = (opd_code, *ACTIVE_TOKEN, _today())
    if doctor_id is not None:
        sql += " AND doctor_user_id=?"
        args += (doctor_id,)
    return row(conn.execute(sql + " ORDER BY called_at DESC LIMIT 1", args).fetchone())


def call_next(conn: sqlite3.Connection, opd_code: str, doctor_id: int | None = None) -> dict[str, Any]:
    opd = get_opd(conn, opd_code)
    duty = conn.execute("SELECT duty_status, active FROM users WHERE id=? AND role='DOCTOR'", (doctor_id,)).fetchone() if doctor_id else None
    status = duty["duty_status"] if duty else opd["doctor_status"]
    if status != "IN_OPD" or (duty and not duty["active"]):
        raise DomainError("doctor_unavailable", f"Doctor status is {status}", 409)
    completed = None
    cur_active = active_token(conn, opd_code, doctor_id)
    if cur_active:  # Call Next finishes the patient currently with the doctor
        conn.execute("UPDATE tokens SET status=?, completed_at=? WHERE id=?", (COMPLETED, clock.ts(), cur_active["id"]))
        completed = cur_active["id"]
    waiting = waiting_tokens(conn, opd_code, doctor_id)
    t, lwp, pos = _pick(waiting, bool(opd["last_was_priority"]), int(opd["cycle_pos"]),
                        opd["walkin_ratio"], opd["booked_ratio"])
    if t is None:
        return {"called": None, "completed_token_id": completed}
    conn.execute("UPDATE opd_config SET last_was_priority=?, cycle_pos=? WHERE code=?", (int(lwp), pos, opd_code))
    conn.execute("UPDATE tokens SET status=?, called_at=COALESCE(called_at, ?) WHERE id=?", (CALLING, clock.ts(), t["id"]))
    return {"called": get_token(conn, t["id"]), "completed_token_id": completed}


def mark_absent(conn: sqlite3.Connection, token_id: int) -> dict[str, Any]:
    t = get_token(conn, token_id)
    if t["status"] not in ACTIVE_TOKEN + (WAITING,):
        raise DomainError("invalid_state", f"Token is {t['status']}; cannot mark absent", 409)
    conn.execute("UPDATE tokens SET status=? WHERE id=?", (ABSENT, token_id))
    return get_token(conn, token_id)


def recall(conn: sqlite3.Connection, token_id: int) -> dict[str, Any]:
    """Re-insert an ABSENT token 3 places behind the front of its lane. Max 2 recalls, then counter."""
    t = get_token(conn, token_id)
    if t["status"] != ABSENT:
        raise DomainError("invalid_state", "Only absent tokens can be recalled", 409)
    if t["recall_count"] >= MAX_RECALLS:
        raise DomainError("recall_limit", "Recall limit reached (2/2): patient must revisit the counter", 409)
    group = BUCKET_GROUP[t["queue_bucket"]]
    lane = [w for w in waiting_tokens(conn, t["opd_code"]) if BUCKET_GROUP[w["queue_bucket"]] == group]
    if len(lane) > RECALL_OFFSET:
        pos = (lane[RECALL_OFFSET - 1]["queue_position"] + lane[RECALL_OFFSET]["queue_position"]) / 2.0
    elif lane:
        pos = lane[-1]["queue_position"] + 1.0
    else:
        pos = _next_position(conn, t["opd_code"])
    conn.execute("UPDATE tokens SET status=?, recall_count=recall_count+1, queue_position=? WHERE id=?",
                 (WAITING, pos, token_id))
    return get_token(conn, token_id)


def complete(conn: sqlite3.Connection, token_id: int) -> dict[str, Any]:
    t = get_token(conn, token_id)
    if t["status"] not in ACTIVE_TOKEN:
        raise DomainError("invalid_state", f"Token is {t['status']}; cannot complete", 409)
    conn.execute("UPDATE tokens SET status=?, completed_at=? WHERE id=?", (COMPLETED, clock.ts(), token_id))
    return get_token(conn, token_id)


def ancestor_opds(conn: sqlite3.Connection, token: dict[str, Any]) -> list[str]:
    chain, cur, seen = [token["opd_code"]], token, {token["id"]}
    while cur["parent_token_id"] and cur["parent_token_id"] not in seen:
        cur = get_token(conn, cur["parent_token_id"])
        seen.add(cur["id"])
        chain.append(cur["opd_code"])
    return chain


def refer(conn: sqlite3.Connection, settings: Settings, token_id: int, *, target_opd: str | None,
          note: str | None, next_stops: list[str]) -> dict[str, Any]:
    t = get_token(conn, token_id)
    if t["status"] not in ACTIVE_TOKEN + (COMPLETED,):
        raise DomainError("invalid_state", f"Token is {t['status']}; refer after the patient is called", 409)
    if not target_opd and not next_stops:
        raise DomainError("nothing_to_do", "Choose a target OPD or a next stop", 422)
    result: dict[str, Any] = {"token_id": token_id, "referral": None, "next_stops": []}
    if next_stops:
        markers = _loads(t["next_stop_markers"], [])
        for code in next_stops:
            label = NEXT_STOPS[code]
            if label not in markers:
                markers.append(label)
        conn.execute("UPDATE tokens SET next_stop_markers=? WHERE id=?", (json.dumps(markers, ensure_ascii=False), token_id))
        result["next_stops"] = markers
    if target_opd:
        if target_opd == t["opd_code"]:
            raise DomainError("same_opd", "Cannot refer to the same OPD", 422)
        if t["referral_depth"] >= MAX_REFERRAL_DEPTH:
            raise DomainError("referral_depth", "Referral limit reached (max 2 hops)", 409)
        if target_opd in ancestor_opds(conn, t):
            raise DomainError("referral_loop", f"Loop blocked: {target_opd} already in this patient's referral chain", 409)
        target = get_opd(conn, target_opd)
        if t["status"] in ACTIVE_TOKEN:
            conn.execute("UPDATE tokens SET status=?, completed_at=? WHERE id=?", (COMPLETED, clock.ts(), token_id))
        if target["is_open"] and target["doctor_status"] != "CLOSED":
            child = issue_token(conn, settings, intake_id=t["intake_id"], patient_id=t["patient_id"], opd_code=target_opd,
                                bucket="REFERRAL", priority_reason=t["priority_reason"], parent_token_id=token_id,
                                referral_depth=t["referral_depth"] + 1, referral_note=note)
            result["referral"] = {"token": child, "next_day": False}
        else:
            tomorrow = (clock.today() + timedelta(days=1)).isoformat()
            cur = conn.execute(
                """INSERT INTO tokens (token_number, track_slug, intake_id, patient_id, opd_code, room_number,
                   queue_bucket, priority_reason, queue_position, status, referral_depth, parent_token_id,
                   referral_note, is_next_day_priority, service_date, checked_in_at, expires_at)
                   VALUES (0,?,?,?,?,?,'PRIORITY','NEXT_DAY_REFERRAL',0,?,?,?,?,1,?,?,?)""",
                (new_slug(), t["intake_id"], t["patient_id"], target_opd, target["room_number"], SCHEDULED,
                 t["referral_depth"] + 1, token_id, note, tomorrow, clock.ts(), _day_end(settings, 1)))
            result["referral"] = {"token": get_token(conn, int(cur.lastrowid)), "next_day": True}
    result["token"] = get_token(conn, token_id)
    return result


def set_doctor_status(conn: sqlite3.Connection, opd_code: str, status: str) -> dict[str, Any]:
    get_opd(conn, opd_code)
    conn.execute("UPDATE opd_config SET doctor_status=?, is_open=? WHERE code=?",
                 (status, 0 if status == "CLOSED" else 1, opd_code))
    return get_opd(conn, opd_code)


# --------------------------------------------------------------------------- LLM pass 2


def apply_llm_result(conn: sqlite3.Connection, intake_id: int, *, status: str, summary: dict[str, Any],
                     latency_ms: int, llm_flags: rules.RedFlagResult) -> dict[str, Any]:
    """Store the brief; if pass 2 catches a red flag pass 1 missed, upgrade to EMERGENCY and pull queued tokens."""
    intake = get_intake(conn, intake_id)
    conn.execute("UPDATE intakes SET llm_status=?, llm_summary_json=?, llm_latency_ms=? WHERE id=?",
                 (status, json.dumps(summary, ensure_ascii=False), latency_ms, intake_id))
    out = {"upgraded": False, "removed_tokens": [], "source": intake["red_flag_source"]}
    if not llm_flags.is_red_flag:
        return out
    if intake["is_red_flag"]:
        if intake["red_flag_source"] == "RAW_RULES":
            conn.execute("UPDATE intakes SET red_flag_source='BOTH' WHERE id=?", (intake_id,))
            out["source"] = "BOTH"
        return out
    triggers = _loads(intake["red_flag_triggers"], []) + llm_flags.triggers
    conn.execute("UPDATE intakes SET is_red_flag=1, red_flag_source='LLM_RULES', red_flag_triggers=?, status=?, "
                 "emergency_acked_at=NULL WHERE id=?", (json.dumps(triggers, ensure_ascii=False), EMERGENCY, intake_id))
    rows = conn.execute(f"SELECT id, opd_code FROM tokens WHERE intake_id=? AND status IN "
                        f"({','.join('?' * (len(LIVE_TOKEN) + 1))})", (intake_id, *LIVE_TOKEN, SCHEDULED)).fetchall()
    for r in rows:
        conn.execute("UPDATE tokens SET status=? WHERE id=?", (REMOVED_EMERGENCY, r["id"]))
        out["removed_tokens"].append({"id": r["id"], "opd_code": r["opd_code"]})
    out.update(upgraded=True, source="LLM_RULES", triggers=llm_flags.triggers)
    return out


# --------------------------------------------------------------------------- read models


PRIORITY_LABELS: dict[str, str] = {
    "SENIOR_60_PLUS": "Senior 60+",
    "PREGNANT": "Pregnant",
    "DISABLED": "Disabled",
    "NEXT_DAY_REFERRAL": "Next-Day Priority",
}


def _brief(intake: dict[str, Any], token: dict[str, Any] | None = None) -> dict[str, Any]:
    answers = _loads(intake["answers_json"], {})
    summary = _loads(intake["llm_summary_json"], None)
    fact_items: list[dict[str, str]] = []
    seen_facts: set[tuple[str, str]] = set()

    def add_fact(label: str, value: str) -> None:
        v = str(value).strip()
        if not v:
            return
        sig = (label.lower(), v.lower())
        if sig not in seen_facts:
            seen_facts.add(sig)
            fact_items.append({"label": label, "value": v})

    dur = (summary.get("duration") if summary else "") or qs.DURATION_LABELS.get(answers.get("duration", ""), answers.get("duration", ""))
    if dur:
        add_fact("Duration", dur)
    for item in qs.answers_items(answers):
        if item["key"] not in ("category", "duration"):
            add_fact(item["label"], item["value"])
    if summary:
        for d in summary.get("key_details", [])[:3]:
            if ":" in d:
                k, v = d.split(":", 1)
                add_fact(qs.QUESTION_LABELS.get(k.strip().lower(), k.strip()), v.strip())
            elif d.lower().startswith("age "):
                continue  # age added cleanly below
            else:
                add_fact("Detail", d)
    if intake["patient_age"] is not None:
        add_fact("Age", f"{intake['patient_age']} years")
    if token and token.get("priority_reason") and token["priority_reason"] != "NONE":
        add_fact("Priority", PRIORITY_LABELS.get(token["priority_reason"], token["priority_reason"]))
    if token and token.get("referral_note"):
        add_fact("Referral Note", token["referral_note"])

    flags = list(summary.get("flags", [])) if summary else []
    chief = (summary.get("chief_complaint", "") if summary else "") or "Brief drafting…"
    line3 = f"{chief} · Flags: {', '.join(flags)}" if flags else chief
    raw = intake["raw_transcript"] or ""
    return {
        "disclaimer": "Draft from patient intake — not verified clinical history.",
        "raw_quote": raw,
        "line1_patient_said": f'Patient said: "{raw}"' if raw else "Patient said: (no voice/text captured)",
        "facts": fact_items,
        "line2_facts": " · ".join(f"{f['label']}: {f['value']}" for f in fact_items),
        "summary": chief,
        "flags": flags,
        "line3_brief": line3,
        "llm_status": intake["llm_status"],
    }


def intake_card(intake: dict[str, Any], settings: Settings) -> dict[str, Any]:
    answers = _loads(intake["answers_json"], {})
    conf = intake["stt_confidence"]
    low_conf = conf is not None and conf < settings.stt_low_confidence
    return {
        "id": intake["id"], "ref_code": intake["ref_code"], "source": intake["source"], "status": intake["status"],
        "patient_name": intake["patient_name"], "patient_age": intake["patient_age"], "gender": intake["gender"],
        "phone": intake["phone"], "raw_transcript": intake["raw_transcript"], "answers": answers,
        "answers_items": qs.answers_items(answers),
        "answers_text": qs.answers_text(answers), "suggested_opd": intake["suggested_opd"],
        "needs_review": bool(intake["needs_review"]), "stt_confidence": conf,
        "is_red_flag": bool(intake["is_red_flag"]), "red_flag_source": intake["red_flag_source"],
        "red_flag_triggers": _loads(intake["red_flag_triggers"], []), "duplicate_warning": bool(intake["duplicate_warning"]),
        "llm_status": intake["llm_status"], "llm_summary": _loads(intake["llm_summary_json"], None),
        "priority_suggestion": qs.priority_suggestion(intake["patient_age"], answers, intake["normalized_text"].split()),
        "audio_available": bool(intake["audio_path"]),
        "audio_highlight": bool(intake["audio_path"]) and (low_conf or intake["status"] == ESCALATED or bool(intake["is_red_flag"])),
        "retry_count": intake["retry_count"], "consent_given": bool(intake["consent_given"]),
        "created_at": intake["created_at"], "checkin_cutoff_at": intake["checkin_cutoff_at"],
        "emergency_acked_at": intake["emergency_acked_at"], "brief": _brief(intake),
    }


def counter_queue(conn: sqlite3.Connection, settings: Settings) -> dict[str, list[dict[str, Any]]]:
    today = _today()

    def q(sql: str, args: tuple) -> list[dict[str, Any]]:
        return [intake_card(dict(r), settings) for r in conn.execute(sql, args).fetchall()]

    return {
        "emergencies": q("SELECT * FROM intakes WHERE status=? AND emergency_acked_at IS NULL ORDER BY created_at DESC",
                         (EMERGENCY,)),
        "drafts": q("SELECT * FROM intakes WHERE status=? AND service_date=? ORDER BY id", (DRAFT, today)),
        "prebooked": q("SELECT * FROM intakes WHERE status=? AND service_date=? ORDER BY id", (PRE_BOOKED, today)),
        "escalated": q("SELECT * FROM intakes WHERE status=? AND service_date=? ORDER BY id", (ESCALATED, today)),
    }


def cabin_queues(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Current same-day patients waiting or being seen in each active doctor's cabin."""
    rows = conn.execute(
        "SELECT u.id doctor_id, u.name doctor_name, u.opd_code, COALESCE(t.room_number,u.room_number) room_number, "
        "u.duty_status, u.active, "
        "COUNT(t.id) queue_count FROM users u LEFT JOIN tokens t ON t.doctor_user_id=u.id "
        "AND t.service_date=? AND t.status IN (?,?,?) WHERE u.role='DOCTOR' "
        "AND u.room_number IS NOT NULL GROUP BY u.id, COALESCE(t.room_number,u.room_number) "
        "ORDER BY u.opd_code, room_number, u.id",
        (_today(), WAITING, CALLING, IN_CONSULT),
    ).fetchall()
    out = [dict(r) for r in rows]
    configured = {r["opd_code"] for r in rows}
    configured_rooms = {(r["opd_code"], r["room_number"]) for r in rows}
    # Preserve visibility of legacy/department-routed tokens and departments without configured doctor accounts.
    legacy = conn.execute(
        "SELECT t.opd_code, t.room_number, COUNT(*) queue_count FROM tokens t WHERE t.doctor_user_id IS NULL "
        "AND t.service_date=? AND t.status IN (?,?,?) GROUP BY t.opd_code, t.room_number",
        (_today(), WAITING, CALLING, IN_CONSULT),
    ).fetchall()
    legacy_rooms = {(r["opd_code"], r["room_number"]): int(r["queue_count"]) for r in legacy}
    for (code, room), count in legacy_rooms.items():
        if count and (code, room) not in configured_rooms:
            out.append({"doctor_id": None, "doctor_name": "Department queue", "opd_code": code,
                        "room_number": room, "duty_status": "IN_OPD", "queue_count": count})
    for opd in list_opds(conn):
        if opd["code"] in configured:
            continue
        out.append({"doctor_id": None, "doctor_name": opd["name_en"], "opd_code": opd["code"],
                    "room_number": opd["room_number"], "duty_status": opd["doctor_status"],
                    "queue_count": legacy_rooms.get((opd["code"], opd["room_number"]), 0)})
    return out


def family_lookup(conn: sqlite3.Connection, phone: str) -> list[dict[str, Any]]:
    out = []
    for p in conn.execute("SELECT * FROM patients WHERE phone=? ORDER BY name", (phone,)).fetchall():
        visits = []
        for v in conn.execute("SELECT * FROM intakes WHERE patient_id=? AND status=? ORDER BY confirmed_at DESC LIMIT 5",
                              (p["id"], CONFIRMED)).fetchall():
            summ = _loads(v["llm_summary_json"], None)
            visits.append({"date": v["service_date"], "ref_code": v["ref_code"], "opd": v["final_opd"],
                           "summary": (summ or {}).get("chief_complaint") or qs.answers_text(_loads(v["answers_json"], {}))})
        out.append({"patient_id": p["id"], "name": p["name"], "age": p["age"], "gender": p["gender"], "visits": visits})
    return out


def _token_brief(t: dict[str, Any]) -> dict[str, Any]:
    return {"token_id": t["id"], "token_number": t["token_number"], "bucket": t["queue_bucket"],
            "priority_reason": t["priority_reason"], "recall_count": t["recall_count"],
            "recalls_label": f"Recalls: {t['recall_count']}/{MAX_RECALLS}", "referral_depth": t["referral_depth"],
            "status": t["status"], "checked_in_at": t["checked_in_at"]}


def doctor_state(conn: sqlite3.Connection, settings: Settings, opd_code: str,
                 doctor_id: int | None = None) -> dict[str, Any]:
    opd = get_opd(conn, opd_code)
    opd_view = opd_public(opd)
    if doctor_id is not None:
        doctor = conn.execute("SELECT name, room_number, duty_status FROM users WHERE id=? AND role='DOCTOR'",
                              (doctor_id,)).fetchone()
        if doctor:
            opd_view.update(room_number=doctor["room_number"], doctor_name=doctor["name"],
                            doctor_status=doctor["duty_status"])
    act = active_token(conn, opd_code, doctor_id)
    active = None
    if act:
        intake = get_intake(conn, act["intake_id"])
        active = {**_token_brief(act), "patient_name": intake["patient_name"], "patient_age": intake["patient_age"],
                  "gender": intake["gender"], "ref_code": intake["ref_code"], "brief": _brief(intake, act),
                  "next_stops": _loads(act["next_stop_markers"], []), "referral_note": act["referral_note"]}
    absent_sql = "SELECT * FROM tokens WHERE opd_code=? AND status=? AND service_date=?"
    absent_args: tuple[Any, ...] = (opd_code, ABSENT, _today())
    if doctor_id is not None:
        absent_sql += " AND doctor_user_id=?"
        absent_args += (doctor_id,)
    absent = [dict(r) for r in conn.execute(absent_sql + " ORDER BY id", absent_args).fetchall()]
    completed_sql = "SELECT COUNT(*) FROM tokens WHERE opd_code=? AND status=? AND service_date=?"
    completed_args: tuple[Any, ...] = (opd_code, COMPLETED, _today())
    if doctor_id is not None:
        completed_sql += " AND doctor_user_id=?"
        completed_args += (doctor_id,)
    completed = conn.execute(completed_sql, completed_args).fetchone()[0]
    return {
        "opd": opd_view, "active": active,
        "waiting": [_token_brief(t) for t in preview_order(conn, opd_code, doctor_id=doctor_id)],
        "absent": [{**_token_brief(t), "can_recall": t["recall_count"] < MAX_RECALLS} for t in absent],
        "completed_count": completed, "next_stop_options": NEXT_STOPS,
    }


def display_state(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Numeric tokens + rooms only. Never names or symptoms."""
    out = []
    for opd in list_opds(conn):
        act = active_token(conn, opd["code"])
        out.append({
            "opd_code": opd["code"], "name_hi": opd["name_hi"], "name_en": opd["name_en"],
            "room_number": opd["room_number"], "line_color": opd["line_color"], "doctor_status": opd["doctor_status"],
            "now_serving": act["token_number"] if act else None,
            "up_next": [t["token_number"] for t in preview_order(conn, opd["code"], 3)],
        })
    return out


def resolve_track(conn: sqlite3.Connection, slug: str) -> dict[str, Any] | None:
    """Zero-PII tracker. Follows referral links so the same QR keeps working after a cross-OPD referral."""
    t = row(conn.execute("SELECT * FROM tokens WHERE track_slug=?", (slug,)).fetchone())
    if t is None:
        intake = row(conn.execute("SELECT * FROM intakes WHERE track_slug=?", (slug,)).fetchone())
        if not intake:
            return None
        opd = get_opd(conn, intake["suggested_opd"] or "MED")
        state = {PRE_BOOKED: "PRE_BOOKED", EXPIRED: "LAPSED"}.get(intake["status"], "NOT_CHECKED_IN")
        return {"stage": state, "token_number": None, "room_number": opd["room_number"], "opd_code": opd["code"],
                "opd_name_en": opd["name_en"], "opd_name_hi": opd["name_hi"], "wayfinding_hi": opd["wayfinding_hi"],
                "doctor_status": opd["doctor_status"], "patients_ahead": None,
                "checkin_cutoff_at": intake["checkin_cutoff_at"], "next_stops": [], "referral": None}
    origin = t
    chain = [t]
    seen = {t["id"]}
    while True:
        child = row(conn.execute("SELECT * FROM tokens WHERE parent_token_id=? ORDER BY id DESC LIMIT 1", (t["id"],)).fetchone())
        if not child or child["id"] in seen:
            break
        seen.add(child["id"])
        t = child
        chain.append(t)
    opd = get_opd(conn, t["opd_code"])
    ahead = None
    if t["status"] == WAITING:
        order = [x["id"] for x in preview_order(conn, t["opd_code"])]
        ahead = order.index(t["id"]) if t["id"] in order else None
    elif t["status"] in ACTIVE_TOKEN:
        ahead = 0
    markers = []
    for tok in chain:
        markers += [m for m in _loads(tok["next_stop_markers"], []) if m not in markers]
    referral = None
    if t["id"] != origin["id"]:
        referral = {"from_opd": get_token(conn, t["parent_token_id"])["opd_code"], "to_opd": t["opd_code"],
                    "next_day": bool(t["is_next_day_priority"]), "note_present": bool(t["referral_note"])}
    from .services import pharmacy  # local import: services import state_machine
    doctor_status = opd["doctor_status"]
    if t["doctor_user_id"] is not None:
        doctor = conn.execute("SELECT duty_status, active FROM users WHERE id=?", (t["doctor_user_id"],)).fetchone()
        if doctor:
            doctor_status = doctor["duty_status"] if doctor["active"] else "CLOSED"
    return {"stage": t["status"], "token_number": t["token_number"] or None, "room_number": t["room_number"],
            "doctor_id": t["doctor_user_id"], "doctor_name": t["doctor_name"],
            "opd_code": t["opd_code"], "opd_name_en": opd["name_en"], "opd_name_hi": opd["name_hi"],
            "wayfinding_hi": opd["wayfinding_hi"], "doctor_status": doctor_status,
            "patients_ahead": ahead, "next_stops": markers, "referral": referral,
            "service_date": t["service_date"], "pharmacy": pharmacy.public_status(conn, t["id"])}


def admin_metrics(conn: sqlite3.Connection, settings: Settings) -> dict[str, Any]:
    today = _today()
    depth = {}
    for opd in list_opds(conn):
        counts = {r["status"]: r["n"] for r in conn.execute(
            "SELECT status, COUNT(*) n FROM tokens WHERE opd_code=? AND service_date=? GROUP BY status",
            (opd["code"], today)).fetchall()}
        avg = conn.execute(
            "SELECT AVG((julianday(called_at) - julianday(checked_in_at)) * 1440.0), COUNT(*) FROM tokens "
            "WHERE opd_code=? AND service_date=? AND called_at IS NOT NULL", (opd["code"], today)).fetchone()
        depth[opd["code"]] = {
            "waiting": counts.get(WAITING, 0), "in_consult": counts.get(CALLING, 0) + counts.get(IN_CONSULT, 0),
            "absent": counts.get(ABSENT, 0), "completed": counts.get(COMPLETED, 0),
            "avg_wait_min": round(avg[0], 1) if avg[0] is not None else None, "called_count": avg[1],
            "doctor_status": opd["doctor_status"],
        }
    channels = {r["source"]: r["n"] for r in conn.execute(
        "SELECT source, COUNT(*) n FROM intakes WHERE service_date=? AND status != ? GROUP BY source",
        (today, IN_PROGRESS)).fetchall()}
    rf_by_channel = {r["source"]: r["n"] for r in conn.execute(
        "SELECT source, COUNT(*) n FROM intakes WHERE service_date=? AND is_red_flag=1 GROUP BY source", (today,)).fetchall()}
    rf_by_rule = {r["red_flag_source"]: r["n"] for r in conn.execute(
        "SELECT red_flag_source, COUNT(*) n FROM intakes WHERE service_date=? AND is_red_flag=1 GROUP BY red_flag_source",
        (today,)).fetchall()}
    conf = conn.execute("SELECT COUNT(*), COALESCE(SUM(opd_overridden),0) FROM intakes WHERE service_date=? "
                        "AND confirmed_at IS NOT NULL", (today,)).fetchone()
    llm = {r["llm_status"]: r["n"] for r in conn.execute(
        "SELECT llm_status, COUNT(*) n FROM intakes WHERE service_date=? GROUP BY llm_status", (today,)).fetchall()}
    audio = conn.execute("SELECT COUNT(*), COALESCE(SUM(size_bytes),0), MIN(created_at) FROM audio_clips").fetchone()
    return {
        "service_date": today,
        "queue_depth": depth,
        "wait_time_note": "Average wait = called_at - checked_in_at (from counter check-in, not booking time).",
        "channel_split": {s: channels.get(s, 0) for s in ("KIOSK", "PHONE", "WEB", "MANUAL")},
        "red_flags": {"total": sum(rf_by_channel.values()), "by_channel": rf_by_channel, "by_source": rf_by_rule},
        "override": {"confirmed": conf[0], "overridden": conf[1],
                     "override_rate": round(conf[1] / conf[0], 3) if conf[0] else None,
                     "note": "Override Rate — not true clinical accuracy; periodic doctor sample audit required."},
        "llm_status": llm,
        "retention": {"audio_clips": audio[0], "audio_bytes": audio[1], "oldest_clip_at": audio[2],
                      "policy_days": settings.retention_days},
    }
