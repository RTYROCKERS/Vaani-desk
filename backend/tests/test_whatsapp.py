"""Meta WhatsApp Cloud API integration: QR PNG generation, OTP delivery, booking QR+link, and graceful fallback."""
from __future__ import annotations

import json
import struct
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services import qr_service
from app.services.whatsapp import WhatsAppClient, WhatsAppError, format_wa_phone


@pytest.fixture
def anyio_backend():
    return "asyncio"


def test_qr_png_produces_valid_png():
    raw = qr_service.qr_png("https://hospital.example/track/AbCdEfGh1234")
    assert raw.startswith(b"\x89PNG\r\n\x1a\n")
    assert raw[12:16] == b"IHDR"
    w, h, bit_depth, color_type = struct.unpack(">IIBB", raw[16:26])
    assert w == h and w >= 200
    assert bit_depth == 8 and color_type == 0
    assert b"IDAT" in raw and raw.endswith(b"IEND\xaeB`\x82")


def test_format_wa_phone():
    assert format_wa_phone("9876543210") == "919876543210"
    assert format_wa_phone("09876543210") == "919876543210"
    assert format_wa_phone("+91 98765-43210") == "919876543210"
    assert format_wa_phone("919876543210") == "919876543210"


@pytest.mark.anyio
async def test_whatsapp_client_otp_and_booking_media_upload():
    calls: list[tuple[str, str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/media"):
            calls.append(("media", request.headers.get("authorization", ""), request.content))
            return httpx.Response(200, json={"id": "media_12345"})
        body = json.loads(request.content.decode("utf-8"))
        calls.append(("messages", request.headers.get("authorization", ""), body))
        return httpx.Response(200, json={"messages": [{"id": "wamid.ok"}]})

    wa = WhatsAppClient("tok_secret", "10987654321", api_version="v21.0")
    wa._client = httpx.AsyncClient(
        base_url="https://graph.facebook.com/v21.0",
        headers={"Authorization": "Bearer tok_secret"},
        transport=httpx.MockTransport(handler),
    )
    try:
        assert wa.enabled
        await wa.send_otp("9876543210", "4321", hospital_name="SRN Aspatal")
        await wa.send_booking_qr(
            "9876543210",
            ref_code="W-001",
            opd_name_en="General Medicine",
            opd_name_hi="सामान्य चिकित्सा",
            room_number="101",
            wayfinding_hi="भूतल बाएँ",
            checkin_cutoff_hhmm="15:00",
            track_url="https://opd.example/track/AbCdEfGh1234",
            qr_png_bytes=qr_service.qr_png("https://opd.example/track/AbCdEfGh1234"),
        )
    finally:
        await wa.close()

    assert len(calls) == 3
    assert calls[0][0] == "messages" and calls[0][1] == "Bearer tok_secret"
    assert calls[0][2]["to"] == "919876543210" and calls[0][2]["type"] == "text"
    assert "4321" in calls[0][2]["text"]["body"]

    assert calls[1][0] == "media" and b"\x89PNG\r\n\x1a\n" in calls[1][2]
    assert calls[2][0] == "messages" and calls[2][2]["type"] == "image"
    assert calls[2][2]["image"]["id"] == "media_12345"
    assert "W-001" in calls[2][2]["image"]["caption"]
    assert "https://opd.example/track/AbCdEfGh1234" in calls[2][2]["image"]["caption"]


@pytest.mark.anyio
async def test_whatsapp_client_template_mode():
    payloads: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/media"):
            return httpx.Response(200, json={"id": "media_tpl"})
        payloads.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"messages": [{"id": "wamid.tpl"}]})

    wa = WhatsAppClient(
        "tok_secret",
        "10987654321",
        otp_template="opd_otp_auth",
        booking_template="opd_booking_qr",
    )
    wa._client = httpx.AsyncClient(
        base_url="https://graph.facebook.com/v21.0",
        transport=httpx.MockTransport(handler),
    )
    try:
        await wa.send_otp("9876543210", "9876")
        await wa.send_booking_qr(
            "9876543210",
            ref_code="W-009",
            opd_name_en="General Medicine",
            opd_name_hi="सामान्य चिकित्सा",
            room_number="101",
            wayfinding_hi="भूतल बाएँ",
            checkin_cutoff_hhmm="15:00",
            track_url="https://opd.example/track/AbCdEfGh1234",
            qr_png_bytes=b"\x89PNG\r\n\x1a\n",
        )
    finally:
        await wa.close()

    assert payloads[0]["type"] == "template"
    assert payloads[0]["template"]["name"] == "opd_otp_auth"
    assert payloads[1]["type"] == "template"
    assert payloads[1]["template"]["name"] == "opd_booking_qr"
    assert payloads[1]["template"]["components"][0]["parameters"][0]["image"]["id"] == "media_tpl"


class FakeWhatsApp:
    enabled = True

    def __init__(self, fail: bool = False):
        self.fail = fail
        self.otps: list[tuple[str, str]] = []
        self.bookings: list[dict[str, Any]] = []

    async def send_otp(self, phone: str, code: str, *, hospital_name: str = "") -> dict[str, Any]:
        if self.fail:
            raise WhatsAppError("simulated Meta outage")
        self.otps.append((phone, code))
        return {"messages": [{"id": "wamid.otp"}]}

    async def send_booking_qr(self, phone: str, **kwargs: Any) -> dict[str, Any]:
        if self.fail:
            raise WhatsAppError("simulated Meta outage")
        self.bookings.append({"phone": phone, **kwargs})
        return {"messages": [{"id": "wamid.qr"}]}

    async def close(self) -> None:
        return None


def _make_client(tmp_path: Path, wa: FakeWhatsApp) -> TestClient:
    s = Settings(
        app_env="test",
        data_dir=tmp_path,
        retention_interval_s=0,
        demo_mode=True,
        frontend_base_url="https://opd.example",
    )
    return TestClient(create_app(s, whatsapp=wa))


def test_web_flow_sends_whatsapp_otp_and_booking_qr(tmp_path: Path):
    wa = FakeWhatsApp(fail=False)
    with _make_client(tmp_path, wa) as c:
        cfg = c.get("/api/config").json()
        assert cfg["features"]["sms_otp"] == "live"

        r_otp = c.post("/api/web/otp/request", json={"phone": "9876543210"})
        assert r_otp.status_code == 200
        otp_body = r_otp.json()
        assert otp_body["whatsapp_sent"] is True
        assert otp_body["channel"] == "whatsapp"
        assert "demo_otp" not in otp_body
        assert len(wa.otps) == 1
        sent_code = wa.otps[0][1]

        r_sub = c.post(
            "/api/web/submit",
            json={
                "phone": "9876543210",
                "otp": sent_code,
                "patient_name": "Ramesh Kumar",
                "patient_age": 42,
                "gender": "M",
                "complaint": "fever and cough for 2 days",
                "answers": {"duration": "2-3 days"},
            },
        )
        assert r_sub.status_code == 200
        body = r_sub.json()
        assert body["result"] == "PRE_BOOKED"
        assert body["whatsapp_sent"] is True
        assert body["whatsapp_status"] == "sent"
        assert len(wa.bookings) == 1
        sent = wa.bookings[0]
        assert sent["ref_code"] == body["ref_code"]
        assert sent["track_url"] == body["track_url"]
        assert sent["qr_png_bytes"].startswith(b"\x89PNG\r\n\x1a\n")


def test_web_flow_falls_back_gracefully_when_whatsapp_fails(tmp_path: Path):
    wa = FakeWhatsApp(fail=True)
    with _make_client(tmp_path, wa) as c:
        r_otp = c.post("/api/web/otp/request", json={"phone": "9876543211"})
        assert r_otp.status_code == 200
        otp_body = r_otp.json()
        assert otp_body["whatsapp_sent"] is False
        assert otp_body["demo_otp"]  # fallback kept user unblocked

        r_sub = c.post(
            "/api/web/submit",
            json={
                "phone": "9876543211",
                "otp": otp_body["demo_otp"],
                "patient_name": "Sita Devi",
                "patient_age": 35,
                "gender": "F",
                "complaint": "headache for 2 days",
                "answers": {},
            },
        )
        assert r_sub.status_code == 200
        body = r_sub.json()
        assert body["result"] == "PRE_BOOKED"
        assert body["whatsapp_sent"] is False
        assert body["whatsapp_status"] == "failed"
