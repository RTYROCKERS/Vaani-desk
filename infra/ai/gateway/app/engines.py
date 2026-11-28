"""Engine adapters behind the ai-gateway. Heavy libraries (faster-whisper, piper) are imported lazily inside
load() so the API and its tests run without them (tests inject fakes)."""
from __future__ import annotations

import io
import logging
import math
import wave
from pathlib import Path
from typing import Any, Protocol

import httpx

log = logging.getLogger("ai.engines")


class EngineError(Exception):
    def __init__(self, code: str, message: str, status: int = 502):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


class SttEngine(Protocol):
    ready: bool
    name: str

    def load(self) -> None: ...
    def transcribe(self, audio: bytes, language: str) -> dict[str, Any]: ...


class TtsEngine(Protocol):
    ready: bool
    name: str

    def load(self) -> None: ...
    def synthesize(self, text: str) -> bytes: ...


class LlmEngine(Protocol):
    name: str

    async def ready(self) -> bool: ...
    async def generate(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def close(self) -> None: ...


def confidence_from_segments(segments: list[Any]) -> float:
    """Duration-weighted exp(avg_logprob), clipped to 0..1 (0.0 when nothing was recognised)."""
    total, acc = 0.0, 0.0
    for s in segments:
        dur = max(float(s.end) - float(s.start), 0.01)
        acc += math.exp(min(float(s.avg_logprob), 0.0)) * dur
        total += dur
    return round(acc / total, 3) if total else 0.0


class WhisperStt:
    """faster-whisper on CPU (int8). Model files come from the image (/models/whisper/<name>)."""

    def __init__(self, model_dir: Path, name: str, compute_type: str = "int8", cpu_threads: int = 2):
        self.model_dir, self.name, self.compute_type, self.cpu_threads = model_dir, name, compute_type, cpu_threads
        self.ready = False
        self._model = None

    def load(self) -> None:
        from faster_whisper import WhisperModel  # lazy: heavy import

        self._model = WhisperModel(str(self.model_dir), device="cpu", compute_type=self.compute_type,
                                   cpu_threads=self.cpu_threads, local_files_only=True)
        self.ready = True

    def transcribe(self, audio: bytes, language: str) -> dict[str, Any]:
        if self._model is None:
            raise EngineError("stt_not_ready", "speech model not loaded yet (see /health)", 503)
        try:
            segments, info = self._model.transcribe(io.BytesIO(audio), language=language, beam_size=1,
                                                    vad_filter=True, condition_on_previous_text=False)
            segs = list(segments)
        except Exception as e:  # noqa: BLE001 — undecodable audio etc. (message never contains audio/text)
            log.warning("stt failed: %s: %s", type(e).__name__, str(e)[:200])
            raise EngineError("bad_audio", f"could not decode/transcribe audio ({type(e).__name__})", 422) from e
        return {"text": " ".join(s.text.strip() for s in segs).strip(),
                "confidence": confidence_from_segments(segs),
                "language": info.language or language, "duration_s": round(float(info.duration or 0.0), 2)}


def _sniff_audio(data: bytes) -> tuple[str, str]:
    if data.startswith(b"RIFF"):
        return "audio/wav", "audio.wav"
    if data.startswith(b"\x1aE\xdf\xa3"):
        return "audio/webm", "audio.webm"
    if data.startswith(b"OggS"):
        return "audio/ogg", "audio.ogg"
    if data.startswith((b"ID3", b"\xff\xfb")):
        return "audio/mpeg", "audio.mp3"
    if len(data) > 12 and data[4:8] == b"ftyp":
        return "audio/mp4", "audio.m4a"
    return "application/octet-stream", "audio.wav"


class GroqWhisperStt:
    """Groq Audio Transcription API (whisper-large-v3) over OpenAI-compatible HTTP."""

    def __init__(
        self,
        api_key: str,
        name: str = "whisper-large-v3",
        base_url: str = "https://api.groq.com/openai/v1",
        timeout_s: float = 20.0,
    ):
        self.api_key = api_key.strip()
        self.name = name.strip() or "whisper-large-v3"
        self.base_url = base_url.rstrip("/")
        self.timeout_s = timeout_s
        self.health_label = f"groq/{self.name}"
        self.ready = False

    def load(self) -> None:
        if not self.api_key:
            raise EngineError("stt_not_configured", "GROQ_API_KEY is not set", 503)
        self.ready = True

    def transcribe(self, audio: bytes, language: str) -> dict[str, Any]:
        if not self.ready:
            raise EngineError("stt_not_ready", "speech model not loaded yet (see /health)", 503)
        ctype, filename = _sniff_audio(audio)
        data: dict[str, str] = {"model": self.name, "response_format": "verbose_json"}
        if language:
            data["language"] = language
        try:
            with httpx.Client(base_url=self.base_url, timeout=httpx.Timeout(self.timeout_s, connect=5.0)) as client:
                r = client.post(
                    "/audio/transcriptions",
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    files={"file": (filename, audio, ctype)},
                    data=data,
                )
        except httpx.TimeoutException as e:
            raise EngineError("stt_timeout", "Groq STT did not answer in time", 504) from e
        except httpx.HTTPError as e:
            raise EngineError("stt_unreachable", f"Groq STT unreachable ({type(e).__name__})", 502) from e
        if r.status_code == 422 or r.status_code == 400:
            raise EngineError("bad_audio", f"Groq STT rejected audio (HTTP {r.status_code})", 422)
        if r.status_code >= 400:
            raise EngineError("stt_error", f"Groq STT returned HTTP {r.status_code}", 502)
        try:
            body = r.json()
        except ValueError as e:
            raise EngineError("stt_bad_response", "Groq STT returned non-JSON", 502) from e

        text = str(body.get("text", "")).strip()
        segs = body.get("segments") or []
        total, acc = 0.0, 0.0
        for s in segs:
            if isinstance(s, dict) and "avg_logprob" in s:
                try:
                    dur = max(float(s.get("end", 0.0)) - float(s.get("start", 0.0)), 0.01)
                    acc += math.exp(min(float(s["avg_logprob"]), 0.0)) * dur
                    total += dur
                except (TypeError, ValueError):
                    continue
        conf = round(acc / total, 3) if total else (0.9 if text else 0.0)
        return {
            "text": text,
            "confidence": conf,
            "language": str(body.get("language") or language),
            "duration_s": round(float(body.get("duration") or 0.0), 2),
        }


class PiperTts:
    """Piper (ONNX, CPU). Voice files come from the image (/models/piper/<voice>.onnx[.json])."""

    def __init__(self, voice_dir: Path, voice: str):
        self.voice_dir, self.name = voice_dir, voice
        self.ready = False
        self._voice = None

    def load(self) -> None:
        from piper import PiperVoice  # lazy: heavy import

        onnx = self.voice_dir / f"{self.name}.onnx"
        self._voice = PiperVoice.load(onnx, config_path=onnx.with_suffix(".onnx.json"))
        self.ready = True

    def synthesize(self, text: str) -> bytes:
        if self._voice is None:
            raise EngineError("tts_not_ready", "voice not loaded yet (see /health)", 503)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            self._voice.synthesize_wav(text, wf)
        return buf.getvalue()


class OllamaLlm:
    """Pass-through to Ollama /api/generate (stream forced off). Only the configured model is allowed."""

    def __init__(self, base_url: str, model: str, timeout_s: float):
        self.name = model
        self._client = httpx.AsyncClient(base_url=base_url.rstrip("/"), timeout=httpx.Timeout(timeout_s, connect=3.0))

    async def ready(self) -> bool:
        try:
            r = await self._client.get("/api/tags", timeout=3.0)
            r.raise_for_status()
            names = {m.get("name") for m in r.json().get("models", [])} | {m.get("model") for m in r.json().get("models", [])}
            return self.name in names or f"{self.name}:latest" in names
        except (httpx.HTTPError, ValueError):
            return False

    async def generate(self, body: dict[str, Any]) -> dict[str, Any]:
        try:
            r = await self._client.post("/api/generate", json=body)
        except httpx.TimeoutException as e:
            raise EngineError("llm_timeout", "Ollama did not answer in time", 504) from e
        except httpx.HTTPError as e:
            raise EngineError("llm_unreachable", f"Ollama unreachable ({type(e).__name__})", 502) from e
        if r.status_code == 404:
            raise EngineError("model_unavailable", f"model {self.name} is not pulled", 502)
        if r.status_code >= 400:
            raise EngineError("llm_error", f"Ollama returned HTTP {r.status_code}", 502)
        try:
            return r.json()
        except ValueError as e:
            raise EngineError("llm_bad_response", "Ollama returned non-JSON", 502) from e

    async def close(self) -> None:
        await self._client.aclose()
