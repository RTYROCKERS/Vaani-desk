"""Doctor / door-attendant console (DOCTOR; a doctor works only their own department, ADMIN may open any)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Path, Request

from .. import flows
from ..services import emergency, pharmacy
from .. import state_machine as sm
from ..models import PrescriptionBody, ReferBody, StatusBody
from .deps import check_doctor_opd, get_hub, require_roles

doctor_user = require_roles("DOCTOR")
router = APIRouter(prefix="/api/doctor", dependencies=[Depends(doctor_user)])
OPD = Path(..., pattern=r"^(MED|ORTHO|ENT|GYN|PAED)$")


def own_opd(opd_code: str = OPD, user: dict = Depends(doctor_user)) -> str:
    check_doctor_opd(user, opd_code)
    return opd_code


def own_token(request: Request, token_id: int, user: dict = Depends(doctor_user)) -> int:
    with get_hub(request).db.read() as conn:
        check_doctor_opd(user, sm.get_token(conn, token_id)["opd_code"])
    return token_id


@router.get("/{opd_code}/state")
def state(request: Request, opd_code: str = Depends(own_opd)):
    hub = get_hub(request)
    with hub.tx() as conn:
        return sm.doctor_state(conn, hub.settings, opd_code)


@router.post("/{opd_code}/call-next")
async def call_next(request: Request, opd_code: str = Depends(own_opd)):
    return await flows.doctor_call_next(get_hub(request), opd_code)


@router.post("/{opd_code}/status")
async def status(body: StatusBody, request: Request, opd_code: str = Depends(own_opd)):
    hub = get_hub(request)
    with hub.tx() as conn:
        opd = sm.set_doctor_status(conn, opd_code, body.status)
    await hub.bus.publish("pipeline_step", "DOCTOR", "QUEUE", f"[/doctor] {opd_code} doctor status → {body.status}",
                          payload={"opd_code": opd_code, "doctor_status": body.status})
    await flows._queue_changed(hub, opd_code, "doctor_status", doctor_status=body.status)
    return sm.opd_public(opd)


@router.get("/me/emergencies")
def my_emergencies(request: Request, user: dict = Depends(doctor_user)):
    """Active ambulance cases this on-call doctor is assigned to (red banner + alert sound on /doctor)."""
    with get_hub(request).db.read() as conn:
        return {"cases": [emergency.doctor_view(c) for c in emergency.cases_for_doctor(conn, user["id"])]}


def _tok(t: dict) -> dict:
    return {k: t[k] for k in ("id", "token_number", "opd_code", "room_number", "status", "queue_bucket",
                              "recall_count", "referral_depth", "is_next_day_priority", "service_date")}


@router.post("/token/{token_id}/absent")
async def absent(request: Request, token_id: int = Depends(own_token)):
    return _tok((await flows.doctor_token_action(get_hub(request), token_id, "absent"))["token"])


@router.post("/token/{token_id}/recall")
async def recall(request: Request, token_id: int = Depends(own_token)):
    return _tok((await flows.doctor_token_action(get_hub(request), token_id, "recall"))["token"])


@router.post("/token/{token_id}/complete")
async def complete(request: Request, token_id: int = Depends(own_token)):
    return _tok((await flows.doctor_token_action(get_hub(request), token_id, "complete"))["token"])


@router.post("/token/{token_id}/refer")
async def refer(body: ReferBody, request: Request, token_id: int = Depends(own_token)):
    out = await flows.doctor_token_action(get_hub(request), token_id, "refer", body)
    ref = out.get("referral")
    return {"token": _tok(out["token"]), "next_stops": out["next_stops"],
            "referral": {"token": _tok(ref["token"]), "next_day": ref["next_day"]} if ref else None}


@router.put("/token/{token_id}/prescription")
def save_prescription(body: PrescriptionBody, request: Request, token_id: int = Depends(own_token)):
    """Doctor writes / replaces the prescription; it reaches the pharmacy counter as a PENDING order."""
    with get_hub(request).db.tx() as conn:
        return pharmacy.save_prescription(conn, token_id, body.doctor_name, body.items)


@router.get("/token/{token_id}/prescription")
def get_prescription(request: Request, token_id: int = Depends(own_token)):
    with get_hub(request).db.read() as conn:
        return pharmacy.staff_view(pharmacy.order(conn, token_id))
