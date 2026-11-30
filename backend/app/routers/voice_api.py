"""POST /api/voice/command — push-to-talk on every role screen. Runs the existing STT (stt_service with its provider
fallback chain; DEMO_MODE mock) and then the DETERMINISTIC intent matcher (services/voice_commands.py). The audio
is not stored. Actions that change data come back with needs_confirm: the UI asks (button, or the user says yes)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile

from .. import state_machine as sm
from ..services import accounts, emergency, stt_service, voice_commands
from .deps import can_role, get_hub, optional_user, rate_limit

router = APIRouter(prefix="/api/voice")
PAGES = tuple(voice_commands.PAGE_ROLES)


def _check_page(page: str, user: dict | None) -> None:
    roles = voice_commands.PAGE_ROLES.get(page)
    if roles is None:
        raise HTTPException(422, detail={"code": "unknown_page", "message": "Unknown page"})
    if roles == ("PUBLIC",):
        return
    if not user:
        raise HTTPException(401, detail={"code": "unauthorized", "message": "Please log in"})
    if not can_role(user, roles, voice_commands.PAGE_DESK.get(page)):
        raise HTTPException(403, detail={"code": "forbidden", "message": "This screen is not yours"})


def _my_turn(conn, user: dict) -> dict:
    say = voice_commands.say
    visits = accounts.visits(conn, user["id"], limit=5)
    live = [v for v in visits if v["track_slug"] and v["stage"] not in ("COMPLETED", "EXPIRED", "DISCARDED")]
    if not live:
        return say("You have no visits waiting today.")
    t = sm.resolve_track(conn, live[0]["track_slug"]) or {}
    who = live[0]["patient_name"] or ""
    if t.get("stage") in ("CALLING", "IN_CONSULT"):
        return say("{who}: your turn now. Please go to room {room}.", who=who, room=t.get("room_number"))
    if t.get("token_number") and t.get("patients_ahead") is not None:
        return say("{who}: token {token}, {n} patients ahead of you. Room {room}.", who=who,
                   token=t["token_number"], n=t["patients_ahead"], room=t.get("room_number"))
    if t.get("stage") == "PRE_BOOKED":
        return say("{who}: booked. Please check in at the registration counter.", who=who)
    return say("{who}: please ask at the registration counter.", who=who)


def _admin_answer(conn, hub, res: voice_commands.Result) -> dict:
    say = voice_commands.say
    if res.intent == "any_emergencies":
        n = len(emergency.list_active(conn))
        return say("{n} active emergencies.", n=n) if n else say("No active emergencies.")
    m = sm.admin_metrics(conn, hub.settings)["queue_depth"]
    if res.intent == "average_wait":
        waits = [d["avg_wait_min"] for d in m.values() if d["avg_wait_min"] is not None]
        if not waits:
            return say("No waiting data yet today.")
        return say("Average wait today is {n} minutes.", n=round(sum(waits) / len(waits)))
    code = res.params.get("opd_code")
    if code:
        return say("{n} patients waiting in {dept}.", n=m[code]["waiting"], dept=code)
    return say("{n} patients waiting.", n=sum(d["waiting"] for d in m.values()))


@router.post("/command", dependencies=[Depends(rate_limit("voice", 40, 60))])
async def command(request: Request, page: str = Form(..., max_length=32), lang: str = Form("en", max_length=8),
                  text: str | None = Form(None, max_length=500), expect: str | None = Form(None, max_length=16),
                  file: UploadFile | None = File(None), user: dict | None = Depends(optional_user)):
    """`file` = the spoken command (wav/webm/ogg…); `text` = typed command, or the DEMO_MODE STT hint.
    expect=yes_no interprets the reply to a confirmation question."""
    hub = get_hub(request)
    _check_page(page, user)
    stt = {"engine": "text", "confidence": 1.0, "ok": True}
    if file is not None:
        data = await file.read(hub.settings.max_audio_bytes + 1)
        from ..flows import _validate_audio  # local: flows imports the routers' services
        ctype, ext = _validate_audio(hub, data)
        r = await stt_service.transcribe(hub, data, ctype, ext, hint=text)
        transcript = r.text
        stt = {"engine": r.engine, "confidence": r.confidence, "ok": r.ok}
    else:
        transcript = (text or "").strip()
    ctx: dict = {}
    if user and user["role"] == "CLIENT":
        with hub.db.read() as conn:
            ctx["family"] = accounts.family(conn, user["id"])
    res = voice_commands.match(transcript, page, user["role"] if user else None, ctx,
                               expect="yes_no" if expect == "yes_no" else None)
    if res.intent == "my_turn" and user and user["role"] == "CLIENT":
        with hub.tx() as conn:
            res.speak = _my_turn(conn, user)
    elif res.intent in ("any_emergencies", "average_wait", "how_many_waiting"):
        with hub.tx() as conn:
            res.speak = _admin_answer(conn, hub, res)
    return {"transcript": transcript, "stt": stt, "page": page, "lang": lang, **res.as_dict(),
            "examples": voice_commands.EXAMPLES.get(page, [])}
