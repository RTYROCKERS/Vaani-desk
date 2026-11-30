"""Demo scenarios (run through the real pipeline) and realistic seed state."""
from __future__ import annotations

import io
import json
import secrets
import wave
from pathlib import Path
from typing import Any

from .. import flows
from .. import state_machine as sm
from ..config import BACKEND_DIR
from ..models import KioskSubmit, WebSubmit
from ..state_machine import DomainError
from . import llm_worker

SCENARIO_FILE = BACKEND_DIR / "data" / "sample_scenarios.json"


def silent_wav(seconds: float = 0.4, rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * int(seconds * rate))
    return buf.getvalue()


def load_scenarios(path: Path = SCENARIO_FILE) -> list[dict[str, Any]]:
    return json.loads(path.read_text(encoding="utf-8"))["scenarios"]


def _phone(v: str | None) -> str | None:
    if v == "auto":
        return f"9{secrets.randbelow(10**9):09d}"
    return v


async def inject(hub, scenario_id: str) -> dict[str, Any]:
    sc = next((s for s in load_scenarios() if s["id"] == scenario_id), None)
    if not sc:
        raise DomainError("unknown_scenario", f"Unknown scenario {scenario_id}", 404)
    await hub.bus.publish("event_log", "SYSTEM", "INTAKE", f"Demo: injecting scenario '{sc['title']}'")
    ctx: dict[str, Any] = {}
    results = []
    for step in sc["steps"]:
        a = step["action"]
        if a == "web_phone":
            ctx["phone"] = _phone(step.get("phone", "auto"))
            otp_res = await flows.web_otp_request(hub, ctx["phone"], "demo-inject")
            ctx["otp"] = otp_res.get("demo_otp")
            if not ctx["otp"]:
                raise DomainError("otp_hidden", "Web scenarios need the on-screen demo OTP (no SMS key, not production)",
                                  409)
            r = {"phone": sm.mask_phone(ctx["phone"]), "channel": otp_res["channel"]}
        elif a == "web_submit":
            body = WebSubmit(phone=ctx["phone"], otp=ctx["otp"], patient_name=step["patient_name"],
                             patient_age=step["patient_age"], gender=step.get("gender"), complaint=step["complaint"],
                             answers=step.get("answers", {}))
            r = await flows.web_submit(hub, body)
        elif a == "kiosk_transcribe":
            r = await flows.kiosk_transcribe(hub, silent_wav(), consent=True, hint=step["transcript"], force_hint=True)
            ctx["audio_ref"] = r["audio_ref"]
        elif a == "kiosk_submit":
            body = KioskSubmit(transcript=step.get("transcript", ""), answers=step.get("answers", {}),
                               audio_ref=ctx.get("audio_ref"), patient_name=step.get("patient_name"),
                               patient_age=step.get("patient_age"), gender=step.get("gender"),
                               phone=_phone(step.get("phone")), consent=True)
            r = await flows.kiosk_submit(hub, body)
        elif a == "call_audio":
            ctx.setdefault("caller", _phone(step.get("caller", "auto")))
            r = await flows.call_audio(hub, silent_wav(), intake_id=ctx.get("intake_id"), call_token=ctx.get("call_token"),
                                       caller_number=ctx["caller"], age=step.get("age"), hint=step["transcript"],
                                       force_hint=True)
            ctx["intake_id"], ctx["call_token"] = r["intake_id"], r["call_token"]
        elif a == "call_dtmf":
            r = await flows.call_dtmf(hub, intake_id=ctx["intake_id"], call_token=ctx["call_token"], digit=step["digit"])
        else:
            raise DomainError("bad_scenario", f"Unknown step action {a}", 500)
        r = {k: v for k, v in r.items() if k not in ("qr_svg", "call_token")}
        results.append({"action": a, "result": r})
    return {"scenario": scenario_id, "title": sc["title"], "steps": results}


def seed_demo(hub) -> dict[str, Any]:
    """Reset DB and seed a realistic mid-morning OPD state (synthetic data only)."""
    hub.db.reset()
    s = hub.settings
    people = [
        ("MED", "KIOSK", "Sunita Devi", 45, "F", "दो दिन से बुखार और बदन दर्द है", {"category": "bukhar", "duration": "2_3_days", "safety": "no"}, None),
        ("MED", "KIOSK", "Ram Prasad", 67, "M", "शुगर बढ़ी हुई है, कमज़ोरी लगती है", {"category": "bukhar", "duration": "week_plus", "safety": "no"}, None),
        ("MED", "WEB", "Meena Kumari", 38, "F", "पेट में दर्द और उल्टी 2 दिन से है", {"category": "pet", "duration": "2_3_days"}, "9000000101"),
        ("MED", "KIOSK", "Arjun Singh", 29, "M", "खांसी और हल्का बुखार है", {"category": "bukhar", "duration": "today", "safety": "no"}, None),
        ("ORTHO", "KIOSK", "Kamla Devi", 62, "F", "घुटने में दर्द है, सीढ़ी चढ़ने में दिक्कत होती है", {"category": "haddi", "duration": "week_plus", "safety": "no"}, None),
        ("ORTHO", "PHONE", "Mohd. Irfan", 41, "M", "कमर में दर्द 5 दिन से है", {}, "9000000102"),
        ("ENT", "KIOSK", "Pooja", 24, "F", "कान में दर्द और सुनाई कम देता है", {"category": "ent", "duration": "2_3_days", "safety": "no"}, None),
        ("PAED", "KIOSK", "Baby of Rekha", 3, "F", "बच्चे को बुखार और खांसी है", {"category": "baccha", "duration": "2_3_days", "safety": "no"}, None),
    ]
    issued = []
    with hub.tx() as conn:
        for opd, src, name, age, g, text, ans, phone in people:
            intake = sm.create_intake(conn, s, source=src, raw_transcript=text, answers=ans, name=name, age=age,
                                      gender=g, phone=phone, stt_confidence=0.9 if src == "KIOSK" else None,
                                      llm_status="PENDING")
            if src == "PHONE":
                sm.set_prebooked(conn, s, intake["id"])
            conn.execute("UPDATE intakes SET llm_status='FALLBACK', llm_summary_json=? WHERE id=?",
                         (json.dumps(llm_worker.template_brief(sm.get_intake(conn, intake["id"]))), intake["id"]))
            tok = sm.confirm_intake(conn, s, intake["id"], final_opd=opd)
            issued.append(tok["token_number"])
        sm.call_next(conn, "MED")
        # waiting at the counter
        for src, name, age, text, ans in [
            ("KIOSK", "Shyam Lal", 71, "चक्कर आते हैं और कमज़ोरी लगती है", {"category": "bukhar", "duration": "week_plus", "safety": "no"}),
            ("WEB", "Geeta", 30, "माहवारी में बहुत दर्द हो रहा है", {"category": "mahila"}),
        ]:
            i = sm.create_intake(conn, s, source=src, raw_transcript=text, answers=ans, name=name, age=age,
                                 phone="9000000103" if src == "WEB" else None)
            conn.execute("UPDATE intakes SET llm_status='FALLBACK', llm_summary_json=? WHERE id=?",
                         (json.dumps(llm_worker.template_brief(sm.get_intake(conn, i["id"]))), i["id"]))
    return {"seeded_tokens": issued}
