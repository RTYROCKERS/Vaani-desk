"""Patient emergency request and PIN-protected ambulance, room, doctor and case board APIs."""
from __future__ import annotations

import logging

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request

from .. import clock
from ..models import (EmergencyAddressUpdate, EmergencyAmbulanceCreate, EmergencyCaseCreate,
                      EmergencyDoctorAssign, EmergencyDoctorCreate, EmergencyRoomAssign, EmergencyRoomCreate)
from ..services import emergency
from .deps import get_hub, rate_limit, require_staff

log = logging.getLogger("opd.emergency")
router = APIRouter(prefix="/api/emergency", dependencies=[Depends(require_staff)])
patient_router = APIRouter(prefix="/api/emergency")


async def _send_whatsapp(hub, case_id: int, attempt_id: str) -> None:
    s = hub.settings
    if not (s.meta_whatsapp_phone_number_id and s.meta_whatsapp_access_token):
        return  # Keep the durable status QUEUED so staff can see that delivery is not configured.
    with hub.db.read() as conn:
        case = conn.execute("""SELECT c.*,r.room_code,r.status AS room_status,d.name AS doctor_name,d.specialty AS doctor_specialty,
            a.unit_code AS ambulance_code,a.status AS ambulance_status,a.eta AS ambulance_eta
            FROM emergency_cases c LEFT JOIN emergency_rooms r ON r.id=c.room_id
            LEFT JOIN emergency_doctors d ON d.id=c.doctor_id LEFT JOIN emergency_ambulances a ON a.id=c.ambulance_id
            WHERE c.id=? AND c.status='ACTIVE' AND c.whatsapp_attempt_id=?""", (case_id, attempt_id)).fetchone()
        if not case:
            return
        case = dict(case)
    case["whatsapp_template"] = s.meta_whatsapp_template
    case["whatsapp_language"] = s.meta_whatsapp_language
    url = f"https://graph.facebook.com/{s.meta_whatsapp_api_version}/{s.meta_whatsapp_phone_number_id}/messages"
    status, message_id, error = "FAILED", None, "WhatsApp delivery failed"
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            response = await client.post(url, headers={"Authorization": f"Bearer {s.meta_whatsapp_access_token}"},
                                         json=emergency.notification_payload(case))
        payload = response.json()
        if response.is_success and payload.get("messages"):
            status, message_id, error = "SENT", payload["messages"][0].get("id"), None
        else:
            detail = (payload.get("error") or {}).get("message")
            error = str(detail or f"WhatsApp provider returned HTTP {response.status_code}")[:240]
    except (httpx.HTTPError, ValueError) as exc:
        error = f"WhatsApp provider unavailable ({type(exc).__name__})"
    try:
        with hub.db.tx() as conn:
            conn.execute("""UPDATE emergency_cases SET whatsapp_status=?,whatsapp_message_id=?,whatsapp_error=?,
                whatsapp_updated_at=? WHERE id=? AND whatsapp_attempt_id=? AND status='ACTIVE'""",
                (status, message_id, error, clock.ts(), case_id, attempt_id))
    except Exception:
        log.exception("emergency notification status update failed", extra={"case_id": case_id})


async def _changed(hub, case_id: int, action: str) -> None:
    await hub.bus.publish("emergency_case_update", "EMERGENCY", "ALERT", f"Emergency case {case_id}: {action}",
                          severity="EMERGENCY", payload={"case_id": case_id, "action": action})


@patient_router.post("/cases", dependencies=[Depends(rate_limit("emergency-create", 8, 600))])
async def create_case(body: EmergencyCaseCreate, request: Request):
    hub = get_hub(request)
    with hub.tx() as conn:
        case = emergency.create_case(conn, name=body.patient_name or "", phone=body.phone or "",
                                     address=body.pickup_address, token_slug=body.token_slug)
    await _changed(hub, case["id"], "new emergency case initiated")
    return {"id": case["id"], "case_ref": case["case_ref"], "status": case["status"],
            "created_at": case["created_at"], "dispatch_phone": hub.settings.emergency_dispatch_phone}


@router.get("/cases")
def active_cases(request: Request):
    with get_hub(request).db.read() as conn:
        return {"cases": emergency.list_active(conn)}


@router.get("/resources")
def list_resources(request: Request):
    with get_hub(request).db.read() as conn:
        return emergency.resources(conn)


@router.post("/resources/ambulances")
def add_ambulance(body: EmergencyAmbulanceCreate, request: Request):
    hub = get_hub(request)
    try:
        with hub.db.tx() as conn:
            cur = conn.execute("INSERT INTO emergency_ambulances(unit_code,eta,status,updated_at) VALUES(?,?,'AVAILABLE',?)",
                               (body.unit_code.strip(), body.eta.strip(), clock.ts()))
            result = dict(conn.execute("SELECT * FROM emergency_ambulances WHERE id=?", (cur.lastrowid,)).fetchone())
    except Exception as exc:
        if "UNIQUE" in str(exc):
            raise HTTPException(409, detail={"code": "duplicate_ambulance", "message": "That ambulance unit already exists"}) from exc
        raise
    return result


@router.post("/resources/rooms")
def add_room(body: EmergencyRoomCreate, request: Request):
    hub = get_hub(request)
    try:
        with hub.db.tx() as conn:
            cur = conn.execute("INSERT INTO emergency_rooms(room_code,room_type,status,updated_at) VALUES(?,?,'AVAILABLE',?)",
                               (body.room_code.strip(), body.room_type, clock.ts()))
            return dict(conn.execute("SELECT * FROM emergency_rooms WHERE id=?", (cur.lastrowid,)).fetchone())
    except Exception as exc:
        if "UNIQUE" in str(exc):
            raise HTTPException(409, detail={"code": "duplicate_room", "message": "That room already exists"}) from exc
        raise


@router.post("/resources/doctors")
def add_doctor(body: EmergencyDoctorCreate, request: Request):
    hub = get_hub(request)
    phone = ""
    if body.phone:
        from .. import state_machine as sm
        phone = sm.normalize_phone(body.phone) or ""
    with hub.db.tx() as conn:
        cur = conn.execute("INSERT INTO emergency_doctors(name,specialty,phone,status,updated_at) VALUES(?,?,?,'AVAILABLE',?)",
                           (body.name.strip(), body.specialty.strip(), phone, clock.ts()))
        return dict(conn.execute("SELECT * FROM emergency_doctors WHERE id=?", (cur.lastrowid,)).fetchone())


@router.put("/cases/{case_id}/address")
async def update_address(case_id: int, body: EmergencyAddressUpdate, request: Request, tasks: BackgroundTasks):
    hub = get_hub(request)
    with hub.db.tx() as conn:
        case, attempt = emergency.update_address(conn, case_id, body.pickup_address)
    tasks.add_task(_send_whatsapp, hub, case_id, attempt)
    await _changed(hub, case_id, "pickup address updated")
    return case


@router.post("/cases/{case_id}/ambulance")
async def assign_ambulance(case_id: int, request: Request, tasks: BackgroundTasks):
    hub = get_hub(request)
    with hub.db.tx() as conn:
        case, attempt = emergency.assign_first_ambulance(conn, case_id)
    tasks.add_task(_send_whatsapp, hub, case_id, attempt)
    await _changed(hub, case_id, "ambulance dispatched")
    return case


@router.put("/cases/{case_id}/room")
async def assign_room(case_id: int, body: EmergencyRoomAssign, request: Request, tasks: BackgroundTasks):
    hub = get_hub(request)
    with hub.db.tx() as conn:
        case, attempt = emergency.assign_room(conn, case_id, body.room_id, body.status)
    tasks.add_task(_send_whatsapp, hub, case_id, attempt)
    await _changed(hub, case_id, "room assignment updated")
    return case


@router.put("/cases/{case_id}/doctor")
async def assign_doctor(case_id: int, body: EmergencyDoctorAssign, request: Request, tasks: BackgroundTasks):
    hub = get_hub(request)
    with hub.db.tx() as conn:
        case, attempt = emergency.assign_doctor(conn, case_id, body.doctor_id)
    tasks.add_task(_send_whatsapp, hub, case_id, attempt)
    await _changed(hub, case_id, "on-call doctor assigned")
    return case


@router.post("/cases/{case_id}/whatsapp/retry")
async def retry_whatsapp(case_id: int, request: Request, tasks: BackgroundTasks):
    hub = get_hub(request)
    with hub.db.tx() as conn:
        emergency._active_case(conn, case_id)
        attempt = emergency._queue_message(conn, case_id, clock.ts())
    tasks.add_task(_send_whatsapp, hub, case_id, attempt)
    await _changed(hub, case_id, "WhatsApp notification queued for retry")
    return {"id": case_id, "whatsapp_status": "QUEUED",
            "configured": bool(hub.settings.meta_whatsapp_phone_number_id and hub.settings.meta_whatsapp_access_token)}


@router.post("/cases/{case_id}/resolve")
async def resolve_case(case_id: int, request: Request):
    hub = get_hub(request)
    with hub.db.tx() as conn:
        case = emergency.resolve_case(conn, case_id)
    await _changed(hub, case_id, "resolved and resources released")
    return case
