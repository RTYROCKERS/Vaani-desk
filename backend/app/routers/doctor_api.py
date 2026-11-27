"""Doctor / door-attendant console (staff PIN)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Path, Request

from .. import flows
from .. import state_machine as sm
from ..models import ReferBody, StatusBody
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
