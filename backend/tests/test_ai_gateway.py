"""AIGateway speaks the documented ai-gateway HTTP contract; failures surface as AIUnavailable."""
import asyncio
import json

import httpx
import pytest

from app.services.ai_client import AIGateway, AIUnavailable


def gateway(handler):
    gw = AIGateway("http://ai.internal:9000", whisper_model="base", ollama_model="qwen2.5:3b")
    gw._client = httpx.AsyncClient(base_url=gw.base_url, transport=httpx.MockTransport(handler))
    return gw


def test_contract_roundtrip():
    seen = {}

    def handler(req: httpx.Request):
        seen[req.url.path] = req
        if req.url.path == "/health":
            return httpx.Response(200, json={"status": "ok", "stt": True, "tts": True, "llm": True})
        if req.url.path == "/stt":
            assert b'name="language"' in req.content and b"hi" in req.content and b'name="file"' in req.content
            return httpx.Response(200, json={"text": "ghutne mein dard", "confidence": 0.81})
        if req.url.path == "/tts":
            assert json.loads(req.content)["lang"] == "hi"
            return httpx.Response(200, content=b"RIFFwav", headers={"content-type": "audio/wav"})
        if req.url.path == "/llm/generate":
            body = json.loads(req.content)
            assert body["format"] == "json" and body["stream"] is False and body["model"] == "qwen2.5:3b"
            return httpx.Response(200, json={"response": '{"chief_complaint": "Knee pain"}'})
        return httpx.Response(404)

    async def go():
        gw = gateway(handler)
        assert (await gw.health(1))["status"] == "ok"
        assert (await gw.stt(b"RIFF", "a.wav", "audio/wav", 1))["text"] == "ghutne mein dard"
        assert await gw.tts("टोकन", 1) == b"RIFFwav"
        assert json.loads(await gw.generate("p", 1))["chief_complaint"] == "Knee pain"
        await gw.close()
    asyncio.run(go())


def test_errors_become_ai_unavailable():
    def handler(req):
        raise httpx.ConnectError("refused")

    async def go():
        gw = gateway(handler)
        for coro in (gw.health(1), gw.stt(b"x", "a.wav", "audio/wav", 1), gw.tts("x", 1), gw.generate("p", 1)):
            with pytest.raises(AIUnavailable):
                await coro
        await gw.close()
    asyncio.run(go())


def test_disabled_gateway():
    gw = AIGateway("", whisper_model="base", ollama_model="x")
    assert not gw.enabled
    with pytest.raises(AIUnavailable):
        asyncio.run(gw.generate("p", 1))
