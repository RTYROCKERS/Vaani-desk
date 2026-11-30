"""Pharmacy: prescriptions (doctor), dispensing + delivery (pharmacy staff), patient delivery request.

Privacy: the public tracker only ever sees the order STATUS (never medicines, address or phone). The full
order, with the patient's name/phone/address, is staff-only behind the PIN. Delivery addresses are cleared by
the retention worker after RETENTION_DAYS.
"""
from __future__ import annotations

import json
import sqlite3
from typing import Any

from fastapi import HTTPException

from .. import clock

STATUSES = ("PENDING", "OUT_FOR_DELIVERY", "SUPPLIED")


def order(conn: sqlite3.Connection, token_id: int) -> dict[str, Any]:
    token = conn.execute("""SELECT t.*, i.patient_name, i.patient_age, i.gender, i.phone,
        i.patient_id, i.final_opd, i.confirmed_at, p.name AS profile_name, p.phone AS profile_phone,
        p.age AS profile_age, p.gender AS profile_gender
        FROM tokens t JOIN intakes i ON i.id=t.intake_id LEFT JOIN patients p ON p.id=t.patient_id
        WHERE t.id=?""", (token_id,)).fetchone()
    if not token:
        raise HTTPException(404, detail={"code": "invalid_token", "message": "Token not found"})
    row = conn.execute("SELECT * FROM pharmacy_orders WHERE token_id=?", (token_id,)).fetchone()
    items = []
    if row:
        items = [dict(x) for x in conn.execute("SELECT * FROM pharmacy_items WHERE order_id=? ORDER BY id", (row["id"],))]
    return {"token": dict(token), "order": dict(row) if row else None, "items": items}


def staff_view(data: dict[str, Any]) -> dict[str, Any]:
    """Full order for staff screens (PIN-protected routes only)."""
    t, o = data["token"], data["order"]
    addr = None
    if o and o.get("delivery_address_json"):
        try:
            addr = json.loads(o["delivery_address_json"])
        except ValueError:
            addr = None
    order_out = {k: v for k, v in o.items() if k != "delivery_address_json"} if o else None
    return {"token": {"id": t["id"], "token_number": t["token_number"], "opd_code": t["opd_code"],
                      "patient_name": t["patient_name"] or t["profile_name"] or "",
                      "age": t["patient_age"] if t["patient_age"] is not None else t["profile_age"],
                      "gender": t["gender"] or t["profile_gender"] or "", "phone": t["phone"] or t["profile_phone"] or "",
                      "doctor_name": o["doctor_name"] if o else "", "visit_date": t["service_date"]},
            "status": o["status"] if o else "NONE", "order": order_out, "delivery_address": addr,
            "items": data["items"], "locked": bool(o and o["status"] != "PENDING")}


def public_status(conn: sqlite3.Connection, token_id: int) -> dict[str, Any] | None:
    """What the patient's QR tracker may show: status only. No medicines, no address, no phone."""
    o = conn.execute("SELECT status, fulfilment, payment_status, grand_total, delivery_address_json "
                     "FROM pharmacy_orders WHERE token_id=?", (token_id,)).fetchone()
    if not o:
        return None
    return {"status": o["status"], "fulfilment": o["fulfilment"], "payment_status": o["payment_status"],
            "amount_due": o["grand_total"] if o["status"] != "PENDING" and o["payment_status"] != "PAID" else None,
            "delivery_requested": bool(o["delivery_address_json"])}


def save_prescription(conn: sqlite3.Connection, token_id: int, doctor_name: str, items: list[Any]) -> dict[str, Any]:
    now = clock.ts()
    data = order(conn, token_id)
    if data["order"] and data["order"]["status"] != "PENDING":
        raise HTTPException(409, detail={"code": "order_locked",
                                         "message": "Prescription cannot change after dispensing begins"})
    if data["order"]:
        oid = data["order"]["id"]
        conn.execute("DELETE FROM pharmacy_items WHERE order_id=?", (oid,))
        conn.execute("UPDATE pharmacy_orders SET doctor_name=?, updated_at=? WHERE id=?", (doctor_name, now, oid))
    else:
        cur = conn.execute("INSERT INTO pharmacy_orders(token_id,doctor_name,created_at,updated_at) VALUES(?,?,?,?)",
                           (token_id, doctor_name, now, now))
        oid = cur.lastrowid
    conn.executemany("INSERT INTO pharmacy_items(order_id,medicine_name,dosage,frequency,duration,prescribed_quantity,"
                     "doctor_notes) VALUES(?,?,?,?,?,?,?)",
                     [(oid, x.medicine_name, x.dosage, x.frequency, x.duration, x.quantity, x.doctor_notes) for x in items])
    return staff_view(order(conn, token_id))
