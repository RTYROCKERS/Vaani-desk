"""Channel orchestration: each flow does synchronous rules + DB work first, then emits events and schedules
the async LLM brief. Shared by REST routers and demo scenario injection so demos run the real pipeline."""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import secrets
import time
import uuid
from datetime import timedelta
from typing import Any

from . import clock
from . import state_machine as sm
from .hub import Hub
from .services import qr_service, stt_service, tts_service, voice_answers
from .services import question_scripts as qs
from .services.sms import SmsError
from .state_machine import DomainError

log = logging.getLogger("opd.flows")

OTP_TTL_S = 300
OTP_MAX_ATTEMPTS = 5
OTP_PER_PHONE_10MIN = 3
OTP_PER_PHONE_DAY = 10


def _ms(t0: float) -> int:
    return max(0, int((time.perf_counter() - t0) * 1000))


def track_url(hub: Hub, slug: str) -> str:
    # track.html?s= works everywhere: static GitHub Pages, nginx, and FastAPI (which redirects to /track/<slug>)
    return f"{hub.settings.frontend_base_url.rstrip('/')}/track.html?s={slug}"


def _trig(intake: dict[str, Any]) -> str:
    return ", ".join(json.loads(intake["red_flag_triggers"] or "[]"))


# --------------------------------------------------------------------------- audio


def _save_audio(hub: Hub, data: bytes, ext: str) -> tuple[str, str]:
    ref = uuid.uuid4().hex
    name = f"{ref}.{ext}"
    d = hub.settings.resolved_audio_dir
    d.mkdir(parents=True, exist_ok=True)
    (d / name).write_bytes(data)
    return ref, name


def _validate_audio(hub: Hub, data: bytes) -> tuple[str, str]:
    if not data:
        raise DomainError("empty_audio", "Audio upload is empty", 422)
    if len(data) > hub.settings.max_audio_bytes:
        raise DomainError("audio_too_large", "Audio exceeds size limit", 413)
    sniff = stt_service.sniff_audio(data)
    if not sniff:
        raise DomainError("unsupported_audio", "Unsupported audio format (wav/webm/ogg/mp3/m4a)", 415)
    return sniff


# --------------------------------------------------------------------------- kiosk


def _opd_info(hub: Hub, code: str | None) -> dict[str, Any] | None:
    """Public OPD facts for the patient screen (no queue data, no PII)."""
    if not code:
        return None
    with hub.db.read() as conn:
        try:
            o = sm.get_opd(conn, code)
        except DomainError:
            return None
    return {"opd_code": o["code"], "opd_name_en": o["name_en"], "opd_name_hi": o["name_hi"],
            "room_number": o["room_number"], "wayfinding_hi": o["wayfinding_hi"]}



async def kiosk_transcribe(hub: Hub, data: bytes, *, consent: bool, hint: str | None = None,
                           force_hint: bool = False) -> dict[str, Any]:
    if not consent:
        raise DomainError("consent_required", "Recording needs consent. Without consent, go directly to the counter.", 400)
    ctype, ext = _validate_audio(hub, data)
    stt = await stt_service.transcribe(hub, data, ctype, ext, hint, force_hint)
    ref, name = _save_audio(hub, data, ext)
    with hub.tx() as conn:
        conn.execute("INSERT INTO audio_clips(ref, path, transcript, confidence, latency_ms, size_bytes, created_at, "
                     "expires_at) VALUES(?,?,?,?,?,?,?,?)",
                     (ref, name, stt.text, stt.confidence, stt.latency_ms, len(data), clock.ts(),
                      clock.ts(clock.now() + timedelta(days=hub.settings.retention_days))))
    preview = sm.evaluate(stt.text, {}, None)["red_flag"]
    await hub.bus.publish("pipeline_step", "KIOSK", "STT",
                          f"[/kiosk] {stt.engine} transcribed audio ({stt.latency_ms} ms)"
                          + ("" if stt.ok else " — STT unavailable, clerk will listen"),
                          severity="INFO" if stt.ok else "WARN", latency_ms=stt.latency_ms,
                          payload={"engine": stt.engine, "ok": stt.ok})
    understanding = voice_answers.understand(stt.text) if stt.text else None
    if understanding:
        understanding["opd"] = _opd_info(hub, understanding["opd_code"])
    return {"audio_ref": ref, "transcript": stt.text, "confidence": stt.confidence, "latency_ms": stt.latency_ms,
            "engine": stt.engine, "stt_ok": stt.ok, "red_flag_preview": preview.is_red_flag,
            "low_confidence": stt.confidence < hub.settings.stt_low_confidence, "understanding": understanding}


def kiosk_understand(hub: Hub, text: str) -> dict[str, Any]:
    """Typed complaint → same pre-fill the kiosk gets from a spoken one (department, category, duration)."""
    u = voice_answers.understand(text)
    u["opd"] = _opd_info(hub, u["opd_code"])
    u["red_flag"] = sm.evaluate(text, {}, None)["red_flag"].is_red_flag
    return u


VOICE_ANSWER_KINDS = frozenset({"demographics", "confirm"})


async def kiosk_answer(hub: Hub, data: bytes, *, question_id: str, consent: bool,
                       hint: str | None = None) -> dict[str, Any]:
    """Hands-free answer to one kiosk question. The clip is transcribed and DISCARDED (only the complaint
    recording is kept for the clerk). Returns the matched option code, or null so the kiosk asks again."""
    if not consent:
        raise DomainError("consent_required", "Voice answers need consent — tap the answer instead.", 400)
    if question_id not in qs.ALL_QUESTIONS and question_id not in VOICE_ANSWER_KINDS:
        raise DomainError("unknown_question", "Unknown question", 422)
    ctype, ext = _validate_audio(hub, data)
    stt = await stt_service.transcribe(hub, data, ctype, ext, hint)
    # the demo mock "hears" a fixed knee-pain sentence; that is not an answer to this question
    text = "" if stt.engine == "demo-mock" and not hint else stt.text
    out: dict[str, Any] = {"question_id": question_id, "transcript": text, "stt_ok": stt.ok, "engine": stt.engine,
                           "latency_ms": stt.latency_ms, "code": None, "name": None, "age": None,
                           "red_flag": bool(text) and sm.evaluate(text, {}, None)["red_flag"].is_red_flag}
    if question_id == "demographics":
        out["name"] = voice_answers.extract_name(text)
        out["age"] = voice_answers.extract_age_loose(text)
    elif question_id == "confirm":
        out["code"] = voice_answers.match_answer("safety", text) if text else None
    else:
        out["code"] = voice_answers.match_answer(question_id, text)
    await hub.bus.publish("pipeline_step", "KIOSK", "STT",
                          f"[/kiosk] voice answer '{question_id}' → {out['code'] or ('name/age' if question_id == 'demographics' else 'unclear')} "
                          f"({stt.latency_ms} ms, {stt.engine})", latency_ms=stt.latency_ms,
                          severity="INFO" if stt.ok else "WARN", payload={"engine": stt.engine, "ok": stt.ok})
    return out


async def kiosk_submit(hub: Hub, body: Any) -> dict[str, Any]:
    t0 = time.perf_counter()
    answers = body.answers or {}
    transcript = (body.transcript or "").strip()
    clip = None
    if body.consent and body.audio_ref:
        with hub.db.read() as conn:
            clip = sm.row(conn.execute("SELECT * FROM audio_clips WHERE ref=?", (body.audio_ref,)).fetchone())
        if not clip or clip["intake_id"] is not None:
            raise DomainError("invalid_audio_ref", "Unknown or already-used audio reference", 422)
    if not transcript and clip:
        transcript = clip["transcript"] or ""
    if not transcript and not answers.get("category") and not answers.get("complaint"):
        raise DomainError("empty_intake", "Say or choose the problem first", 422)
    phone = sm.normalize_phone(body.phone)
    extra = (clip["transcript"],) if clip and clip["transcript"] and clip["transcript"] != transcript else ()
    with hub.tx() as conn:
        intake = sm.create_intake(
            conn, hub.settings, source="KIOSK", raw_transcript=transcript, answers=answers, name=body.patient_name,
            age=body.patient_age, gender=body.gender, phone=phone,
            stt_confidence=clip["confidence"] if clip else None, stt_latency_ms=clip["latency_ms"] if clip else None,
            audio_path=clip["path"] if clip else None, consent=body.consent, extra_texts=extra)
        if clip:
            conn.execute("UPDATE audio_clips SET intake_id=? WHERE ref=?", (intake["id"], clip["ref"]))
    rules_ms = _ms(t0)
    ref_number = intake["ref_code"].lstrip("#")
    if intake["status"] == sm.EMERGENCY:
        await _emergency(hub, intake, "KIOSK", rules_ms)
        return {"status": sm.EMERGENCY, "emergency": True, "ref_code": intake["ref_code"],
                "speak": {"text_hinglish": qs.PROMPTS["kiosk_emergency"], "text_hi": qs.PROMPTS["kiosk_emergency_hi"],
                          "text_en": qs.PROMPTS["kiosk_emergency_en"]},
                "rules_latency_ms": rules_ms}
    await hub.bus.publish("pipeline_step", "KIOSK", "RULES",
                          f"[/kiosk] Rules passed ({rules_ms} ms) → Draft {intake['ref_code']} pushed to /counter "
                          f"(suggested {intake['suggested_opd']})", latency_ms=rules_ms,
                          payload={"intake_id": intake["id"], "ref_code": intake["ref_code"]})
    await _queue_changed(hub, None, "draft_created")
    hub.llm.schedule(intake["id"])
    # The suggested department is shown to the patient as guidance; the counter clerk still confirms it.
    suggested = _opd_info(hub, intake["suggested_opd"]) if not intake["needs_review"] else None
    return {"status": intake["status"], "emergency": False, "ref_code": intake["ref_code"], "ref_number": ref_number,
            "readback": qs.readback(transcript, qs.validate_answers(answers), intake["patient_age"]),
            "speak": qs.kiosk_done(ref_number, suggested), "duplicate_warning": bool(intake["duplicate_warning"]),
            "suggested_opd": suggested, "rules_latency_ms": rules_ms}


async def _emergency(hub: Hub, intake: dict[str, Any], channel: str, latency: int, *, alert_counter: bool = True) -> None:
    msg = (f"[/{channel.lower() if channel != 'PHONE' else 'call'}] Red flag '{_trig(intake)}' caught by RAW_RULES "
           f"({latency} ms) → OPD booking blocked")
    payload = {"intake_id": intake["id"], "ref_code": intake["ref_code"], "source": intake["source"],
               "red_flag_source": "RAW_RULES", "triggers": json.loads(intake["red_flag_triggers"] or "[]")}
    if alert_counter:
        await hub.bus.publish("emergency_alert", channel, "ALERT", msg, severity="EMERGENCY", latency_ms=latency,
                              payload=payload, staff_payload={"phone": intake["phone"],
                                                              "audio_available": bool(intake["audio_path"])})
    else:
        await hub.bus.publish("event_log", channel, "ALERT", msg + ", 108 screen sent", severity="EMERGENCY",
                              latency_ms=latency, payload=payload)


async def _queue_changed(hub: Hub, opd: str | None, kind: str, **extra: Any) -> None:
    await hub.bus.publish("queue_update", "SYSTEM", "QUEUE", f"queue update: {kind}" + (f" ({opd})" if opd else ""),
                          payload={"opd_code": opd, "kind": kind, **extra}, persist=False)


# --------------------------------------------------------------------------- phone IVR


def _check_call(intake: dict[str, Any], call_token: str) -> None:
    if intake["source"] != "PHONE" or not intake["session_secret"] or \
            not hmac.compare_digest(intake["session_secret"], call_token or ""):
        raise DomainError("invalid_call", "Unknown call session", 404)


async def call_audio(hub: Hub, data: bytes, *, intake_id: int | None, call_token: str | None,
                     caller_number: str | None, age: int | None, consent: bool = True,
                     hint: str | None = None, force_hint: bool = False) -> dict[str, Any]:
    t0 = time.perf_counter()
    ctype, ext = _validate_audio(hub, data)
    stt = await stt_service.transcribe(hub, data, ctype, ext, hint, force_hint)
    name = None
    ref = None
    if consent:
        ref, name = _save_audio(hub, data, ext)
    phone = sm.normalize_phone(caller_number)
    with hub.tx() as conn:
        if intake_id is None:
            secret = secrets.token_urlsafe(16)
            intake = sm.create_intake(conn, hub.settings, source="PHONE", raw_transcript=stt.text, phone=phone,
                                      age=age, stt_confidence=stt.confidence, stt_latency_ms=stt.latency_ms,
                                      audio_path=name, consent=consent, session_secret=secret)
        else:
            intake = sm.get_intake(conn, intake_id)
            _check_call(intake, call_token or "")
            if intake["status"] != sm.IN_PROGRESS or intake["retry_count"] < 1:
                raise DomainError("invalid_state", "Re-recording is only allowed after pressing 2", 409)
            secret = intake["session_secret"]
            intake = sm.update_call_transcript(conn, hub.settings, intake, stt.text, stt.confidence, stt.latency_ms,
                                               name, age)
        if ref:
            conn.execute("INSERT INTO audio_clips(ref, path, transcript, confidence, latency_ms, size_bytes, intake_id, "
                         "created_at, expires_at) VALUES(?,?,?,?,?,?,?,?,?)",
                         (ref, name, stt.text, stt.confidence, stt.latency_ms, len(data), intake["id"], clock.ts(),
                          clock.ts(clock.now() + timedelta(days=hub.settings.retention_days))))
    ms = _ms(t0)
    await hub.bus.publish("pipeline_step", "PHONE", "STT", f"[/call] {stt.engine} transcribed 8 kHz audio "
                          f"({stt.latency_ms} ms)", latency_ms=stt.latency_ms, severity="INFO" if stt.ok else "WARN",
                          payload={"intake_id": intake["id"]})
    if intake["status"] == sm.EMERGENCY:
        await _emergency(hub, intake, "PHONE", ms)
        return {"intake_id": intake["id"], "call_token": secret, "emergency": True, "status": sm.EMERGENCY,
                "speak": {"text_hinglish": qs.PROMPTS["call_emergency"], "text_hi": qs.PROMPTS["call_emergency_hi"],
                          "text_en": qs.PROMPTS["call_emergency_en"]},
                "action": "DIAL_108"}
    rb = qs.readback(stt.text, {}, intake["patient_age"])["text_hinglish"] if stt.text else \
        "Maaf kijiye, awaaz saaf nahi aayi."
    return {"intake_id": intake["id"], "call_token": secret, "emergency": False, "status": intake["status"],
            "transcript": stt.text, "confidence": stt.confidence, "engine": stt.engine,
            "speak": {"text_hinglish": qs.call_confirm_prompt(rb),
                      "text_hi": qs.call_confirm_prompt_hi(stt.text, intake["patient_age"]),
                      "text_en": qs.call_confirm_prompt_en(stt.text, intake["patient_age"])}, "expect_dtmf": ["1", "2", "0"],
            "retry_count": intake["retry_count"]}


async def call_dtmf(hub: Hub, *, intake_id: int, call_token: str, digit: str) -> dict[str, Any]:
    with hub.tx() as conn:
        intake = sm.get_intake(conn, intake_id)
        _check_call(intake, call_token)
        if intake["status"] != sm.IN_PROGRESS:
            raise DomainError("invalid_state", f"Call is already {intake['status']}", 409)
        if digit == "1":
            intake = sm.set_prebooked(conn, hub.settings, intake_id)
        elif digit == "2":
            retries = intake["retry_count"] + 1
            if retries >= 2:
                intake = sm.set_escalated(conn, intake_id, retries)
            else:
                conn.execute("UPDATE intakes SET retry_count=? WHERE id=?", (retries, intake_id))
                intake = sm.get_intake(conn, intake_id)
        elif digit == "0":
            intake = sm.set_escalated(conn, intake_id)
        else:
            raise DomainError("invalid_digit", "Press 1, 2 or 0", 422)
    if intake["status"] == sm.PRE_BOOKED:
        await hub.bus.publish("pipeline_step", "PHONE", "INTAKE", f"[/call] Caller pressed 1 → {intake['ref_code']} "
                              "PRE_BOOKED (no queue slot until counter check-in)",
                              payload={"intake_id": intake_id, "ref_code": intake["ref_code"]})
        await _queue_changed(hub, None, "prebooked")
        hub.llm.schedule(intake_id)
        cutoff = intake["checkin_cutoff_at"][11:16]
        opd = _opd_info(hub, intake["suggested_opd"]) if not intake["needs_review"] else None
        url = track_url(hub, intake["track_slug"])
        sms_status = "not_configured"
        if hub.sms.enabled and intake["phone"]:
            try:
                await hub.sms.send_booking_confirmation(
                    intake["phone"],
                    ref_code=intake["ref_code"],
                    opd_name_en=opd["opd_name_en"] if opd else "OPD Registration",
                    room_number=str(opd["room_number"]) if opd else "Counter",
                    checkin_cutoff_hhmm=cutoff or "today",
                    track_url=url,
                    hospital_name=hub.settings.hospital_name_hi,
                )
                sms_status = "sent"
                await hub.bus.publish(
                    "pipeline_step",
                    "PHONE",
                    "INTAKE",
                    f"[/call] SMS confirmation sent for {intake['ref_code']}",
                    payload={"intake_id": intake_id, "ref_code": intake["ref_code"]},
                )
            except SmsError as exc:
                sms_status = "failed"
                log.warning(
                    "sms_call_booking_failed",
                    extra={"ref_code": intake["ref_code"], "phone": sm.mask_phone(intake["phone"]), "error": str(exc)},
                )
        dept_hi = f" आपकी बात के हिसाब से {opd['opd_name_hi']} विभाग, कमरा {opd['room_number']}।" if opd else ""
        dept_en = f" Based on what you said: {opd['opd_name_en']}, room {opd['room_number']}." if opd else ""
        return {"status": sm.PRE_BOOKED, "ref_code": intake["ref_code"], "checkin_cutoff_at": intake["checkin_cutoff_at"],
                "suggested_opd": opd,
                "track_slug": intake["track_slug"], "track_url": url,
                "sms_sent": sms_status == "sent", "sms_status": sms_status,
                "speak": {"text_hinglish": qs.call_booked(intake["ref_code"], cutoff),
                          "text_hi": qs.call_booked_hi(intake["ref_code"], cutoff) + dept_hi,
                          "text_en": qs.call_booked_en(intake["ref_code"], cutoff) + dept_en}, "hangup": True}
    if intake["status"] == sm.ESCALATED:
        await hub.bus.publish("pipeline_step", "PHONE", "COUNTER",
                              f"[/call] {intake['ref_code']} → Manual escalation (callback list, audio attached)",
                              severity="WARN", payload={"intake_id": intake_id, "ref_code": intake["ref_code"],
                                                        "retry_count": intake["retry_count"]})
        await _queue_changed(hub, None, "escalated")
        hub.llm.schedule(intake_id)
        return {"status": sm.ESCALATED, "ref_code": intake["ref_code"],
                "speak": {"text_hinglish": qs.PROMPTS["call_escalated"], "text_hi": qs.PROMPTS["call_escalated_hi"],
                          "text_en": qs.PROMPTS["call_escalated_en"]},
                "hangup": True}
    return {"status": intake["status"], "retry_count": intake["retry_count"], "record_again": True,
            "speak": {"text_hinglish": qs.PROMPTS["call_retry"], "text_hi": qs.PROMPTS["call_retry_hi"],
                      "text_en": qs.PROMPTS["call_retry_en"]}}


# --------------------------------------------------------------------------- web booking


def _otp_hash(hub: Hub, phone: str, code: str) -> str:
    return hmac.new(hub.otp_salt, f"{phone}:{code}".encode(), hashlib.sha256).hexdigest()


async def web_otp_request(hub: Hub, raw_phone: str, client_ip: str, label: str = "/web") -> dict[str, Any]:
    """SMS OTP via TextBee (demo OTP on screen when TextBee isn't configured, never in production)."""
    phone = sm.normalize_phone(raw_phone, required=True)
    if not hub.limiter.allow(f"otp-ip:{client_ip}", 10, 600):
        raise DomainError("rate_limited", "Too many OTP requests. Try later.", 429)
    with hub.tx() as conn:
        recent = conn.execute("SELECT COUNT(*) FROM web_otps WHERE phone=? AND created_at > ?",
                              (phone, clock.ts(clock.now() - timedelta(minutes=10)))).fetchone()[0]
        day = conn.execute("SELECT COUNT(*) FROM web_otps WHERE phone=? AND created_at > ?",
                           (phone, clock.ts(clock.now() - timedelta(days=1)))).fetchone()[0]
        if recent >= OTP_PER_PHONE_10MIN or day >= OTP_PER_PHONE_DAY:
            raise DomainError("rate_limited", "Too many OTP requests for this number. Try later.", 429)
        code = f"{secrets.randbelow(10000):04d}"
        conn.execute("INSERT INTO web_otps(phone, otp_hash, expires_at, created_at) VALUES(?,?,?,?)",
                     (phone, _otp_hash(hub, phone, code), clock.ts(clock.now() + timedelta(seconds=OTP_TTL_S)),
                      clock.ts()))

    sms_sent = False
    if hub.sms.enabled:
        try:
            await hub.sms.send_otp(phone, code, hospital_name=hub.settings.hospital_name_hi)
            sms_sent = True
        except SmsError as exc:
            log.warning("sms_otp_failed", extra={"phone": sm.mask_phone(phone), "error": str(exc)})

    if sms_sent:
        await hub.bus.publish("pipeline_step", "WEB", "INTAKE", f"[{label}] SMS OTP sent to {sm.mask_phone(phone)}")
        return {"sent": True, "expires_in_s": OTP_TTL_S, "channel": "sms", "sms_sent": True}

    await hub.bus.publish("pipeline_step", "WEB", "INTAKE", f"[{label}] Demo OTP issued for {sm.mask_phone(phone)}")
    out: dict[str, Any] = {"sent": True, "expires_in_s": OTP_TTL_S, "channel": "demo", "sms_sent": False}
    if hub.settings.show_demo_otp:
        out["demo_otp"] = code
        out["demo_note"] = (
            "SMS delivery failed — using demo OTP fallback."
            if hub.sms.enabled
            else "Demo mode: no SMS is sent. Use this OTP."
        )
    return out


def verify_otp(conn, hub: Hub, phone: str, code: str) -> None:
    r = conn.execute("SELECT * FROM web_otps WHERE phone=? AND verified=0 AND expires_at > ? ORDER BY id DESC LIMIT 1",
                     (phone, clock.ts())).fetchone()
    if not r or r["attempts"] >= OTP_MAX_ATTEMPTS:
        raise DomainError("invalid_otp", "OTP expired or not requested. Request a new OTP.", 400)
    if not hmac.compare_digest(r["otp_hash"], _otp_hash(hub, phone, code)):
        conn.execute("UPDATE web_otps SET attempts=attempts+1 WHERE id=?", (r["id"],))
        raise DomainError("invalid_otp", "Incorrect OTP", 400)
    conn.execute("UPDATE web_otps SET verified=1 WHERE id=?", (r["id"],))


def _link_user(conn, intake_id: int, client: dict[str, Any] | None) -> None:
    if client:
        conn.execute("UPDATE intakes SET user_id=? WHERE id=?", (client["id"], intake_id))


async def web_submit(hub: Hub, body: Any, client: dict[str, Any] | None = None) -> dict[str, Any]:
    t0 = time.perf_counter()
    phone = client["phone"] if client else sm.normalize_phone(body.phone, required=True)
    answers = {**(body.answers or {}), "complaint": body.complaint}
    # Raw-text red-flag blocker runs FIRST — an emergency is always sent to 108, even with a bad OTP.
    pre = sm.evaluate(body.complaint, qs.validate_answers(answers), body.patient_age)["red_flag"]
    otp_ok = True
    if not client:
        try:
            if not body.otp:
                raise DomainError("invalid_otp", "Enter the 4-digit OTP sent via SMS.", 400)
            with hub.tx() as conn:
                verify_otp(conn, hub, phone, body.otp)
        except DomainError:
            if not pre.is_red_flag:
                raise
            otp_ok = False
    if pre.is_red_flag:
        with hub.tx() as conn:
            intake = sm.create_intake(conn, hub.settings, source="WEB", raw_transcript=body.complaint, answers=answers,
                                      name=body.patient_name if otp_ok else None, age=body.patient_age,
                                      gender=body.gender, phone=phone if otp_ok else None, consent=True)
            sm.ack_emergency(conn, intake["id"], "Remote web user shown Dial-108 screen")
            _link_user(conn, intake["id"], client)
        await _emergency(hub, intake, "WEB", _ms(t0), alert_counter=False)
        return {"result": "108_BLOCK", "booked": False, "message": qs.PROMPTS["web_108"], "tel": "108"}
    with hub.tx() as conn:
        intake = sm.create_intake(conn, hub.settings, source="WEB", raw_transcript=body.complaint, answers=answers,
                                  name=body.patient_name, age=body.patient_age, gender=body.gender, phone=phone)
        _link_user(conn, intake["id"], client)
        opd = sm.get_opd(conn, intake["suggested_opd"])
    ms = _ms(t0)
    await hub.bus.publish("pipeline_step", "WEB", "RULES", f"[/web] Rules passed ({ms} ms) → {intake['ref_code']} "
                          f"PRE_BOOKED for {opd['code']}", latency_ms=ms,
                          payload={"intake_id": intake["id"], "ref_code": intake["ref_code"]})
    await _queue_changed(hub, None, "prebooked")
    hub.llm.schedule(intake["id"])
    url = track_url(hub, intake["track_slug"])
    sms_status = "not_configured"
    if hub.sms.enabled:
        try:
            cutoff_hhmm = str(intake["checkin_cutoff_at"] or "")[11:16] or "today"
            await hub.sms.send_booking_confirmation(
                phone,
                ref_code=intake["ref_code"],
                opd_name_en=opd["name_en"],
                room_number=str(opd["room_number"]),
                checkin_cutoff_hhmm=cutoff_hhmm,
                track_url=url,
                hospital_name=hub.settings.hospital_name_hi,
            )
            sms_status = "sent"
            await hub.bus.publish(
                "pipeline_step",
                "WEB",
                "INTAKE",
                f"[/web] SMS confirmation & tracker sent for {intake['ref_code']}",
                payload={"intake_id": intake["id"], "ref_code": intake["ref_code"]},
            )
        except SmsError as exc:
            sms_status = "failed"
            log.warning(
                "sms_web_booking_failed",
                extra={"ref_code": intake["ref_code"], "phone": sm.mask_phone(phone), "error": str(exc)},
            )
    # Zero medical history in the response: reference, routing/wayfinding and the tracker link only.
    return {"result": "PRE_BOOKED", "booked": True, "ref_code": intake["ref_code"],
            "opd": {"code": opd["code"], "name_en": opd["name_en"], "name_hi": opd["name_hi"],
                    "room_number": opd["room_number"], "wayfinding_hi": opd["wayfinding_hi"]},
            "checkin_cutoff_at": intake["checkin_cutoff_at"],
            "checkin_note": "Check in at the registration counter before the cutoff; unchecked bookings lapse.",
            "track_slug": intake["track_slug"], "track_url": url, "qr_svg": qr_service.qr_data_uri(url),
            "sms_sent": sms_status == "sent", "sms_status": sms_status}


# --------------------------------------------------------------------------- counter


async def counter_confirm(hub: Hub, intake_id: int, body: Any) -> dict[str, Any]:
    t0 = time.perf_counter()
    with hub.tx() as conn:
        token = sm.confirm_intake(conn, hub.settings, intake_id, final_opd=body.final_opd,
                                  priority_reason=body.priority_reason, clerk_note=body.clerk_note,
                                  patient_name=body.patient_name, patient_age=body.patient_age, gender=body.gender,
                                  patient_id=body.patient_id)
        intake = sm.get_intake(conn, intake_id)
    ms = _ms(t0)
    url = track_url(hub, token["track_slug"])
    await hub.bus.publish("pipeline_step", "COUNTER", "COUNTER",
                          f"[/counter] Clerk confirmed {intake['ref_code']} → Issued Token {token['token_number']} "
                          f"({token['opd_code']}, Room {token['room_number']})"
                          + (" [override]" if intake["opd_overridden"] else "")
                          + f" · brief {intake['llm_status'].lower()}", latency_ms=ms,
                          payload={"intake_id": intake_id, "token_id": token["id"], "opd_code": token["opd_code"],
                                   "token_number": token["token_number"]})
    await _queue_changed(hub, token["opd_code"], "token_issued", token_id=token["id"])
    sms_status = "not_configured"
    if hub.sms.enabled and intake["phone"]:
        try:
            await hub.sms.send_token_issued(
                intake["phone"],
                token_number=token["token_number"],
                opd_name_en=token["opd"]["name_en"],
                room_number=str(token["room_number"]),
                track_url=url,
                hospital_name=hub.settings.hospital_name_hi,
            )
            sms_status = "sent"
        except SmsError as exc:
            sms_status = "failed"
            log.warning(
                "sms_token_issued_failed",
                extra={"token_number": token["token_number"], "phone": sm.mask_phone(intake["phone"]), "error": str(exc)},
            )
    return {"token_id": token["id"], "token_number": token["token_number"], "opd_code": token["opd_code"],
            "room_number": token["room_number"], "queue_bucket": token["queue_bucket"],
            "priority_reason": token["priority_reason"], "track_slug": token["track_slug"], "track_url": url,
            "qr_svg": qr_service.qr_data_uri(url), "wayfinding_hi": token["opd"]["wayfinding_hi"],
            "opd_name_hi": token["opd"]["name_hi"], "opd_name_en": token["opd"]["name_en"],
            "issue_latency_ms": ms, "llm_status": intake["llm_status"],
            "sms_sent": sms_status == "sent", "sms_status": sms_status}


# --------------------------------------------------------------------------- doctor


async def doctor_call_next(hub: Hub, opd_code: str) -> dict[str, Any]:
    with hub.tx() as conn:
        res = sm.call_next(conn, opd_code)
    called = res["called"]
    if not called:
        await _queue_changed(hub, opd_code, "queue_empty")
        return {"called": None, "completed_token_id": res["completed_token_id"], "message": "No patients waiting"}
    ann = hub.next_announcement({"opd_code": opd_code, "token_number": called["token_number"],
                                 "room_number": called["room_number"], "repeat": 2, "gap_ms": 4000, "chime": True,
                                 **tts_service.announcement(called["token_number"], called["room_number"])})
    await hub.bus.publish("display_announce", "DOCTOR", "DISPLAY",
                          f"[/doctor] Call Next {opd_code} → Token {called['token_number']} → Room {called['room_number']}",
                          payload=ann)
    await _queue_changed(hub, opd_code, "called", token_id=called["id"])
    return {"called": {"token_id": called["id"], "token_number": called["token_number"],
                       "room_number": called["room_number"], "bucket": called["queue_bucket"]},
            "completed_token_id": res["completed_token_id"], "announcement": ann}


async def doctor_token_action(hub: Hub, token_id: int, action: str, body: Any | None = None) -> dict[str, Any]:
    with hub.tx() as conn:
        if action == "absent":
            out = {"token": sm.mark_absent(conn, token_id)}
        elif action == "recall":
            out = {"token": sm.recall(conn, token_id)}
        elif action == "complete":
            out = {"token": sm.complete(conn, token_id)}
        elif action == "refer":
            out = sm.refer(conn, hub.settings, token_id, target_opd=body.target_opd, note=body.note,
                           next_stops=body.next_stops)
        else:  # pragma: no cover
            raise DomainError("bad_action", action, 400)
    tok = out["token"]
    await _queue_changed(hub, tok["opd_code"], action, token_id=token_id)
    ref = out.get("referral")
    if ref:
        child = ref["token"]
        msg = (f"[/doctor] Token {tok['token_number']} referred {tok['opd_code']} → {child['opd_code']} "
               + ("(OPD closed: next-day priority)" if ref["next_day"] else f"→ linked Token {child['token_number']}"))
        await hub.bus.publish("pipeline_step", "DOCTOR", "QUEUE", msg, payload={"token_id": token_id,
                                                                                 "child_token_id": child["id"]})
        await _queue_changed(hub, child["opd_code"], "referral_in", token_id=child["id"])
    elif action in ("recall", "absent"):
        await hub.bus.publish("pipeline_step", "DOCTOR", "QUEUE",
                              f"[/doctor] Token {tok['token_number']} {action} ({tok['opd_code']}, recalls {tok['recall_count']}/2)",
                              payload={"token_id": token_id})
    return out
