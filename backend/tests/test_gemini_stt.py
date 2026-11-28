"""Google Gemini Speech-to-Text (Indian languages + English) tests with MockTransport."""
import asyncio
import json

import httpx
import pytest

from app.services.ai_client import AIUnavailable
from app.services.gemini_stt import GeminiSttClient

from .conftest import wav_bytes


def test_gemini_client_roundtrip_and_errors():
    seen = {}

    def handler(req: httpx.Request):
        seen["key"] = req.headers.get("x-goog-api-key")
        seen["url"] = str(req.url)
        body = json.loads(req.content)
        seen["payload"] = body
        b64 = body["contents"][0]["parts"][1]["inline_data"]["data"]
        if b64 == "ZmFpbA==":  # base64("fail")
            return httpx.Response(502, json={"error": {"message": "upstream"}})
        return httpx.Response(200, json={
            "candidates": [{
                "content": {
                    "parts": [{
                        "text": json.dumps({
                            "transcript": "ମୋ ଆଣ୍ଠୁରେ ତିନି ଦିନ ହେଲା ଯନ୍ତ୍ରଣା ହେଉଛି",
                            "language": "or",
                            "confidence": 0.95,
                        })
                    }]
                }
            }]
        })

    async def go():
        client = GeminiSttClient("AIza_test_secret_123")
        client._client = httpx.AsyncClient(base_url=client.base_url, transport=httpx.MockTransport(handler))
        res = await client.transcribe(b"RIFFwave", "audio.wav", "audio/wav", 5.0)
        assert seen["key"] == "AIza_test_secret_123"
        assert seen["url"] == "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent"
        assert seen["payload"]["contents"][0]["parts"][1]["inline_data"]["mime_type"] == "audio/wav"
        assert seen["payload"]["generationConfig"]["responseMimeType"] == "application/json"
        assert res["text"] == "ମୋ ଆଣ୍ଠୁରେ ତିନି ଦିନ ହେଲା ଯନ୍ତ୍ରଣା ହେଉଛି"
        assert res["language"] == "or"
        assert res["confidence"] == 0.95

        with pytest.raises(AIUnavailable):
            await client.transcribe(b"fail", "audio.wav", "audio/wav", 5.0)
        await client.close()

    asyncio.run(go())


def test_kiosk_transcribe_prefers_gemini_and_never_leaks_key(make_client):
    def handler(req: httpx.Request):
        return httpx.Response(200, json={
            "candidates": [{
                "content": {
                    "parts": [{
                        "text": json.dumps({
                            "transcript": "mere ghutne mein dard hai",
                            "language": "hi",
                            "confidence": 0.92,
                        })
                    }]
                }
            }]
        })

    c = make_client(
        demo_mode=False,
        ai_base_url="",
        gemini_api_key="AIza_live_secret_999",
    )
    hub = c.app.state.hub
    hub.gemini_stt._client = httpx.AsyncClient(
        base_url=hub.gemini_stt.base_url,
        transport=httpx.MockTransport(handler),
    )

    cfg_text = c.get("/api/config").text
    assert "AIza_live_secret_999" not in cfg_text
    cfg = json.loads(cfg_text)
    assert cfg["features"]["stt"] == "live"

    r = c.post("/api/kiosk/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "true"})
    assert r.status_code == 200
    body = r.json()
    assert body["stt_ok"] is True
    assert body["engine"] == "gemini:gemini-3.8-flash"
    assert body["transcript"] == "mere ghutne mein dard hai"
