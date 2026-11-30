"""Doctor / door-attendant console (DOCTOR; a doctor works only their own department, ADMIN may open any)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Path, Query, Request

from .. import flows
from ..services import emergency, pharmacy
from .. import state_machine as sm
from ..models import PrescriptionBody, ReferBody, StatusBody
from ..state_machine import DomainError
from .deps import check_doctor_opd, get_hub, require_roles

doctor_user = require_roles("DOCTOR")
router = APIRouter(prefix="/api/doctor", dependencies=[Depends(doctor_user)])
OPD = Path(..., pattern=r"^(MED|ORTHO|ENT|GYN|PAED)$")


def own_opd(opd_code: str = OPD, user: dict = Depends(doctor_user)) -> str:
    check_doctor_opd(user, opd_code)
    return opd_code


def own_token(request: Request, token_id: int, user: dict = Depends(doctor_user)) -> int:
    with get_hub(request).db.read() as conn:
        token = sm.get_token(conn, token_id)
        check_doctor_opd(user, token["opd_code"])
        if user["role"] == "DOCTOR" and token.get("doctor_user_id") not in (None, user["id"]):
            raise DomainError("wrong_doctor", "This token is assigned to another doctor", 403)
    return token_id


CABIN = Query(None, ge=1, description="ADMIN only: one doctor's cabin (user id); omitted = the whole department")


def _cabin(request: Request, user: dict, opd_code: str, cabin: int | None) -> int | None:
    """Whose queue: a doctor always works their own cabin; an admin sees the whole department, or one doctor's
    cabin when `cabin` is given (to watch the per-cabin scheduling)."""
    if user["role"] == "DOCTOR":
        return user["id"]
    if cabin is None:
        return None
    with get_hub(request).db.read() as conn:
        ok = conn.execute("SELECT 1 FROM users WHERE id=? AND role='DOCTOR' AND opd_code=?", (cabin, opd_code)).fetchone()
    if not ok:
        raise DomainError("cabin_not_found", "No such doctor in this department", 404)
    return cabin


@router.get("/{opd_code}/cabins")
def cabins(request: Request, opd_code: str = Depends(own_opd)):
    """The department's doctors and their cabins, with how many patients each has right now (cabin picker)."""
    with get_hub(request).db.read() as conn:
        rows = conn.execute(
            "SELECT u.id, u.user_code, u.name, u.room_number, u.duty_status, u.is_bot, "
            "(SELECT COUNT(*) FROM tokens t WHERE t.doctor_user_id=u.id AND t.service_date=? "
            " AND t.status IN ('WAITING','CALLING','IN_CONSULT')) AS queue_count "
            "FROM users u WHERE u.role='DOCTOR' AND u.active=1 AND u.opd_code=? AND u.room_number IS NOT NULL "
            "ORDER BY u.room_number, u.id", (sm._today(), opd_code)).fetchall()
    return [{**dict(r), "is_bot": bool(r["is_bot"])} for r in rows]


@router.get("/{opd_code}/state")
def state(request: Request, opd_code: str = Depends(own_opd), user: dict = Depends(doctor_user),
          cabin: int | None = CABIN):
    hub = get_hub(request)
    doctor_id = _cabin(request, user, opd_code, cabin)
    with hub.tx() as conn:
        return sm.doctor_state(conn, hub.settings, opd_code, doctor_id)


@router.post("/{opd_code}/call-next")
async def call_next(request: Request, opd_code: str = Depends(own_opd), user: dict = Depends(doctor_user),
                    cabin: int | None = CABIN):
    return await flows.doctor_call_next(get_hub(request), opd_code, _cabin(request, user, opd_code, cabin))


@router.post("/{opd_code}/status")
async def status(body: StatusBody, request: Request, opd_code: str = Depends(own_opd), user: dict = Depends(doctor_user),
                 cabin: int | None = CABIN):
    hub = get_hub(request)
    doctor_id = _cabin(request, user, opd_code, cabin)
    with hub.tx() as conn:
        if doctor_id is not None:
            conn.execute("UPDATE users SET duty_status=? WHERE id=?", (body.status, doctor_id))
            opd = sm.get_opd(conn, opd_code)
        else:
            opd = sm.set_doctor_status(conn, opd_code, body.status)
    await hub.bus.publish("pipeline_step", "DOCTOR", "QUEUE", f"[/doctor] {opd_code} doctor status → {body.status}",
                          payload={"opd_code": opd_code, "doctor_status": body.status, "doctor_id": doctor_id})
    await flows._queue_changed(hub, opd_code, "doctor_status", doctor_status=body.status, doctor_id=doctor_id)
    public = sm.opd_public(opd)
    if doctor_id is not None:
        public["doctor_status"] = body.status
    return public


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
