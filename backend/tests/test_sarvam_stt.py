"""Sarvam AI Speech-to-Text (all Indian languages + English) tests with MockTransport."""
import asyncio
import json

import httpx
import pytest

from app.services.ai_client import AIUnavailable
from app.services.sarvam_stt import SarvamSttClient

from .conftest import wav_bytes


def test_sarvam_client_roundtrip_and_errors():
    seen = {}

    def handler(req: httpx.Request):
        seen["key"] = req.headers.get("api-subscription-key")
        seen["url"] = str(req.url)
        seen["body"] = req.content
        if b"fail" in req.content:
            return httpx.Response(502, json={"error": "upstream"})
        return httpx.Response(200, json={
            "request_id": "req_123",
            "transcript": "ମୋ ଆଣ୍ଠୁରେ ତିନି ଦିନ ହେଲା ଯନ୍ତ୍ରଣା ହେଉଛି",
            "language_code": "od-IN",
            "language_probability": 0.96,
        })

    async def go():
        client = SarvamSttClient("sarvam_test_secret_123")
        client._client = httpx.AsyncClient(base_url=client.base_url, transport=httpx.MockTransport(handler))
        res = await client.transcribe(b"RIFFwave", "audio.wav", "audio/wav", 5.0)
        assert seen["key"] == "sarvam_test_secret_123"
        assert seen["url"] == "https://api.sarvam.ai/speech-to-text"
        assert b'name="model"' in seen["body"] and b"saaras:v4" in seen["body"]
        assert b'name="language_code"' in seen["body"] and b"unknown" in seen["body"]
        assert b'name="mode"' in seen["body"] and b"transcribe" in seen["body"]
        assert res["text"] == "ମୋ ଆଣ୍ଠୁରେ ତିନି ଦିନ ହେଲା ଯନ୍ତ୍ରଣା ହେଉଛି"
        assert res["language"] == "od-IN"
        assert res["confidence"] == 0.96

        with pytest.raises(AIUnavailable):
            await client.transcribe(b"fail", "audio.wav", "audio/wav", 5.0)
        await client.close()

    asyncio.run(go())


def test_kiosk_transcribe_prefers_sarvam_and_never_leaks_key(make_client):
    def handler(req: httpx.Request):
        return httpx.Response(200, json={
            "transcript": "pet mein dard hai",
            "language_code": "hi-IN",
            "language_probability": 0.94,
        })

    c = make_client(
        demo_mode=False,
        ai_base_url="",
        sarvam_api_key="sarvam_live_secret_999",
        groq_api_key="gsk_ignored_when_sarvam_set",
    )
    hub = c.app.state.hub
    hub.sarvam_stt._client = httpx.AsyncClient(
        base_url=hub.sarvam_stt.base_url,
        transport=httpx.MockTransport(handler),
    )

    cfg_text = c.get("/api/config").text
    assert "sarvam_live_secret_999" not in cfg_text
    cfg = json.loads(cfg_text)
    assert cfg["features"]["stt"] == "live"

    r = c.post("/api/kiosk/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "true"})
    assert r.status_code == 200
    body = r.json()
    assert body["stt_ok"] is True
    assert body["engine"] == "sarvam:saaras:v4"
    assert body["transcript"] == "pet mein dard hai"
