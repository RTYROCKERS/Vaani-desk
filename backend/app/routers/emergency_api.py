"""Emergency ambulance: public request + status page (no login, ever) and the emergency desk (STAFF with the
EMERGENCY desk; ADMIN passes). Ported from f-santosh; WhatsApp goes through the shared hub.whatsapp client."""
from __future__ import annotations

import logging

from fastapi import APIRouter, BackgroundTasks, Depends, Path, Request

from .. import clock
from .. import state_machine as sm
from ..models import (EmergencyAddressUpdate, EmergencyAmbulanceAssign, EmergencyAmbulanceCreate,
                      EmergencyCaseCreate, EmergencyDoctorAssign, EmergencyRoomAssign, EmergencyRoomCreate,
                      EmergencyTripUpdate)
from ..services import emergency
from ..services.whatsapp import WhatsAppError
from .deps import get_hub, optional_user, rate_limit, require_desk

log = logging.getLogger("opd.emergency")
router = APIRouter(prefix="/api/emergency", dependencies=[Depends(require_desk("EMERGENCY"))])
public_router = APIRouter(prefix="/api/emergency")
SLUG = Path(..., pattern=r"^[A-Za-z0-9_-]{8,32}$")


def status_url(hub, slug: str) -> str:
    return f"{hub.settings.frontend_base_url.rstrip('/')}/emergency/case/{slug}"


async def send_whatsapp(hub, case_id: int, attempt_id: str) -> None:
    """Best effort. Without WhatsApp configured the status is NOT_CONFIGURED (shown on the desk), never an error.
    Only the newest attempt may write its outcome (attempt id), so a slow old send cannot overwrite a newer one."""
    with hub.db.read() as conn:
        row = conn.execute("SELECT id FROM emergency_cases WHERE id=? AND status='ACTIVE' AND whatsapp_attempt_id=?",
                           (case_id, attempt_id)).fetchone()
        if not row:
            return
        case = emergency._case(conn, case_id)
    status, message_id, error = "NOT_CONFIGURED", None, None
    if hub.whatsapp.enabled:
        try:
            res = await hub.whatsapp.send_emergency_update(
                case["phone"], lines=emergency.whatsapp_lines(case, status_url(hub, case["public_slug"])),
                link=status_url(hub, case["public_slug"]), hospital_name=hub.settings.hospital_name_hi)
            status, message_id = "SENT", ((res or {}).get("messages") or [{}])[0].get("id")
        except WhatsAppError as exc:
            status, error = "FAILED", str(exc)[:240]
            log.warning("emergency_whatsapp_failed", extra={"case_ref": case["case_ref"],
                                                            "phone": sm.mask_phone(case["phone"])})
    try:
        with hub.db.tx() as conn:
            conn.execute("""UPDATE emergency_cases SET whatsapp_status=?, whatsapp_message_id=?, whatsapp_error=?,
                whatsapp_updated_at=? WHERE id=? AND whatsapp_attempt_id=? AND status='ACTIVE'""",
                         (status, message_id, error, clock.ts(), case_id, attempt_id))
    except Exception:  # noqa: BLE001
        log.exception("emergency notification status update failed", extra={"case_id": case_id})


async def changed(hub, case: dict, action: str) -> None:
    """Desk + assigned doctor get the case id; the public page only hears that something changed."""
    await hub.bus.publish("emergency_case_update", "EMERGENCY", "ALERT", f"Emergency {case['case_ref']}: {action}",
                          severity="EMERGENCY", payload={"case_id": case["id"], "action": action,
                                                         "doctor_user_id": case.get("doctor_user_id")})
    await hub.bus.publish("emergency_status", "EMERGENCY", "ALERT", "emergency status changed", persist=False)


# --------------------------------------------------------------------------- public (never behind a login)


@public_router.post("/cases", dependencies=[Depends(rate_limit("emergency-create", 8, 600))])
async def create_case(body: EmergencyCaseCreate, request: Request, tasks: BackgroundTasks,
                      user: dict | None = Depends(optional_user)):
    hub = get_hub(request)
    with hub.tx() as conn:
        case = emergency.create_case(conn, name=body.patient_name or "", phone=body.phone or "",
                                     address=body.pickup_address, token_slug=body.token_slug, user=user)
        attempt = emergency.queue_message(conn, case["id"])
    tasks.add_task(send_whatsapp, hub, case["id"], attempt)
    await changed(hub, case, "new ambulance request")
    return {"case_ref": case["case_ref"], "slug": case["public_slug"], "status": case["status"],
            "status_url": status_url(hub, case["public_slug"]), "dispatch_phone": "108"}


@public_router.get("/case/{slug}", dependencies=[Depends(rate_limit("emergency-status", 120, 60))])
def public_case(request: Request, slug: str = SLUG):
    with get_hub(request).db.read() as conn:
        return emergency.public_view(emergency.get_by_slug(conn, slug))


# --------------------------------------------------------------------------- emergency desk


def _card(case: dict) -> dict:
    return emergency.staff_view(case)


@router.get("/cases")
def active_cases(request: Request):
    with get_hub(request).db.read() as conn:
        return {"cases": [_card(c) for c in emergency.list_active(conn)]}


@router.get("/resources")
def list_resources(request: Request):
    with get_hub(request).db.read() as conn:
        return emergency.resources(conn)


@router.post("/resources/ambulances")
def add_ambulance(body: EmergencyAmbulanceCreate, request: Request):
    with get_hub(request).tx() as conn:
        return emergency.add_ambulance(conn, body.unit_code)


@router.post("/resources/rooms")
def add_room(body: EmergencyRoomCreate, request: Request):
    with get_hub(request).tx() as conn:
        return emergency.add_room(conn, body.room_code, body.room_type)


async def _act(request: Request, tasks: BackgroundTasks, action: str, fn, *args):
    hub = get_hub(request)
    with hub.tx() as conn:
        case, attempt = fn(conn, *args)
    tasks.add_task(send_whatsapp, hub, case["id"], attempt)
    await changed(hub, case, action)
    return _card(case)


@router.post("/cases/{case_id}/ack")
async def acknowledge(case_id: int, request: Request):
    hub = get_hub(request)
    with hub.tx() as conn:
        case = emergency.acknowledge(conn, case_id)
    await changed(hub, case, "acknowledged by the desk")
    return _card(case)


@router.put("/cases/{case_id}/address")
async def update_address(case_id: int, body: EmergencyAddressUpdate, request: Request, tasks: BackgroundTasks):
    return await _act(request, tasks, "pickup address updated", emergency.update_address, case_id, body.pickup_address)


@router.post("/cases/{case_id}/ambulance")
async def assign_ambulance(case_id: int, request: Request, tasks: BackgroundTasks,
                           body: EmergencyAmbulanceAssign | None = None):
    body = body or EmergencyAmbulanceAssign()
    return await _act(request, tasks, "ambulance dispatched", emergency.assign_ambulance, case_id,
                      body.ambulance_id, body.eta_minutes)


@router.put("/cases/{case_id}/trip")
async def update_trip(case_id: int, body: EmergencyTripUpdate, request: Request, tasks: BackgroundTasks):
    label = (body.trip_status or "eta").replace("_", " ").lower()
    return await _act(request, tasks, f"ambulance {label}", emergency.set_trip, case_id, body.trip_status,
                      body.eta_minutes)


@router.put("/cases/{case_id}/room")
async def assign_room(case_id: int, request: Request, tasks: BackgroundTasks, body: EmergencyRoomAssign | None = None):
    body = body or EmergencyRoomAssign()
    return await _act(request, tasks, "room reserved", emergency.assign_room, case_id, body.room_id, body.status)


@router.put("/cases/{case_id}/doctor")
async def assign_doctor(case_id: int, request: Request, tasks: BackgroundTasks,
                        body: EmergencyDoctorAssign | None = None):
    body = body or EmergencyDoctorAssign()
    return await _act(request, tasks, "on-call doctor assigned", emergency.assign_doctor, case_id, body.doctor_user_id)


@router.post("/cases/{case_id}/whatsapp/retry")
async def retry_whatsapp(case_id: int, request: Request, tasks: BackgroundTasks):
    hub = get_hub(request)
    with hub.tx() as conn:
        emergency._active_case(conn, case_id)
        attempt = emergency.queue_message(conn, case_id)
    tasks.add_task(send_whatsapp, hub, case_id, attempt)
    return {"id": case_id, "whatsapp_status": "QUEUED", "configured": hub.whatsapp.enabled}


@router.post("/cases/{case_id}/resolve")
async def resolve_case(case_id: int, request: Request):
    hub = get_hub(request)
    with hub.tx() as conn:
        case = emergency.resolve_case(conn, case_id)
    await changed(hub, case, "resolved, resources released")
    return _card(case)
