"""Emergency case and dispatch operations. Resource changes are transactional; messaging is best-effort."""
from __future__ import annotations

import secrets
import sqlite3
from typing import Any

from fastapi import HTTPException

from .. import clock, state_machine as sm


def _case(conn: sqlite3.Connection, case_id: int) -> dict[str, Any]:
    row = conn.execute("""SELECT c.*, a.unit_code AS ambulance_code, a.status AS ambulance_status, a.eta AS ambulance_eta,
        r.room_code, r.room_type, r.status AS room_status, d.name AS doctor_name, d.specialty AS doctor_specialty,
        d.phone AS doctor_phone FROM emergency_cases c
        LEFT JOIN emergency_ambulances a ON a.id=c.ambulance_id
        LEFT JOIN emergency_rooms r ON r.id=c.room_id LEFT JOIN emergency_doctors d ON d.id=c.doctor_id
        WHERE c.id=?""", (case_id,)).fetchone()
    if not row:
        raise HTTPException(404, detail={"code": "case_not_found", "message": "Emergency case not found"})
    return dict(row)


def list_active(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    ids = conn.execute("SELECT id FROM emergency_cases WHERE status='ACTIVE' ORDER BY created_at").fetchall()
    return [_case(conn, x["id"]) for x in ids]


def resources(conn: sqlite3.Connection) -> dict[str, list[dict[str, Any]]]:
    return {
        "ambulances": [dict(r) for r in conn.execute("SELECT * FROM emergency_ambulances ORDER BY id")],
        "rooms": [dict(r) for r in conn.execute("SELECT * FROM emergency_rooms ORDER BY id")],
        "doctors": [dict(r) for r in conn.execute("SELECT * FROM emergency_doctors ORDER BY id")],
    }


def create_case(conn: sqlite3.Connection, *, name: str, phone: str, address: str,
                token_slug: str | None) -> dict[str, Any]:
    token_id = intake_id = None
    if token_slug:
        token = conn.execute("SELECT id,intake_id FROM tokens WHERE track_slug=?", (token_slug,)).fetchone()
        if token:
            token_id, intake_id = token["id"], token["intake_id"]
        else:
            intake = conn.execute("SELECT id FROM intakes WHERE track_slug=?", (token_slug,)).fetchone()
            if not intake:
                raise HTTPException(404, detail={"code": "token_not_found", "message": "Patient token was not found"})
            intake_id = intake["id"]
    if intake_id:
        intake = conn.execute("SELECT patient_name,phone FROM intakes WHERE id=?", (intake_id,)).fetchone()
        name = name or (intake["patient_name"] if intake else "") or "Patient"
        phone = phone or (intake["phone"] if intake else "") or ""
    phone = sm.normalize_phone(phone, required=True) or ""
    now = clock.ts()
    ref = "EM-" + secrets.token_hex(4).upper()
    cur = conn.execute("""INSERT INTO emergency_cases(case_ref,token_id,intake_id,patient_name,phone,pickup_address,
        status,whatsapp_status,created_at,updated_at) VALUES(?,?,?,?,?,?,'ACTIVE','QUEUED',?,?)""",
        (ref, token_id, intake_id, name.strip(), phone, address.strip(), now, now))
    return _case(conn, cur.lastrowid)


def _active_case(conn: sqlite3.Connection, case_id: int) -> dict[str, Any]:
    case = _case(conn, case_id)
    if case["status"] != "ACTIVE":
        raise HTTPException(409, detail={"code": "case_closed", "message": "This emergency case is already resolved"})
    return case


def _queue_message(conn: sqlite3.Connection, case_id: int, now: str) -> str:
    attempt = secrets.token_urlsafe(12)
    conn.execute("""UPDATE emergency_cases SET whatsapp_status='QUEUED', whatsapp_error=NULL,
        whatsapp_attempt_id=?, whatsapp_updated_at=?, updated_at=? WHERE id=?""", (attempt, now, now, case_id))
    return attempt


def update_address(conn: sqlite3.Connection, case_id: int, address: str) -> tuple[dict[str, Any], str]:
    _active_case(conn, case_id); now = clock.ts()
    conn.execute("UPDATE emergency_cases SET pickup_address=?,updated_at=? WHERE id=?", (address.strip(), now, case_id))
    attempt = _queue_message(conn, case_id, now)
    return _case(conn, case_id), attempt


def assign_first_ambulance(conn: sqlite3.Connection, case_id: int) -> tuple[dict[str, Any], str]:
    case = _active_case(conn, case_id)
    if case["ambulance_id"]:
        raise HTTPException(409, detail={"code": "ambulance_already_assigned", "message": "An ambulance is already assigned to this case"})
    unit = conn.execute("SELECT * FROM emergency_ambulances WHERE status='AVAILABLE' ORDER BY id LIMIT 1").fetchone()
    if not unit:
        raise HTTPException(409, detail={"code": "no_ambulance_available", "message": "No available ambulance is registered"})
    now = clock.ts()
    changed = conn.execute("UPDATE emergency_ambulances SET status='DISPATCHED',updated_at=? WHERE id=? AND status='AVAILABLE'",
                           (now, unit["id"]))
    if changed.rowcount != 1:
        raise HTTPException(409, detail={"code": "ambulance_unavailable", "message": "Ambulance was assigned to another case; retry"})
    conn.execute("UPDATE emergency_cases SET ambulance_id=?,updated_at=? WHERE id=? AND status='ACTIVE'",
                 (unit["id"], now, case_id))
    attempt = _queue_message(conn, case_id, now)
    return _case(conn, case_id), attempt


def assign_room(conn: sqlite3.Connection, case_id: int, room_id: int, status: str) -> tuple[dict[str, Any], str]:
    case = _active_case(conn, case_id)
    room = conn.execute("SELECT * FROM emergency_rooms WHERE id=?", (room_id,)).fetchone()
    if not room:
        raise HTTPException(404, detail={"code": "room_not_found", "message": "Room not found"})
    if room["status"] != "AVAILABLE" and room_id != case["room_id"]:
        raise HTTPException(409, detail={"code": "room_unavailable", "message": "Room is already reserved or preparing"})
    now = clock.ts()
    if case["room_id"] and case["room_id"] != room_id:
        conn.execute("UPDATE emergency_rooms SET status='AVAILABLE',updated_at=? WHERE id=?", (now, case["room_id"]))
    conn.execute("UPDATE emergency_rooms SET status=?,updated_at=? WHERE id=?", (status, now, room_id))
    conn.execute("UPDATE emergency_cases SET room_id=?,updated_at=? WHERE id=?", (room_id, now, case_id))
    attempt = _queue_message(conn, case_id, now)
    return _case(conn, case_id), attempt


def assign_doctor(conn: sqlite3.Connection, case_id: int, doctor_id: int) -> tuple[dict[str, Any], str]:
    case = _active_case(conn, case_id)
    doctor = conn.execute("SELECT * FROM emergency_doctors WHERE id=?", (doctor_id,)).fetchone()
    if not doctor:
        raise HTTPException(404, detail={"code": "doctor_not_found", "message": "Doctor not found"})
    if doctor["status"] != "AVAILABLE" and doctor_id != case["doctor_id"]:
        raise HTTPException(409, detail={"code": "doctor_unavailable", "message": "Doctor is already assigned"})
    now = clock.ts()
    if case["doctor_id"] and case["doctor_id"] != doctor_id:
        conn.execute("UPDATE emergency_doctors SET status='AVAILABLE',updated_at=? WHERE id=?", (now, case["doctor_id"]))
    conn.execute("UPDATE emergency_doctors SET status='ASSIGNED',updated_at=? WHERE id=?", (now, doctor_id))
    conn.execute("UPDATE emergency_cases SET doctor_id=?,updated_at=? WHERE id=?", (doctor_id, now, case_id))
    attempt = _queue_message(conn, case_id, now)
    return _case(conn, case_id), attempt


def resolve_case(conn: sqlite3.Connection, case_id: int) -> dict[str, Any]:
    case = _active_case(conn, case_id); now = clock.ts()
    if case["ambulance_id"]:
        conn.execute("UPDATE emergency_ambulances SET status='AVAILABLE',updated_at=? WHERE id=?", (now, case["ambulance_id"]))
    if case["room_id"]:
        conn.execute("UPDATE emergency_rooms SET status='AVAILABLE',updated_at=? WHERE id=?", (now, case["room_id"]))
    if case["doctor_id"]:
        conn.execute("UPDATE emergency_doctors SET status='AVAILABLE',updated_at=? WHERE id=?", (now, case["doctor_id"]))
    conn.execute("UPDATE emergency_cases SET status='RESOLVED',resolved_at=?,updated_at=? WHERE id=? AND status='ACTIVE'",
                 (now, now, case_id))
    return _case(conn, case_id)


def notification_payload(case: dict[str, Any]) -> dict[str, Any]:
    return {"messaging_product": "whatsapp", "to": "91" + case["phone"], "type": "template",
            "template": {"name": case["whatsapp_template"], "language": {"code": case["whatsapp_language"]},
                "components": [{"type": "body", "parameters": [
                    {"type": "text", "text": case.get("room_code") or "Pending"},
                    {"type": "text", "text": case.get("room_status") or "Pending"},
                    {"type": "text", "text": case.get("doctor_name") or "Pending"},
                    {"type": "text", "text": case.get("doctor_specialty") or "Pending"},
                    {"type": "text", "text": case.get("ambulance_code") or "Pending"},
                    {"type": "text", "text": case.get("ambulance_status") or "Pending"},
                    {"type": "text", "text": case.get("ambulance_eta") or "Pending"},
                    {"type": "text", "text": case["pickup_address"]},
                ]}]}}

