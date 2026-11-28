"""ai-gateway: the only network-facing service on the private AI box (port 9000, backend SG only).

Contract (docs/DEPLOYMENT_PLAN.md §6a, backend/app/services/ai_client.py):
    GET  /health         -> {"status": "ok"|"degraded", "stt": bool, "tts": bool, "llm": bool, "models": {...}}
    POST /stt            multipart file, language=hi, model -> {"text", "confidence", "language", "duration_s"}
    POST /tts            json {"text", "lang": "hi"} -> audio/wav
    POST /llm/generate   Ollama /api/generate body (stream forced false) -> Ollama response JSON
Errors: {"error": {"code", "message"}}. Request bodies (patient words / audio) are never logged.
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from .engines import EngineError, GroqWhisperStt, LlmEngine, OllamaLlm, PiperTts, SttEngine, TtsEngine, WhisperStt

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("ai.gateway")

STT_LANGUAGES = {"hi", "en"}
TTS_LANGUAGES = {"hi"}


@dataclass
class Settings:
    models_dir: Path = Path(os.environ.get("MODELS_DIR", "/models"))
    whisper_model: str = os.environ.get("WHISPER_MODEL", "base")
    whisper_compute_type: str = os.environ.get("WHISPER_COMPUTE_TYPE", "int8")
    cpu_threads: int = int(os.environ.get("CPU_THREADS", "2"))
    groq_api_key: str = os.environ.get("GROQ_API_KEY", "")
    groq_stt_model: str = os.environ.get("GROQ_STT_MODEL", "whisper-large-v3")
    groq_base_url: str = os.environ.get("GROQ_BASE_URL", "https://api.groq.com/openai/v1")
    groq_stt_timeout_s: float = float(os.environ.get("GROQ_STT_TIMEOUT_S", "20"))
    piper_voice: str = os.environ.get("PIPER_VOICE", "hi_IN-pratham-medium")
    ollama_url: str = os.environ.get("OLLAMA_URL", "http://ollama:11434")
    ollama_model: str = os.environ.get("OLLAMA_MODEL", "qwen2.5:3b")
    llm_timeout_s: float = float(os.environ.get("LLM_TIMEOUT_S", "120"))
    # CPU box: cap Ollama's threads so Whisper/Piper keep a core (0 = leave the caller's options alone)
    llm_num_thread: int = int(os.environ.get("LLM_NUM_THREAD", "0"))
    llm_max_predict: int = int(os.environ.get("LLM_MAX_PREDICT", "0"))
    max_audio_bytes: int = int(os.environ.get("MAX_AUDIO_BYTES", str(5 * 1024 * 1024)))
    max_tts_chars: int = int(os.environ.get("MAX_TTS_CHARS", "500"))
    llm_health_ttl_s: float = 10.0


@dataclass
class Engines:
    stt: SttEngine
    tts: TtsEngine
    llm: LlmEngine


def default_engines(s: Settings) -> Engines:
    stt: SttEngine = (
        GroqWhisperStt(s.groq_api_key, s.groq_stt_model, s.groq_base_url, s.groq_stt_timeout_s)
        if s.groq_api_key.strip()
        else WhisperStt(s.models_dir / "whisper" / s.whisper_model, s.whisper_model, s.whisper_compute_type, s.cpu_threads)
    )
    return Engines(
        stt=stt,
        tts=PiperTts(s.models_dir / "piper", s.piper_voice),
        llm=OllamaLlm(s.ollama_url, s.ollama_model, s.llm_timeout_s))


class TtsBody(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    lang: str = "hi"


class AccessLog:
    """ASGI middleware: one JSON log line per request (method, path, status, ms); /health is not logged."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("path") == "/health":
            return await self.app(scope, receive, send)
        t0, status = time.perf_counter(), {"code": 0}

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                status["code"] = message["status"]
            await send(message)
        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            log.info("request", extra={"method": scope.get("method"), "path": scope.get("path"),
                                       "status": status["code"], "ms": round((time.perf_counter() - t0) * 1000)})


def _err(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


def create_app(settings: Settings | None = None, engines: Engines | None = None, load_in_background: bool = True) -> FastAPI:
    s = settings or Settings()
    eng = engines or default_engines(s)
    stt_lock, tts_lock = asyncio.Semaphore(1), asyncio.Semaphore(1)  # 2 vCPU box: one job per engine at a time
    llm_cache: dict[str, Any] = {"t": 0.0, "ok": False}

    async def _load(name: str, fn) -> None:
        t0 = time.perf_counter()
        try:
            await asyncio.to_thread(fn)
            log.info("engine loaded", extra={"engine": name, "s": round(time.perf_counter() - t0, 1)})
        except Exception:  # noqa: BLE001 — keep serving; /health reports the engine as down
            log.exception("engine failed to load: %s", name)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        async def load_all() -> None:
            await _load("stt", eng.stt.load)   # sequential: the 2 vCPU box is busy enough
            await _load("tts", eng.tts.load)

        task = asyncio.create_task(load_all()) if load_in_background else None
        if not load_in_background:
            await load_all()
        try:
            yield
        finally:
            if task:
                task.cancel()
            await eng.llm.close()

    app = FastAPI(title="Vaani ai-gateway", version="1.0.0", lifespan=lifespan, docs_url=None, redoc_url=None,
                  openapi_url=None)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "error")
        return _err(exc.status_code, code, str(exc.detail))

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        return _err(422, "validation_error", "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors()))

    @app.exception_handler(EngineError)
    async def engine_error(request: Request, exc: EngineError):
        return _err(exc.status, exc.code, exc.message)

    # Pure ASGI access log (not @app.middleware("http"): BaseHTTPMiddleware wraps `receive`, which breaks
    # request.is_disconnected() — needed to cancel abandoned LLM generations). Path only, never bodies.
    app.add_middleware(AccessLog)

    async def llm_ready() -> bool:
        now = time.monotonic()
        if now - llm_cache["t"] > s.llm_health_ttl_s:
            llm_cache["ok"], llm_cache["t"] = await eng.llm.ready(), now
        return bool(llm_cache["ok"])

    @app.get("/health")
    async def health():
        st = {"stt": bool(eng.stt.ready), "tts": bool(eng.tts.ready), "llm": await llm_ready()}
        return {"status": "ok" if all(st.values()) else "degraded", **st,
                "models": {"stt": getattr(eng.stt, "health_label", f"faster-whisper/{eng.stt.name}/{s.whisper_compute_type}"),
                           "tts": f"piper/{eng.tts.name}", "llm": f"ollama/{eng.llm.name}"}}

    @app.post("/stt")
    async def stt(file: UploadFile = File(...), language: str = Form("hi"), model: str = Form("")):
        if language not in STT_LANGUAGES:
            return _err(422, "unsupported_language", f"language must be one of {sorted(STT_LANGUAGES)}")
        if model and model != eng.stt.name:
            log.info("stt model %r requested, serving %r", model, eng.stt.name)
        audio = await file.read(s.max_audio_bytes + 1)
        if len(audio) > s.max_audio_bytes:
            return _err(413, "audio_too_large", f"audio larger than {s.max_audio_bytes} bytes")
        if not audio:
            return _err(422, "empty_audio", "no audio received")
        if not eng.stt.ready:
            return _err(503, "stt_not_ready", "speech model not loaded yet (see /health)")
        async with stt_lock:
            return await asyncio.to_thread(eng.stt.transcribe, audio, language)

    @app.post("/tts")
    async def tts(body: TtsBody):
        if body.lang not in TTS_LANGUAGES:
            return _err(422, "unsupported_language", f"lang must be one of {sorted(TTS_LANGUAGES)}")
        text = body.text.strip()
        if not text:
            return _err(422, "empty_text", "text is empty")
        if len(text) > s.max_tts_chars:
            return _err(413, "text_too_long", f"text longer than {s.max_tts_chars} characters")
        if not eng.tts.ready:
            return _err(503, "tts_not_ready", "voice not loaded yet (see /health)")
        async with tts_lock:
            wav = await asyncio.to_thread(eng.tts.synthesize, text)
        return Response(wav, media_type="audio/wav")

    @app.post("/llm/generate")
    async def llm_generate(request: Request):
        try:
            body = await request.json()
        except ValueError:
            return _err(422, "bad_json", "body must be JSON")
        if not isinstance(body, dict) or not isinstance(body.get("prompt"), str) or not body["prompt"]:
            return _err(422, "validation_error", "prompt (string) is required")
        model = body.get("model") or eng.llm.name
        if model != eng.llm.name:
            return _err(422, "model_not_allowed", f"only {eng.llm.name} is served")
        allowed = {"prompt", "system", "format", "options", "keep_alive", "template", "raw"}
        out = {k: v for k, v in body.items() if k in allowed}
        out.update(model=model, stream=False)
        opts = dict(out["options"]) if isinstance(out.get("options"), dict) else {}
        if s.llm_num_thread > 0:
            opts["num_thread"] = s.llm_num_thread
        if s.llm_max_predict > 0:
            try:
                req = int(opts.get("num_predict", s.llm_max_predict))
            except (TypeError, ValueError):
                req = s.llm_max_predict
            opts["num_predict"] = s.llm_max_predict if req <= 0 else min(req, s.llm_max_predict)
        if opts or "options" in out:
            out["options"] = opts
        # The backend gives up after LLM_TIMEOUT_S (8 s) and closes the connection. Without this, Ollama kept
        # generating for up to the gateway timeout on both vCPUs, starving Whisper and Piper (slow STT, silent TTS).
        task = asyncio.create_task(eng.llm.generate(out))
        while True:
            done, _ = await asyncio.wait({task}, timeout=0.5)
            if done:
                return task.result()
            if await request.is_disconnected():
                task.cancel()
                log.info("llm request abandoned by the client: generation cancelled")
                return _err(499, "client_closed", "client closed the request")

    return app
