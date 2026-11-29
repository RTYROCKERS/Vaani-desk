"""Groq Audio Transcription API (whisper-large-v3) tests with MockTransport (no network needed)."""
import asyncio
import json

import httpx
import pytest

from app.services.ai_client import AIUnavailable
from app.services.groq_stt import GroqSttClient, confidence_from_segments

from .conftest import wav_bytes


def test_confidence_from_segments():
    assert confidence_from_segments([]) == 0.0
    c = confidence_from_segments([
        {"start": 0.0, "end": 1.0, "avg_logprob": -0.2},
        {"start": 1.0, "end": 3.0, "avg_logprob": -0.1},
    ])
    assert 0.85 < c < 0.95


def test_groq_client_roundtrip_and_errors():
    seen = {}

    def handler(req: httpx.Request):
        seen["auth"] = req.headers.get("authorization")
        seen["url"] = str(req.url)
        seen["body"] = req.content
        if b"fail" in req.content:
            return httpx.Response(502, json={"error": {"message": "upstream"}})
        return httpx.Response(200, json={
            "text": "mere ghutne mein dard hai",
            "language": "hi",
            "duration": 2.4,
            "segments": [{"start": 0.0, "end": 2.4, "avg_logprob": -0.15}],
        })

    async def go():
        client = GroqSttClient("gsk_test_secret_123", model="whisper-large-v3", language="hi")
        client._client = httpx.AsyncClient(base_url=client.base_url, transport=httpx.MockTransport(handler))
        res = await client.transcribe(b"RIFFwave", "audio.wav", "audio/wav", 5.0)
        assert seen["auth"] == "Bearer gsk_test_secret_123"
        assert seen["url"] == "https://api.groq.com/openai/v1/audio/transcriptions"
        assert b'name="model"' in seen["body"] and b"whisper-large-v3" in seen["body"]
        assert b'name="response_format"' in seen["body"] and b"verbose_json" in seen["body"]
        assert b'name="language"' in seen["body"] and b"hi" in seen["body"]
        assert res["text"] == "mere ghutne mein dard hai"
        assert res["language"] == "hi"
        assert res["duration_s"] == 2.4
        assert 0.8 < res["confidence"] < 0.9

        with pytest.raises(AIUnavailable):
            await client.transcribe(b"fail", "audio.wav", "audio/wav", 5.0)
        await client.close()

    asyncio.run(go())


def test_kiosk_transcribe_uses_groq_and_config_reports_live(make_client):
    def handler(req: httpx.Request):
        return httpx.Response(200, json={
            "text": "teen din se bukhar hai",
            "language": "hi",
            "duration": 1.5,
            "segments": [{"start": 0.0, "end": 1.5, "avg_logprob": -0.1}],
        })

    c = make_client(demo_mode=False, ai_base_url="", groq_api_key="gsk_live_secret_999")
    hub = c.app.state.hub
    hub.groq_stt._client = httpx.AsyncClient(base_url=hub.groq_stt.base_url, transport=httpx.MockTransport(handler))

    cfg_text = c.get("/api/config").text
    assert "gsk_live_secret_999" not in cfg_text
    cfg = json.loads(cfg_text)
    assert cfg["features"]["stt"] == "live"
    assert cfg["features"]["tts"] == "not_configured"
    assert cfg["features"]["llm"] == "not_configured"

    r = c.post("/api/kiosk/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "true"})
    assert r.status_code == 200
    body = r.json()
    assert body["stt_ok"] is True
    assert body["engine"] == "groq:whisper-large-v3"
    assert body["transcript"] == "teen din se bukhar hai"


def _post_audio(c):
    return c.post("/api/kiosk/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "true"})


def test_groq_preferred_over_ai_box_when_both_configured(make_client):
    from .conftest import FakeAI

    def handler(req: httpx.Request):
        return httpx.Response(200, json={"text": "pet mein dard", "segments": []})

    ai = FakeAI()
    c = make_client(ai=ai, demo_mode=False, ai_base_url="http://ai:9000", groq_api_key="gsk_x")
    hub = c.app.state.hub
    hub.groq_stt._client = httpx.AsyncClient(base_url=hub.groq_stt.base_url, transport=httpx.MockTransport(handler))
    body = _post_audio(c).json()
    assert body["engine"] == "groq:whisper-large-v3" and body["transcript"] == "pet mein dard"


@pytest.mark.parametrize("failure", ["429", "500", "timeout", "bad_json"])
def test_groq_failure_falls_back_to_local_whisper(make_client, failure):
    from .conftest import FakeAI

    seen = {}

    def handler(req: httpx.Request):
        seen["timeout"] = req.extensions.get("timeout", {}).get("read")
        if failure == "timeout":
            raise httpx.ReadTimeout("slow", request=req)
        if failure == "bad_json":
            return httpx.Response(200, content=b"not json")
        return httpx.Response(int(failure), json={"error": {"message": "nope"}})

    c = make_client(ai=FakeAI(), demo_mode=False, ai_base_url="http://ai:9000", groq_api_key="gsk_x")
    hub = c.app.state.hub
    hub.groq_stt._client = httpx.AsyncClient(base_url=hub.groq_stt.base_url, transport=httpx.MockTransport(handler))
    body = _post_audio(c).json()
    assert body["stt_ok"] is True
    assert body["engine"] == "faster-whisper:base"
    assert body["transcript"] == "ghutne mein dard"
    # Groq gets the short cloud timeout so the local fallback still has time to answer
    assert seen["timeout"] == hub.settings.groq_stt_timeout_s


def test_groq_and_ai_box_both_down_never_invents_words(make_client):
    from .conftest import FakeAI

    def handler(req: httpx.Request):
        return httpx.Response(503)

    c = make_client(ai=FakeAI(mode="down"), demo_mode=False, ai_base_url="http://ai:9000", groq_api_key="gsk_x")
    hub = c.app.state.hub
    hub.groq_stt._client = httpx.AsyncClient(base_url=hub.groq_stt.base_url, transport=httpx.MockTransport(handler))
    body = _post_audio(c).json()
    assert body["stt_ok"] is False and body["transcript"] == "" and body["engine"] == "unavailable"


def test_no_groq_key_keeps_ai_box_behaviour(make_client):
    from .conftest import FakeAI

    c = make_client(ai=FakeAI(), demo_mode=False, ai_base_url="http://ai:9000")
    assert c.app.state.hub.groq_stt.enabled is False
    assert _post_audio(c).json()["engine"] == "faster-whisper:base"
