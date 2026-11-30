"""Registration counter (STAFF with the COUNTER desk). The ONLY place phone-number family lookup is allowed."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse

from .. import flows
from .. import state_machine as sm
from ..models import BackfillBody, ConfirmBody, NoteBody
from ..state_machine import DomainError
from .deps import get_hub, require_desk

router = APIRouter(prefix="/api/counter", dependencies=[Depends(require_desk("COUNTER"))])

_MEDIA = {"wav": "audio/wav", "webm": "audio/webm", "ogg": "audio/ogg", "mp3": "audio/mpeg", "m4a": "audio/mp4"}


@router.get("/queue")
def queue(request: Request):
    hub = get_hub(request)
    with hub.tx() as conn:
        return sm.counter_queue(conn, hub.settings)


@router.get("/cabin-queues")
def cabin_queues(request: Request):
    with get_hub(request).db.read() as conn:
        return sm.cabin_queues(conn)


@router.get("/lookup")
def lookup(request: Request, phone: str = Query(..., max_length=20)):
    hub = get_hub(request)
    with hub.tx() as conn:
        return {"phone": sm.normalize_phone(phone, required=True),
                "family": sm.family_lookup(conn, sm.normalize_phone(phone, required=True))}


@router.post("/confirm/{intake_id}")
async def confirm(intake_id: int, body: ConfirmBody, request: Request):
    return await flows.counter_confirm(get_hub(request), intake_id, body)


@router.post("/discard/{intake_id}")
async def discard(intake_id: int, request: Request, body: NoteBody | None = None):
    hub = get_hub(request)
    with hub.tx() as conn:
        intake = sm.discard_intake(conn, intake_id, body.note if body else None)
    await hub.bus.publish("pipeline_step", "COUNTER", "COUNTER", f"[/counter] Discarded {intake['ref_code']}",
                          payload={"intake_id": intake_id})
    await flows._queue_changed(hub, None, "discarded")
    return {"id": intake_id, "status": intake["status"]}


@router.post("/emergency/{intake_id}/ack")
async def ack(intake_id: int, request: Request, body: NoteBody | None = None):
    hub = get_hub(request)
    with hub.tx() as conn:
        intake = sm.ack_emergency(conn, intake_id, body.note if body else None)
    await hub.bus.publish("event_log", "COUNTER", "ALERT",
                          f"[/counter] Casualty alert {intake['ref_code']} acknowledged / escorted",
                          payload={"intake_id": intake_id})
    await flows._queue_changed(hub, None, "emergency_ack")
    return {"id": intake_id, "status": intake["status"], "emergency_acked_at": intake["emergency_acked_at"]}


@router.post("/backfill")
async def backfill(body: BackfillBody, request: Request):
    hub = get_hub(request)
    with hub.tx() as conn:
        res = sm.backfill(conn, hub.settings, opd_code=body.opd_code, name=body.patient_name, age=body.patient_age,
                          gender=body.gender, phone=sm.normalize_phone(body.phone), complaint=body.complaint,
                          paper_token_number=body.paper_token_number, priority_reason=body.priority_reason,
                          clerk_note=body.clerk_note)
    intake = res["intake"]
    if res["emergency"]:
        await flows._emergency(hub, intake, "COUNTER", 0)
        return {"emergency": True, "intake_id": intake["id"], "ref_code": intake["ref_code"],
                "message": "Red flag in complaint: send patient to Casualty. No OPD token issued."}
    tok = res["token"]
    await hub.bus.publish("pipeline_step", "COUNTER", "COUNTER",
                          f"[/counter] Paper token backfilled {intake['ref_code']} → Token {tok['token_number']} ({tok['opd_code']})",
                          payload={"intake_id": intake["id"], "token_id": tok["id"]})
    await flows._queue_changed(hub, tok["opd_code"], "backfill", token_id=tok["id"])
    return {"emergency": False, "intake_id": intake["id"], "ref_code": intake["ref_code"], "token_id": tok["id"],
            "token_number": tok["token_number"], "opd_code": tok["opd_code"], "track_slug": tok["track_slug"],
            "doctor_id": tok["doctor_user_id"], "doctor_name": tok["doctor_name"], "room_number": tok["room_number"],
            "track_url": flows.track_url(hub, tok["track_slug"])}


@router.get("/audio/{intake_id}")
def audio(intake_id: int, request: Request):
    hub = get_hub(request)
    with hub.db.read() as conn:
        intake = sm.get_intake(conn, intake_id)
    rel = intake["audio_path"]
    if not rel:
        raise DomainError("no_audio", "No audio stored (not recorded, or purged after retention period)", 404)
    base = hub.settings.resolved_audio_dir.resolve()
    path = (base / rel).resolve()
    if base not in path.parents or not path.is_file():
        raise DomainError("no_audio", "Audio file missing", 404)
    return FileResponse(path, media_type=_MEDIA.get(path.suffix.lstrip("."), "application/octet-stream"),
                        headers={"Cache-Control": "no-store"})
