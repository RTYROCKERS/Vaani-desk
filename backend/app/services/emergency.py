"""Emergency ambulance cases (ported from the f-santosh branch, reworked).

Resource changes are transactional; WhatsApp messaging is best-effort and tracked durably per attempt.
On-call doctors are accounts (role DOCTOR, on_call=1) — their AVAILABLE / ASSIGNED state is users.emergency_status.

Ambulance trip, one step at a time (the desk may skip forward, never back):
    DISPATCHED → ON_THE_WAY → ARRIVED_AT_PICKUP → TRANSPORTING → AT_HOSPITAL
The public status page (/emergency/case/<slug>) sees only: reference, trip status, unit code, ETA, room readiness
and whether a doctor is assigned — never names, phone numbers or the address."""
from __future__ import annotations

import secrets
import sqlite3
from typing import Any

from .. import clock
from .. import state_machine as sm
from ..state_machine import DomainError

TRIP_STEPS = ("DISPATCHED", "ON_THE_WAY", "ARRIVED_AT_PICKUP", "TRANSPORTING", "AT_HOSPITAL")
ROOM_STATUSES = ("PREPARING", "RESERVED")
DEMO_AMBULANCES = ("AMB-01", "AMB-02", "AMB-03")
DEMO_ROOMS = (("ER-1", "WARD"), ("ER-2", "WARD"), ("ICU-1", "ICU"))


def _case(conn: sqlite3.Connection, case_id: int) -> dict[str, Any]:
    row = conn.execute(
        """SELECT c.*, a.unit_code AS ambulance_code, a.status AS ambulance_status,
                  r.room_code, r.room_type, r.status AS room_status,
                  u.user_code AS doctor_code, u.name AS doctor_name, u.opd_code AS doctor_opd
           FROM emergency_cases c
           LEFT JOIN emergency_ambulances a ON a.id = c.ambulance_id
           LEFT JOIN emergency_rooms r ON r.id = c.room_id
           LEFT JOIN users u ON u.id = c.doctor_user_id
           WHERE c.id=?""", (case_id,)).fetchone()
    if not row:
        raise DomainError("case_not_found", "Emergency case not found", 404)
    return dict(row)


def get_by_slug(conn: sqlite3.Connection, slug: str) -> dict[str, Any]:
    r = conn.execute("SELECT id FROM emergency_cases WHERE public_slug=?", (slug,)).fetchone()
    if not r:
        raise DomainError("case_not_found", "Emergency case not found", 404)
    return _case(conn, r["id"])


def public_view(case: dict[str, Any]) -> dict[str, Any]:
    """Everything the patient's family may see on the open link (no PII)."""
    return {"case_ref": case["case_ref"], "status": case["status"], "trip_status": case["trip_status"],
            "ambulance_code": case.get("ambulance_code"), "eta_minutes": case["eta_minutes"],
            "room_ready": case.get("room_status") in ROOM_STATUSES,
            "room_status": case.get("room_status") if case.get("room_id") else None,
            "doctor_assigned": bool(case["doctor_user_id"]), "updated_at": case["updated_at"],
            "dispatch_phone": "108"}


def list_active(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Newest first: the desk's top card is always the latest call."""
    ids = conn.execute("SELECT id FROM emergency_cases WHERE status='ACTIVE' ORDER BY id DESC").fetchall()
    return [_case(conn, x["id"]) for x in ids]


def cases_for_doctor(conn: sqlite3.Connection, user_id: int) -> list[dict[str, Any]]:
    ids = conn.execute("SELECT id FROM emergency_cases WHERE status='ACTIVE' AND doctor_user_id=? ORDER BY id DESC",
                       (user_id,)).fetchall()
    return [_case(conn, x["id"]) for x in ids]


def on_call_doctors(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    return [dict(r) for r in conn.execute(
        "SELECT id, user_code, name, opd_code, emergency_status AS status FROM users "
        "WHERE role='DOCTOR' AND on_call=1 AND active=1 ORDER BY user_code")]


def resources(conn: sqlite3.Connection) -> dict[str, list[dict[str, Any]]]:
    return {
        "ambulances": [dict(r) for r in conn.execute("SELECT * FROM emergency_ambulances ORDER BY id")],
        "rooms": [dict(r) for r in conn.execute("SELECT * FROM emergency_rooms ORDER BY id")],
        "doctors": on_call_doctors(conn),
    }


def seed_demo_resources(conn: sqlite3.Connection) -> None:
    now = clock.ts()
    for code in DEMO_AMBULANCES:
        conn.execute("INSERT OR IGNORE INTO emergency_ambulances(unit_code, updated_at) VALUES (?,?)", (code, now))
    for code, kind in DEMO_ROOMS:
        conn.execute("INSERT OR IGNORE INTO emergency_rooms(room_code, room_type, updated_at) VALUES (?,?,?)",
                     (code, kind, now))


def add_ambulance(conn: sqlite3.Connection, unit_code: str) -> dict[str, Any]:
    try:
        cur = conn.execute("INSERT INTO emergency_ambulances(unit_code, updated_at) VALUES (?,?)",
                           (unit_code.strip().upper(), clock.ts()))
    except sqlite3.IntegrityError as exc:
        raise DomainError("duplicate_ambulance", "That ambulance unit already exists", 409) from exc
    return dict(conn.execute("SELECT * FROM emergency_ambulances WHERE id=?", (cur.lastrowid,)).fetchone())


def add_room(conn: sqlite3.Connection, room_code: str, room_type: str) -> dict[str, Any]:
    try:
        cur = conn.execute("INSERT INTO emergency_rooms(room_code, room_type, updated_at) VALUES (?,?,?)",
                           (room_code.strip().upper(), room_type, clock.ts()))
    except sqlite3.IntegrityError as exc:
        raise DomainError("duplicate_room", "That room already exists", 409) from exc
    return dict(conn.execute("SELECT * FROM emergency_rooms WHERE id=?", (cur.lastrowid,)).fetchone())


def create_case(conn: sqlite3.Connection, *, name: str, phone: str, address: str, token_slug: str | None,
                user: dict[str, Any] | None = None) -> dict[str, Any]:
    token_id = intake_id = None
    if token_slug:
        token = conn.execute("SELECT id, intake_id FROM tokens WHERE track_slug=?", (token_slug,)).fetchone()
        if token:
            token_id, intake_id = token["id"], token["intake_id"]
        else:
            intake = conn.execute("SELECT id FROM intakes WHERE track_slug=?", (token_slug,)).fetchone()
            if not intake:
                raise DomainError("token_not_found", "Patient token was not found", 404)
            intake_id = intake["id"]
    if intake_id:
        intake = conn.execute("SELECT patient_name, phone FROM intakes WHERE id=?", (intake_id,)).fetchone()
        name = name or (intake["patient_name"] if intake else "") or ""
        phone = phone or (intake["phone"] if intake else "") or ""
    if user and user["role"] == "CLIENT":  # logged-in household: its own verified phone and name
        name = name or user["name"]
        phone = phone or user["phone"] or ""
    phone = sm.normalize_phone(phone, required=True) or ""
    now = clock.ts()
    ref = "EM-" + secrets.token_hex(3).upper()
    cur = conn.execute(
        """INSERT INTO emergency_cases(case_ref, public_slug, token_id, intake_id, user_id, patient_name, phone,
           pickup_address, status, whatsapp_status, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,'ACTIVE','QUEUED',?,?)""",
        (ref, sm.new_slug(), token_id, intake_id, user["id"] if user and user["role"] == "CLIENT" else None,
         (name or "Patient").strip()[:80], phone, address.strip(), now, now))
    return _case(conn, cur.lastrowid)


def _active_case(conn: sqlite3.Connection, case_id: int) -> dict[str, Any]:
    case = _case(conn, case_id)
    if case["status"] != "ACTIVE":
        raise DomainError("case_closed", "This emergency case is already resolved", 409)
    return case


def queue_message(conn: sqlite3.Connection, case_id: int, now: str | None = None) -> str:
    """New WhatsApp attempt: only the latest attempt may record its outcome (older sends are ignored)."""
    now = now or clock.ts()
    attempt = secrets.token_urlsafe(12)
    conn.execute("""UPDATE emergency_cases SET whatsapp_status='QUEUED', whatsapp_error=NULL,
        whatsapp_attempt_id=?, whatsapp_updated_at=?, updated_at=? WHERE id=?""", (attempt, now, now, case_id))
    return attempt


def acknowledge(conn: sqlite3.Connection, case_id: int) -> dict[str, Any]:
    _active_case(conn, case_id)
    conn.execute("UPDATE emergency_cases SET acknowledged_at=COALESCE(acknowledged_at, ?) WHERE id=?",
                 (clock.ts(), case_id))
    return _case(conn, case_id)


def update_address(conn: sqlite3.Connection, case_id: int, address: str) -> tuple[dict[str, Any], str]:
    _active_case(conn, case_id)
    now = clock.ts()
    conn.execute("UPDATE emergency_cases SET pickup_address=?, updated_at=? WHERE id=?", (address.strip(), now, case_id))
    return _case(conn, case_id), queue_message(conn, case_id, now)


def assign_ambulance(conn: sqlite3.Connection, case_id: int, ambulance_id: int | None = None,
                     eta_minutes: int | None = None) -> tuple[dict[str, Any], str]:
    case = _active_case(conn, case_id)
    if case["ambulance_id"]:
        raise DomainError("ambulance_already_assigned", "An ambulance is already assigned to this case", 409)
    if ambulance_id:
        unit = conn.execute("SELECT * FROM emergency_ambulances WHERE id=?", (ambulance_id,)).fetchone()
        if not unit:
            raise DomainError("ambulance_not_found", "Ambulance not found", 404)
    else:
        unit = conn.execute("SELECT * FROM emergency_ambulances WHERE status='AVAILABLE' ORDER BY id LIMIT 1").fetchone()
        if not unit:
            raise DomainError("no_ambulance_available", "No ambulance is free. Add one in Setup or call 108.", 409)
    now = clock.ts()
    changed = conn.execute("UPDATE emergency_ambulances SET status='DISPATCHED', updated_at=? WHERE id=? "
                           "AND status='AVAILABLE'", (now, unit["id"]))
    if changed.rowcount != 1:
        raise DomainError("ambulance_unavailable", "That ambulance is already out on another case", 409)
    conn.execute("UPDATE emergency_cases SET ambulance_id=?, trip_status='DISPATCHED', eta_minutes=?, "
                 "trip_updated_at=?, acknowledged_at=COALESCE(acknowledged_at, ?), updated_at=? "
                 "WHERE id=? AND status='ACTIVE'", (unit["id"], eta_minutes, now, now, now, case_id))
    return _case(conn, case_id), queue_message(conn, case_id, now)


def set_trip(conn: sqlite3.Connection, case_id: int, trip_status: str | None = None,
             eta_minutes: int | None = None) -> tuple[dict[str, Any], str]:
    """One tap per step (forward only); ETA quick buttons set minutes. Either or both may change."""
    case = _active_case(conn, case_id)
    if not case["ambulance_id"]:
        raise DomainError("no_ambulance", "Assign an ambulance first", 409)
    new_status = case["trip_status"]
    if trip_status is not None:
        if trip_status not in TRIP_STEPS:
            raise DomainError("invalid_trip_status", "Unknown ambulance status", 422)
        if TRIP_STEPS.index(trip_status) < TRIP_STEPS.index(case["trip_status"] or "DISPATCHED"):
            raise DomainError("trip_backwards", "The ambulance status can only move forward", 409)
        new_status = trip_status
    eta = case["eta_minutes"] if eta_minutes is None else eta_minutes
    if new_status in ("ARRIVED_AT_PICKUP", "AT_HOSPITAL") and eta_minutes is None:
        eta = None if new_status == "AT_HOSPITAL" else 0
    now = clock.ts()
    conn.execute("UPDATE emergency_cases SET trip_status=?, eta_minutes=?, trip_updated_at=?, updated_at=? "
                 "WHERE id=?", (new_status, eta, now, now, case_id))
    return _case(conn, case_id), queue_message(conn, case_id, now)


def assign_room(conn: sqlite3.Connection, case_id: int, room_id: int | None, status: str) -> tuple[dict[str, Any], str]:
    case = _active_case(conn, case_id)
    if room_id:
        room = conn.execute("SELECT * FROM emergency_rooms WHERE id=?", (room_id,)).fetchone()
        if not room:
            raise DomainError("room_not_found", "Room not found", 404)
    else:  # one tap: first free room
        room = conn.execute("SELECT * FROM emergency_rooms WHERE status='AVAILABLE' ORDER BY "
                            "CASE room_type WHEN 'ICU' THEN 1 ELSE 0 END, id LIMIT 1").fetchone()
        if not room:
            raise DomainError("no_room_available", "No room is free. Add one in Setup.", 409)
    if room["status"] != "AVAILABLE" and room["id"] != case["room_id"]:
        raise DomainError("room_unavailable", "Room is already reserved or being prepared", 409)
    now = clock.ts()
    if case["room_id"] and case["room_id"] != room["id"]:
        conn.execute("UPDATE emergency_rooms SET status='AVAILABLE', updated_at=? WHERE id=?", (now, case["room_id"]))
    conn.execute("UPDATE emergency_rooms SET status=?, updated_at=? WHERE id=?", (status, now, room["id"]))
    conn.execute("UPDATE emergency_cases SET room_id=?, updated_at=? WHERE id=?", (room["id"], now, case_id))
    return _case(conn, case_id), queue_message(conn, case_id, now)


def assign_doctor(conn: sqlite3.Connection, case_id: int, doctor_user_id: int | None) -> tuple[dict[str, Any], str]:
    """Pick an on-call doctor (a DOCTOR account with on_call=1); without an id, the first free one."""
    case = _active_case(conn, case_id)
    base = "SELECT * FROM users WHERE role='DOCTOR' AND on_call=1 AND active=1"
    if doctor_user_id:
        doctor = conn.execute(base + " AND id=?", (doctor_user_id,)).fetchone()
        if not doctor:
            raise DomainError("doctor_not_on_call", "That doctor is not on call", 404)
    else:
        doctor = conn.execute(base + " AND emergency_status='AVAILABLE' ORDER BY user_code LIMIT 1").fetchone()
        if not doctor:
            raise DomainError("no_doctor_available", "No on-call doctor is free", 409)
    if doctor["emergency_status"] != "AVAILABLE" and doctor["id"] != case["doctor_user_id"]:
        raise DomainError("doctor_unavailable", "That doctor is already on another emergency", 409)
    now = clock.ts()
    if case["doctor_user_id"] and case["doctor_user_id"] != doctor["id"]:
        conn.execute("UPDATE users SET emergency_status='AVAILABLE' WHERE id=?", (case["doctor_user_id"],))
    conn.execute("UPDATE users SET emergency_status='ASSIGNED' WHERE id=?", (doctor["id"],))
    conn.execute("UPDATE emergency_cases SET doctor_user_id=?, updated_at=? WHERE id=?", (doctor["id"], now, case_id))
    return _case(conn, case_id), queue_message(conn, case_id, now)


def resolve_case(conn: sqlite3.Connection, case_id: int) -> dict[str, Any]:
    case = _active_case(conn, case_id)
    now = clock.ts()
    if case["ambulance_id"]:
        conn.execute("UPDATE emergency_ambulances SET status='AVAILABLE', updated_at=? WHERE id=?",
                     (now, case["ambulance_id"]))
    if case["room_id"]:
        conn.execute("UPDATE emergency_rooms SET status='AVAILABLE', updated_at=? WHERE id=?", (now, case["room_id"]))
    if case["doctor_user_id"]:
        conn.execute("UPDATE users SET emergency_status='AVAILABLE' WHERE id=?", (case["doctor_user_id"],))
    conn.execute("UPDATE emergency_cases SET status='RESOLVED', resolved_at=?, updated_at=? WHERE id=? "
                 "AND status='ACTIVE'", (now, now, case_id))
    return _case(conn, case_id)


def staff_view(case: dict[str, Any]) -> dict[str, Any]:
    """The desk's card (staff only: includes name, phone and address)."""
    keys = ("id", "case_ref", "public_slug", "status", "patient_name", "phone", "pickup_address", "acknowledged_at",
            "ambulance_id", "ambulance_code", "trip_status", "eta_minutes", "trip_updated_at", "room_id",
            "room_code", "room_type", "room_status", "doctor_user_id", "doctor_code", "doctor_name", "doctor_opd",
            "whatsapp_status", "whatsapp_error", "created_at", "updated_at", "resolved_at")
    return {k: case.get(k) for k in keys}


def doctor_view(case: dict[str, Any]) -> dict[str, Any]:
    """Red banner on the assigned doctor's console: what they need to get ready."""
    return {k: case.get(k) for k in ("id", "case_ref", "trip_status", "eta_minutes", "ambulance_code", "room_code",
                                       "room_type", "room_status", "pickup_address", "created_at")}


def whatsapp_lines(case: dict[str, Any], link: str) -> list[str]:
    trip = (case.get("trip_status") or "REQUESTED").replace("_", " ").title()
    eta = f"{case['eta_minutes']} min" if case.get("eta_minutes") is not None else "—"
    return [case["case_ref"], trip, case.get("ambulance_code") or "—", eta,
            case.get("room_code") or "—", "Yes" if case.get("doctor_user_id") else "Not yet", link]
