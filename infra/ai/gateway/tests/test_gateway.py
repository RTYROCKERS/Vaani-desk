"""ai-gateway contract tests with mocked engines (no faster-whisper / piper / Ollama needed)."""
import io
import math
import wave
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.engines import EngineError, confidence_from_segments
from app.main import Engines, Settings, create_app


def tiny_wav() -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(b"\x00\x00" * 1600)
    return buf.getvalue()


class FakeStt:
    name = "base"

    def __init__(self, ready=True):
        self.ready, self.calls = ready, []

    def load(self):
        self.ready = True

    def transcribe(self, audio, language):
        self.calls.append((len(audio), language))
        if audio == b"garbage":
            raise EngineError("bad_audio", "could not decode", 422)
        return {"text": "ghutne mein dard", "confidence": 0.81, "language": language, "duration_s": 0.1}


class FakeTts:
    name = "hi_IN-pratham-medium"

    def __init__(self, ready=True):
        self.ready = ready

    def load(self):
        self.ready = True

    def synthesize(self, text):
        return tiny_wav()


class FakeLlm:
    name = "qwen2.5:3b"

    def __init__(self, up=True, fail=None):
        self.up, self.fail, self.bodies = up, fail, []

    async def ready(self):
        return self.up

    async def generate(self, body):
        self.bodies.append(body)
        if self.fail:
            raise self.fail
        return {"model": body["model"], "response": '{"chief_complaint": "Knee pain"}', "done": True}

    async def close(self):
        pass


@pytest.fixture
def make():
    clients = []

    def _make(stt=None, tts=None, llm=None, **kw):
        eng = Engines(stt=stt or FakeStt(), tts=tts or FakeTts(), llm=llm or FakeLlm())
        c = TestClient(create_app(Settings(**kw), eng, load_in_background=False))
        c.__enter__()
        clients.append((c, eng))
        return c, eng

    yield _make
    for c, _ in clients:
        c.__exit__(None, None, None)


def test_health_all_up(make):
    c, _ = make()
    body = c.get("/health").json()
    assert body["status"] == "ok" and body["stt"] is body["tts"] is body["llm"] is True
    assert body["models"] == {"stt": "faster-whisper/base/int8", "tts": "piper/hi_IN-pratham-medium",
                              "llm": "ollama/qwen2.5:3b"}


def test_health_degraded_when_model_not_pulled(make):
    c, _ = make(llm=FakeLlm(up=False))
    r = c.get("/health")
    assert r.status_code == 200 and r.json()["status"] == "degraded" and r.json()["llm"] is False


def test_health_is_what_backend_client_expects(make):
    """backend/app/hub.py reads bool(body[k]) for stt/tts/llm."""
    body = make()[0].get("/health").json()
    assert {k: body[k] for k in ("stt", "tts", "llm")} == {"stt": True, "tts": True, "llm": True}


def test_stt_contract(make):
    c, eng = make()
    r = c.post("/stt", files={"file": ("a.wav", tiny_wav(), "audio/wav")}, data={"language": "hi", "model": "base"})
    assert r.status_code == 200
    assert set(r.json()) == {"text", "confidence", "language", "duration_s"}
    assert eng.stt.calls == [(len(tiny_wav()), "hi")]


def test_stt_rejects_bad_input(make):
    c, _ = make(max_audio_bytes=100)
    assert c.post("/stt", files={"file": ("a.wav", b"x" * 101, "audio/wav")}).status_code == 413
    assert c.post("/stt", files={"file": ("a.wav", b"", "audio/wav")}).json()["error"]["code"] == "empty_audio"
    assert c.post("/stt", files={"file": ("a.wav", b"x", "audio/wav")}, data={"language": "fr"}).status_code == 422
    assert c.post("/stt", data={"language": "hi"}).json()["error"]["code"] == "validation_error"
    assert c.post("/stt", files={"file": ("a.wav", b"garbage", "audio/wav")}).json()["error"]["code"] == "bad_audio"


def test_stt_not_ready_is_503(make):
    stt = FakeStt(ready=False)
    stt.load = lambda: None   # stays loading
    c, _ = make(stt=stt)
    r = c.post("/stt", files={"file": ("a.wav", tiny_wav(), "audio/wav")})
    assert r.status_code == 503 and r.json()["error"]["code"] == "stt_not_ready"


def test_tts_returns_wav(make):
    c, _ = make()
    r = c.post("/tts", json={"text": "टोकन नंबर 107, कमरा नंबर 11।", "lang": "hi"})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/wav" and r.content[:4] == b"RIFF"


def test_tts_validation(make):
    c, _ = make(max_tts_chars=10)
    assert c.post("/tts", json={"text": "x" * 11}).status_code == 413
    assert c.post("/tts", json={"text": "   "}).json()["error"]["code"] == "empty_text"
    assert c.post("/tts", json={"text": "hello", "lang": "en"}).status_code == 422


def test_llm_passthrough_forces_stream_false_and_filters_keys(make):
    c, eng = make()
    r = c.post("/llm/generate", json={"model": "qwen2.5:3b", "prompt": "p", "format": "json", "stream": True,
                                      "options": {"temperature": 0}, "evil": 1})
    assert r.status_code == 200 and r.json()["response"].startswith("{")
    assert eng.llm.bodies == [{"model": "qwen2.5:3b", "prompt": "p", "format": "json", "options": {"temperature": 0},
                               "stream": False}]


def test_llm_default_model_and_rejects_others(make):
    c, eng = make()
    assert c.post("/llm/generate", json={"prompt": "p"}).status_code == 200
    assert eng.llm.bodies[-1]["model"] == "qwen2.5:3b"
    assert c.post("/llm/generate", json={"model": "llama3:70b", "prompt": "p"}).json()["error"]["code"] == "model_not_allowed"
    assert c.post("/llm/generate", json={"model": "qwen2.5:3b"}).status_code == 422
    assert c.post("/llm/generate", content=b"nope", headers={"content-type": "application/json"}).status_code == 422


@pytest.mark.parametrize("err,status", [(EngineError("llm_timeout", "t", 504), 504),
                                        (EngineError("model_unavailable", "m", 502), 502)])
def test_llm_errors_are_enveloped(make, err, status):
    c, _ = make(llm=FakeLlm(fail=err))
    r = c.post("/llm/generate", json={"prompt": "p"})
    assert r.status_code == status and r.json()["error"]["code"] == err.code


def test_unknown_route_enveloped(make):
    r = make()[0].get("/nope")
    assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"


def test_engine_load_failure_keeps_serving(make):
    stt = FakeStt(ready=False)

    def boom():
        raise RuntimeError("missing model")
    stt.load = boom
    c, _ = make(stt=stt)
    body = c.get("/health").json()
    assert body["stt"] is False and body["tts"] is True and body["status"] == "degraded"


def test_confidence_from_segments():
    seg = lambda s, e, lp: SimpleNamespace(start=s, end=e, avg_logprob=lp)  # noqa: E731
    assert confidence_from_segments([]) == 0.0
    assert confidence_from_segments([seg(0, 1, 0.0)]) == 1.0
    c = confidence_from_segments([seg(0, 1, math.log(0.5)), seg(1, 4, math.log(0.9))])
    assert c == round((0.5 * 1 + 0.9 * 3) / 4, 3)


def test_background_loading_serves_health_immediately():
    """Production start-up path: /health answers while models load; engines turn ready afterwards."""
    import threading
    gate = threading.Event()
    stt = FakeStt(ready=False)
    stt.load = lambda: (gate.wait(5), setattr(stt, "ready", True))
    eng = Engines(stt=stt, tts=FakeTts(ready=False), llm=FakeLlm())
    with TestClient(create_app(Settings(), eng, load_in_background=True)) as c:
        assert c.get("/health").json()["stt"] is False
        gate.set()
        import time
        for _ in range(100):
            if c.get("/health").json()["status"] == "ok":
                break
            time.sleep(0.02)
        assert c.get("/health").json() | {"models": None} == {"status": "ok", "stt": True, "tts": True,
                                                                "llm": True, "models": None}


def test_llm_cpu_caps_override_threads_and_tokens(make):
    c, eng = make(llm_num_thread=1, llm_max_predict=256)
    c.post("/llm/generate", json={"prompt": "p", "options": {"temperature": 0, "num_predict": 900, "num_thread": 8}})
    assert eng.llm.bodies[-1]["options"] == {"temperature": 0, "num_predict": 256, "num_thread": 1}
    c.post("/llm/generate", json={"prompt": "p"})
    assert eng.llm.bodies[-1]["options"] == {"num_predict": 256, "num_thread": 1}
    c.post("/llm/generate", json={"prompt": "p", "options": {"num_predict": 50}})
    assert eng.llm.bodies[-1]["options"]["num_predict"] == 50


def test_llm_generation_cancelled_when_client_disconnects():
    """The backend's 8 s timeout closes the connection; the gateway must cancel the Ollama call, not keep the CPU busy."""
    import asyncio

    from app.main import Engines, Settings, create_app

    class SlowLlm(FakeLlm):
        cancelled = False

        async def generate(self, body):
            try:
                await asyncio.sleep(30)
            except asyncio.CancelledError:
                SlowLlm.cancelled = True
                raise
            return {}

    app = create_app(Settings(), Engines(stt=FakeStt(), tts=FakeTts(), llm=SlowLlm()), load_in_background=False)
    body = b'{"prompt": "p"}'

    async def run():
        sent = []
        msgs = [{"type": "http.request", "body": body, "more_body": False}]

        gone_at = asyncio.get_running_loop().time() + 0.6  # client goes away 0.6 s after sending the body

        async def receive():  # like uvicorn: returns at once once disconnected (Starlette polls it pre-cancelled)
            if msgs:
                return msgs.pop(0)
            left = gone_at - asyncio.get_running_loop().time()
            if left > 0:
                await asyncio.sleep(left)
            return {"type": "http.disconnect"}

        async def send(m):
            sent.append(m)
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST",
                 "scheme": "http", "path": "/llm/generate", "raw_path": b"/llm/generate", "query_string": b"",
                 "root_path": "", "headers": [(b"content-type", b"application/json")], "client": ("t", 1),
                 "server": ("s", 80)}
        await asyncio.wait_for(app(scope, receive, send), 5)
        return sent
    sent = asyncio.run(run())
    assert SlowLlm.cancelled is True
    assert any(m.get("status") == 499 for m in sent if m["type"] == "http.response.start")


def test_groq_whisper_stt_engine_and_health(monkeypatch):
    import httpx
    from app.engines import GroqWhisperStt
    from app.main import default_engines

    eng = default_engines(Settings(groq_api_key="gsk_gw_test"))
    assert isinstance(eng.stt, GroqWhisperStt)
    assert eng.stt.name == "whisper-large-v3"

    def handler(req: httpx.Request):
        assert req.headers.get("authorization") == "Bearer gsk_gw_test"
        assert str(req.url) == "https://api.groq.com/openai/v1/audio/transcriptions"
        return httpx.Response(200, json={
            "text": "pet mein dard hai",
            "language": "hi",
            "duration": 1.2,
            "segments": [{"start": 0.0, "end": 1.2, "avg_logprob": -0.12}],
        })

    real_client = httpx.Client

    def fake_client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "Client", fake_client)

    with TestClient(create_app(Settings(groq_api_key="gsk_gw_test"), Engines(stt=eng.stt, tts=FakeTts(), llm=FakeLlm()),
                               load_in_background=False)) as c:
        h = c.get("/health").json()
        assert h["stt"] is True
        assert h["models"]["stt"] == "groq/whisper-large-v3"
        r = c.post("/stt", files={"file": ("a.wav", tiny_wav(), "audio/wav")}, data={"language": "hi"})
        assert r.status_code == 200
        assert r.json()["text"] == "pet mein dard hai"
        assert r.json()["language"] == "hi"
