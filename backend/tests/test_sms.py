"""Unit & integration tests for TextBee SMS delivery (web booking, counter token, call IVR, emergency)."""
from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from app.services.sms import SmsError, TextBeeSmsClient, format_e164_phone

from .conftest import STAFF, confirm, kiosk, wav_bytes, web_book


class FakeSms:
    """In-memory stand-in for TextBeeSmsClient."""

    def __init__(self, *, enabled: bool = True, fail: bool = False):
        self.enabled = enabled
        self.fail = fail
        self.sent: list[tuple[str, dict]] = []

    async def send_otp(self, phone: str, code: str, **kw):
        if self.fail:
            raise SmsError("Simulated TextBee outage")
        self.sent.append(("otp", {"phone": phone, "code": code, **kw}))
        return {"ok": True}

    async def send_booking_confirmation(self, phone: str, **kw):
        if self.fail:
            raise SmsError("Simulated TextBee outage")
        self.sent.append(("booking", {"phone": phone, **kw}))
        return {"ok": True}

    async def send_token_issued(self, phone: str, **kw):
        if self.fail:
            raise SmsError("Simulated TextBee outage")
        self.sent.append(("token", {"phone": phone, **kw}))
        return {"ok": True}

    async def send_emergency_confirmation(self, phone: str, **kw):
        if self.fail:
            raise SmsError("Simulated TextBee outage")
        self.sent.append(("emergency", {"phone": phone, **kw}))
        return {"ok": True}

    async def close(self):
        pass


# --------------------------------------------------------------------------- unit tests


def test_format_e164_phone():
    assert format_e164_phone("9876543210") == "+919876543210"
    assert format_e164_phone("098765 43210") == "+919876543210"
    assert format_e164_phone("+91 98765-43210") == "+919876543210"
    assert format_e164_phone("919876543210") == "+919876543210"
    with pytest.raises(SmsError):
        format_e164_phone("123")


def test_textbee_client_posts_expected_payload_and_headers():
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(201, json={"success": True, "id": "msg_1"})

    async def run():
        cli = TextBeeSmsClient("tb_secret_key", "dev_123", base_url="https://api.textbee.dev/api/v1")
        cli._client = httpx.AsyncClient(
            base_url=cli.base_url,
            headers={"x-api-key": cli.api_key},
            transport=httpx.MockTransport(handler),
        )
        res = await cli.send_sms("9876543210", "Hello OPD")
        await cli.close()
        return res

    out = asyncio.run(run())
    assert out["success"] is True
    assert len(captured) == 1
    req = captured[0]
    assert str(req.url) == "https://api.textbee.dev/api/v1/gateway/send-sms"
    assert req.headers["x-api-key"] == "tb_secret_key"
    body = json.loads(req.content)
    assert body == {"recipients": ["+919876543210"], "message": "Hello OPD", "deviceId": "dev_123"}


def test_textbee_client_omits_device_id_when_empty_and_raises_on_http_error():
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(401, json={"message": "Invalid API key"})

    async def run():
        cli = TextBeeSmsClient("bad_key", "")
        cli._client = httpx.AsyncClient(
            base_url=cli.base_url,
            headers={"x-api-key": cli.api_key},
            transport=httpx.MockTransport(handler),
        )
        try:
            await cli.send_sms("9876543210", "Hi")
        finally:
            await cli.close()

    with pytest.raises(SmsError, match="HTTP 401"):
        asyncio.run(run())
    assert "deviceId" not in seen[0]


# --------------------------------------------------------------------------- integration tests


def test_web_booking_sends_sms_when_enabled(make_client):
    sms = FakeSms()
    c = make_client(sms=sms)
    assert c.get("/api/config").json()["features"]["sms"] == "live"
    otp_r = c.post("/api/web/otp/request", json={"phone": "9876543210"})
    assert otp_r.status_code == 200
    otp_body = otp_r.json()
    assert otp_body["sms_sent"] is True and otp_body["channel"] == "sms" and "demo_otp" not in otp_body
    assert sms.sent[0][0] == "otp"
    code = sms.sent[0][1]["code"]
    r = c.post("/api/web/submit", json={"phone": "9876543210", "otp": code, "patient_name": "Sunita Devi",
                                        "patient_age": 55, "complaint": "Ghutne mein dard hai 3 din se", "answers": {}})
    assert r.status_code == 200
    body = r.json()
    assert body["booked"] is True
    assert body["sms_sent"] is True and body["sms_status"] == "sent"
    assert len(sms.sent) == 2
    kind, data = sms.sent[1]
    assert kind == "booking"
    assert data["phone"] == "9876543210"
    assert data["ref_code"] == body["ref_code"]
    assert data["track_url"] == body["track_url"]


def test_web_booking_survives_sms_failure(make_client):
    sms = FakeSms(fail=True)
    c = make_client(sms=sms)
    otp_r = c.post("/api/web/otp/request", json={"phone": "9876543211"})
    assert otp_r.status_code == 200
    otp_body = otp_r.json()
    assert otp_body["sms_sent"] is False and otp_body["channel"] == "demo" and otp_body["demo_otp"]
    r = c.post("/api/web/submit", json={"phone": "9876543211", "otp": otp_body["demo_otp"], "patient_name": "Ravi Kumar",
                                        "patient_age": 32, "complaint": "Bukhar hai 2 din se", "answers": {}})
    assert r.status_code == 200
    body = r.json()
    assert body["booked"] is True
    assert body["sms_sent"] is False and body["sms_status"] == "failed"


def test_counter_confirm_sends_token_sms_when_phone_present(make_client):
    sms = FakeSms()
    c = make_client(sms=sms)
    res = kiosk(c, "bukhar hai", phone="9876543212")
    tok = confirm(c, res["ref_code"], final_opd="MED")
    assert tok["sms_sent"] is True and tok["sms_status"] == "sent"
    assert sms.sent[-1][0] == "token"
    assert sms.sent[-1][1]["token_number"] == tok["token_number"]


def test_call_dtmf_prebooking_sends_sms(make_client):
    sms = FakeSms()
    c = make_client(sms=sms)
    files = {"file": ("a.wav", wav_bytes(), "audio/wav")}
    call = c.post("/api/call/audio", files=files, data={"caller_number": "9876543213"}).json()
    dtmf = c.post("/api/call/dtmf", json={"intake_id": call["intake_id"], "call_token": call["call_token"], "digit": "1"}).json()
    assert dtmf["status"] == "PRE_BOOKED"
    assert dtmf["sms_sent"] is True and dtmf["sms_status"] == "sent"
    assert sms.sent[-1][0] == "booking"


def test_emergency_case_sends_sms(make_client):
    sms = FakeSms()
    c = make_client(sms=sms)
    r = c.post(
        "/api/emergency/cases",
        json={"patient_name": "Ramesh", "phone": "9876543214", "pickup_address": "12 Civil Lines, Prayagraj"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["sms_sent"] is True and body["sms_status"] == "sent"
    assert sms.sent[-1][0] == "emergency"
    assert sms.sent[-1][1]["case_ref"] == body["case_ref"]
