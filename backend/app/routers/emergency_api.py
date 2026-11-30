"""Emergency ambulance: public request + status page (no login, ever) and the emergency desk (STAFF with the
EMERGENCY desk; ADMIN passes). Ported from f-santosh."""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Path, Request

from .. import state_machine as sm
from ..models import (EmergencyAddressUpdate, EmergencyAmbulanceAssign, EmergencyAmbulanceCreate,
                      EmergencyCaseCreate, EmergencyDoctorAssign, EmergencyRoomAssign, EmergencyRoomCreate,
                      EmergencyTripUpdate)
from ..services import emergency
from ..services.sms import SmsError
from .deps import get_hub, optional_user, rate_limit, require_desk

log = logging.getLogger("opd.emergency")

router = APIRouter(prefix="/api/emergency", dependencies=[Depends(require_desk("EMERGENCY"))])
public_router = APIRouter(prefix="/api/emergency")
SLUG = Path(..., pattern=r"^[A-Za-z0-9_-]{8,32}$")


def status_url(hub, slug: str) -> str:
    return f"{hub.settings.frontend_base_url.rstrip('/')}/emergency/case/{slug}"


async def changed(hub, case: dict, action: str) -> None:
    """Desk + assigned doctor get the case id; the public page only hears that something changed."""
    await hub.bus.publish("emergency_case_update", "EMERGENCY", "ALERT", f"Emergency {case['case_ref']}: {action}",
                          severity="EMERGENCY", payload={"case_id": case["id"], "action": action,
                                                         "doctor_user_id": case.get("doctor_user_id")})
    await hub.bus.publish("emergency_status", "EMERGENCY", "ALERT", "emergency status changed", persist=False)


# --------------------------------------------------------------------------- public (never behind a login)


@public_router.post("/cases", dependencies=[Depends(rate_limit("emergency-create", 8, 600))])
async def create_case(body: EmergencyCaseCreate, request: Request,
                      user: dict | None = Depends(optional_user)):
    hub = get_hub(request)
    with hub.tx() as conn:
        case = emergency.create_case(conn, name=body.patient_name or "", phone=body.phone or "",
                                     address=body.pickup_address, token_slug=body.token_slug, user=user)
    await changed(hub, case, "new ambulance request")
    url = status_url(hub, case["public_slug"])
    sms_status = "not_configured"
    if hub.sms.enabled and case["phone"]:
        try:
            await hub.sms.send_emergency_confirmation(
                case["phone"],
                case_ref=case["case_ref"],
                status_url=url,
                hospital_name=hub.settings.hospital_name_hi,
            )
            sms_status = "sent"
        except SmsError as exc:
            sms_status = "failed"
            log.warning(
                "sms_emergency_failed",
                extra={"case_ref": case["case_ref"], "phone": sm.mask_phone(case["phone"]), "error": str(exc)},
            )
    return {"case_ref": case["case_ref"], "slug": case["public_slug"], "status": case["status"],
            "status_url": url, "dispatch_phone": "108",
            "sms_sent": sms_status == "sent", "sms_status": sms_status}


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


async def _act(request: Request, action: str, fn, *args):
    hub = get_hub(request)
    with hub.tx() as conn:
        case = fn(conn, *args)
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
async def update_address(case_id: int, body: EmergencyAddressUpdate, request: Request):
    return await _act(request, "pickup address updated", emergency.update_address, case_id, body.pickup_address)


@router.post("/cases/{case_id}/ambulance")
async def assign_ambulance(case_id: int, request: Request,
                           body: EmergencyAmbulanceAssign | None = None):
    body = body or EmergencyAmbulanceAssign()
    return await _act(request, "ambulance dispatched", emergency.assign_ambulance, case_id,
                      body.ambulance_id, body.eta_minutes)


@router.put("/cases/{case_id}/trip")
async def update_trip(case_id: int, body: EmergencyTripUpdate, request: Request):
    label = (body.trip_status or "eta").replace("_", " ").lower()
    return await _act(request, f"ambulance {label}", emergency.set_trip, case_id, body.trip_status,
                      body.eta_minutes)


@router.put("/cases/{case_id}/room")
async def assign_room(case_id: int, request: Request, body: EmergencyRoomAssign | None = None):
    body = body or EmergencyRoomAssign()
    return await _act(request, "room reserved", emergency.assign_room, case_id, body.room_id, body.status)


@router.put("/cases/{case_id}/doctor")
async def assign_doctor(case_id: int, request: Request,
                        body: EmergencyDoctorAssign | None = None):
    body = body or EmergencyDoctorAssign()
    return await _act(request, "on-call doctor assigned", emergency.assign_doctor, case_id, body.doctor_user_id)


@router.post("/cases/{case_id}/resolve")
async def resolve_case(case_id: int, request: Request):
    hub = get_hub(request)
    with hub.tx() as conn:
        case = emergency.resolve_case(conn, case_id)
    await changed(hub, case, "resolved, resources released")
    return _card(case)
