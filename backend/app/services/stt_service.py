"""Speech-to-text: Groq Whisper API (if GROQ_API_KEY is set) with fallback to faster-whisper on the AI box,
and a deterministic DEMO_MODE mock.

If live STT fails we never invent words: the transcript comes back empty with confidence 0,
the audio is kept and the counter highlights it for the clerk."""
from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

from .ai_client import AIUnavailable

DEMO_DEFAULT_TRANSCRIPT = "Mere ghutne mein teen din se dard hai, seedhi chadhne mein dikkat hoti hai"
DEMO_CONFIDENCE = 0.93

_MAGIC = (
    (b"RIFF", "audio/wav", "wav"),
    (b"\x1aE\xdf\xa3", "audio/webm", "webm"),
    (b"OggS", "audio/ogg", "ogg"),
    (b"ID3", "audio/mpeg", "mp3"),
    (b"\xff\xfb", "audio/mpeg", "mp3"),
)


@dataclass
class SttResult:
    text: str
    confidence: float
    latency_ms: int
    engine: str
    ok: bool


def sniff_audio(data: bytes) -> tuple[str, str] | None:
    """Return (content_type, extension) for supported audio containers, else None."""
    for magic, ctype, ext in _MAGIC:
        if data.startswith(magic):
            return ctype, ext
    if len(data) > 12 and data[4:8] == b"ftyp":
        return "audio/mp4", "m4a"
    return None


async def transcribe(hub, audio: bytes, content_type: str, ext: str, hint: str | None = None,
                     force_hint: bool = False) -> SttResult:
    """force_hint is used only by demo scenario injection (scripted transcript, real pipeline after STT)."""
    t0 = time.perf_counter()
    if force_hint and hint:
        return SttResult(hint.strip(), DEMO_CONFIDENCE, 0, "scenario-injected", True)
    if hub.runtime.demo_mode or (not hub.groq_stt.enabled and not hub.ai.enabled):
        text = (hint or DEMO_DEFAULT_TRANSCRIPT).strip()
        return SttResult(text, DEMO_CONFIDENCE, int((time.perf_counter() - t0) * 1000), "demo-mock", True)
    # Cloud first (Groq, short timeout), then the local faster-whisper on the AI box.
    providers: list[tuple[str, Any, float]] = []
    if hub.groq_stt.enabled:
        providers.append((f"groq:{hub.settings.groq_stt_model}", hub.groq_stt.transcribe,
                          min(hub.settings.groq_stt_timeout_s, hub.settings.stt_timeout_s)))
    if hub.ai.enabled:
        providers.append((f"faster-whisper:{hub.settings.whisper_model}", hub.ai.stt, hub.settings.stt_timeout_s))
    for engine, fn, timeout in providers:
        try:
            res = await fn(audio, f"audio.{ext}", content_type, timeout)
            text = str(res.get("text", "")).strip()[:2000]
            conf = float(res.get("confidence", 0.0))
            conf = min(max(conf, 0.0), 1.0)
            return SttResult(text, conf, int((time.perf_counter() - t0) * 1000), engine, True)
        except (AIUnavailable, TypeError, ValueError):
            continue
    return SttResult("", 0.0, int((time.perf_counter() - t0) * 1000), "unavailable", False)
