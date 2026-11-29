"""Doctor / door-attendant console (staff PIN)."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Path, Request

from .. import clock, flows
from .. import flows
from ..services import pharmacy
from .. import state_machine as sm
from ..models import PrescriptionBody, ReferBody, StatusBody
from ..models import PrescriptionBody, ReferBody, StatusBody
from .deps import get_hub, require_staff

router = APIRouter(prefix="/api/doctor", dependencies=[Depends(require_staff)])
OPD = Path(..., pattern=r"^(MED|ORTHO|ENT|GYN|PAED)$")


@router.get("/{opd_code}/state")
def state(request: Request, opd_code: str = OPD):
    hub = get_hub(request)
    with hub.tx() as conn:
        return sm.doctor_state(conn, hub.settings, opd_code)


@router.post("/{opd_code}/call-next")
async def call_next(request: Request, opd_code: str = OPD):
    return await flows.doctor_call_next(get_hub(request), opd_code)


@router.post("/{opd_code}/status")
async def status(body: StatusBody, request: Request, opd_code: str = OPD):
    hub = get_hub(request)
    with hub.tx() as conn:
        opd = sm.set_doctor_status(conn, opd_code, body.status)
    await hub.bus.publish("pipeline_step", "DOCTOR", "QUEUE", f"[/doctor] {opd_code} doctor status → {body.status}",
                          payload={"opd_code": opd_code, "doctor_status": body.status})
    await flows._queue_changed(hub, opd_code, "doctor_status", doctor_status=body.status)
    return sm.opd_public(opd)


def _tok(t: dict) -> dict:
    return {k: t[k] for k in ("id", "token_number", "opd_code", "room_number", "status", "queue_bucket",
                              "recall_count", "referral_depth", "is_next_day_priority", "service_date")}


@router.post("/token/{token_id}/absent")
async def absent(token_id: int, request: Request):
    return _tok((await flows.doctor_token_action(get_hub(request), token_id, "absent"))["token"])


@router.post("/token/{token_id}/recall")
async def recall(token_id: int, request: Request):
    return _tok((await flows.doctor_token_action(get_hub(request), token_id, "recall"))["token"])


@router.post("/token/{token_id}/complete")
async def complete(token_id: int, request: Request):
    return _tok((await flows.doctor_token_action(get_hub(request), token_id, "complete"))["token"])


@router.post("/token/{token_id}/refer")
async def refer(token_id: int, body: ReferBody, request: Request):
    out = await flows.doctor_token_action(get_hub(request), token_id, "refer", body)
    ref = out.get("referral")
    return {"token": _tok(out["token"]), "next_stops": out["next_stops"],
            "referral": {"token": _tok(ref["token"]), "next_day": ref["next_day"]} if ref else None}


@router.put("/token/{token_id}/prescription")
def save_prescription(token_id: int, body: PrescriptionBody, request: Request):
    """Doctor writes / updates a prescription for a token. Creates the pharmacy order record (PENDING)
    if one does not yet exist, or replaces the medicine list if status is still PENDING."""
    hub = get_hub(request)
    now = clock.ts()
    with hub.db.tx() as conn:
        # Verify the token exists and belongs to today (or at least is accessible).
        token = conn.execute("SELECT id FROM tokens WHERE id=?", (token_id,)).fetchone()
        if not token:
            from fastapi import HTTPException
            raise HTTPException(404, detail={"code": "invalid_token", "message": "Token not found"})
        row = conn.execute("SELECT id, status FROM pharmacy_orders WHERE token_id=?", (token_id,)).fetchone()
        if row and row["status"] != "PENDING":
            from fastapi import HTTPException
            raise HTTPException(409, detail={"code": "order_locked",
                                             "message": "Prescription cannot be changed after dispensing begins"})
        if row:
            oid = row["id"]
            conn.execute("DELETE FROM pharmacy_items WHERE order_id=?", (oid,))
            conn.execute("UPDATE pharmacy_orders SET doctor_name=?, updated_at=? WHERE id=?",
                         (body.doctor_name, now, oid))
        else:
            cur = conn.execute(
                "INSERT INTO pharmacy_orders(token_id, doctor_name, created_at, updated_at) VALUES(?,?,?,?)",
                (token_id, body.doctor_name, now, now))
            oid = cur.lastrowid
        conn.executemany(
            "INSERT INTO pharmacy_items(order_id,medicine_name,dosage,frequency,duration,prescribed_quantity,doctor_notes)"
            " VALUES(?,?,?,?,?,?,?)",
            [(oid, x.medicine_name, x.dosage, x.frequency, x.duration, x.quantity, x.doctor_notes)
             for x in body.items])
        # Return a compact prescription summary for the doctor UI.
        items = [dict(r) for r in conn.execute(
            "SELECT * FROM pharmacy_items WHERE order_id=? ORDER BY id", (oid,)).fetchall()]
        return {"token_id": token_id, "order_id": oid, "doctor_name": body.doctor_name,
                "status": "PENDING", "items": items}


@router.get("/token/{token_id}/prescription")
def get_prescription(token_id: int, request: Request):
    """Return the current prescription for a token (for the doctor to review before completing)."""
    hub = get_hub(request)
    with hub.db.read() as conn:
        token = conn.execute("SELECT id FROM tokens WHERE id=?", (token_id,)).fetchone()
        if not token:
            from fastapi import HTTPException
            raise HTTPException(404, detail={"code": "invalid_token", "message": "Token not found"})
        row = conn.execute("SELECT * FROM pharmacy_orders WHERE token_id=?", (token_id,)).fetchone()
        if not row:
            return {"token_id": token_id, "order_id": None, "doctor_name": "", "status": "NONE", "items": []}
        items = [dict(r) for r in conn.execute(
            "SELECT * FROM pharmacy_items WHERE order_id=? ORDER BY id", (row["id"],)).fetchall()]
        return {"token_id": token_id, "order_id": row["id"], "doctor_name": row["doctor_name"],
                "status": row["status"], "items": items}


@router.put("/token/{token_id}/prescription")
def save_prescription(token_id: int, body: PrescriptionBody, request: Request):
    """Doctor writes / replaces the prescription; it reaches the pharmacy counter as a PENDING order."""
    with get_hub(request).db.tx() as conn:
        return pharmacy.save_prescription(conn, token_id, body.doctor_name, body.items)


@router.get("/token/{token_id}/prescription")
def get_prescription(token_id: int, request: Request):
    with get_hub(request).db.read() as conn:
        return pharmacy.staff_view(pharmacy.order(conn, token_id))
