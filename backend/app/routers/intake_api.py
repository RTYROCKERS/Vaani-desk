"""Patient-facing intake channels: /api/kiosk/*, /api/call/*, /api/web/*. No PIN (public), rate-limited,
and none of these endpoints ever returns medical history or phone-number lookups."""
from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile

from .. import flows
from ..models import CallDtmf, KioskSubmit, KioskUnderstand, OtpRequest, WebSubmit
from .deps import client_ip, get_hub, not_in_outage, optional_user, rate_limit

router = APIRouter(prefix="/api", dependencies=[Depends(not_in_outage)])


async def _read(upload: UploadFile, limit: int) -> bytes:
    return await upload.read(limit + 1)  # one extra byte so oversize uploads are detected and rejected (413)


@router.post("/kiosk/transcribe", dependencies=[Depends(rate_limit("kiosk-stt", 30, 60))])
async def kiosk_transcribe(request: Request, file: UploadFile = File(...), consent: bool = Form(...)):
    hub = get_hub(request)
    return await flows.kiosk_transcribe(hub, await _read(file, hub.settings.max_audio_bytes), consent=consent)


@router.post("/kiosk/understand", dependencies=[Depends(rate_limit("kiosk-understand", 60, 60))])
def kiosk_understand(body: KioskUnderstand, request: Request):
    return flows.kiosk_understand(get_hub(request), body.text)


@router.post("/kiosk/answer", dependencies=[Depends(rate_limit("kiosk-answer", 60, 60))])
async def kiosk_answer(request: Request, file: UploadFile = File(...), question_id: str = Form(..., max_length=32),
                       consent: bool = Form(...), hint: str | None = Form(None, max_length=200)):
    """Voice answer to one kiosk question. `hint` only steers the DEMO_MODE mock (ignored with live STT)."""
    hub = get_hub(request)
    return await flows.kiosk_answer(hub, await _read(file, hub.settings.max_audio_bytes), question_id=question_id,
                                    consent=consent, hint=hint)


@router.post("/kiosk/submit", dependencies=[Depends(rate_limit("kiosk-submit", 30, 60))])
async def kiosk_submit(body: KioskSubmit, request: Request):
    return await flows.kiosk_submit(get_hub(request), body)


@router.post("/call/audio", dependencies=[Depends(rate_limit("call-audio", 30, 60))])
async def call_audio(request: Request, file: UploadFile = File(...), intake_id: int | None = Form(None),
                     call_token: str | None = Form(None, max_length=64), caller_number: str | None = Form(None, max_length=20),
                     age: int | None = Form(None, ge=0, le=120), consent: bool = Form(True)):
    hub = get_hub(request)
    return await flows.call_audio(hub, await _read(file, hub.settings.max_audio_bytes), intake_id=intake_id,
                                  call_token=call_token, caller_number=caller_number, age=age, consent=consent)


@router.post("/call/dtmf", dependencies=[Depends(rate_limit("call-dtmf", 60, 60))])
async def call_dtmf(body: CallDtmf, request: Request):
    return await flows.call_dtmf(get_hub(request), intake_id=body.intake_id, call_token=body.call_token, digit=body.digit)


@router.post("/web/otp/request", dependencies=[Depends(rate_limit("otp", 10, 600))])
async def web_otp(body: OtpRequest, request: Request):
    return await flows.web_otp_request(get_hub(request), body.phone, client_ip(request))


@router.post("/web/submit", dependencies=[Depends(rate_limit("web-submit", 20, 600))])
async def web_submit(body: WebSubmit, request: Request, user: dict | None = Depends(optional_user)):
    """Booking needs the 4-digit SMS OTP for the phone. A logged-in patient (CLIENT) books with the account's phone
    (verified at registration) without a fresh OTP, and the booking is linked to the account (My visits)."""
    client = user if user and user["role"] == "CLIENT" else None
    return await flows.web_submit(get_hub(request), body, client=client)
