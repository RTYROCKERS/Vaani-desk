"""Groq Audio Transcription API client (whisper-large-v3) over OpenAI-compatible HTTP."""
from __future__ import annotations

import logging
import math
from typing import Any

import httpx

from .ai_client import AIUnavailable

log = logging.getLogger("opd.groq_stt")


def confidence_from_segments(segments: list[dict[str, Any]]) -> float:
    """Duration-weighted exp(avg_logprob), clipped to 0..1."""
    total, acc = 0.0, 0.0
    for s in segments:
        if not isinstance(s, dict) or "avg_logprob" not in s:
            continue
        try:
            start = float(s.get("start", 0.0))
            end = float(s.get("end", start))
            avg_logprob = float(s["avg_logprob"])
        except (TypeError, ValueError):
            continue
        dur = max(end - start, 0.01)
        acc += math.exp(min(avg_logprob, 0.0)) * dur
        total += dur
    return round(acc / total, 3) if total else 0.0


class GroqSttClient:
    """HTTP adapter for Groq's /audio/transcriptions endpoint."""

    def __init__(
        self,
        api_key: str,
        *,
        model: str = "whisper-large-v3",
        language: str = "",
        prompt: str = "",
        base_url: str = "https://api.groq.com/openai/v1",
    ):
        self.api_key = api_key.strip().strip('"').strip("'")
        self.model = model.strip() or "whisper-large-v3"
        self.language = language.strip()
        self.prompt = prompt.strip()
        self.base_url = base_url.rstrip("/")
        self._client: httpx.AsyncClient | None = None

    @property
    def enabled(self) -> bool:
        return bool(self.api_key)

    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=self.base_url,
                timeout=httpx.Timeout(20.0, connect=5.0),
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def transcribe(self, audio: bytes, filename: str, content_type: str, timeout: float) -> dict[str, Any]:
        """Send audio to Groq /audio/transcriptions and return {text, confidence, language, duration_s}."""
        if not self.enabled:
            raise AIUnavailable("GROQ_API_KEY not configured")
        data: dict[str, str] = {"model": self.model, "response_format": "verbose_json"}
        if self.language:
            data["language"] = self.language
        if self.prompt:
            data["prompt"] = self.prompt
        try:
            r = await self.client().post(
                "/audio/transcriptions",
                headers={"Authorization": f"Bearer {self.api_key}"},
                files={"file": (filename, audio, content_type)},
                data=data,
                timeout=timeout,
            )
            r.raise_for_status()
            body = r.json()
        except httpx.HTTPStatusError as e:
            log.warning("groq stt HTTP %s", e.response.status_code)
            raise AIUnavailable(f"HTTP {e.response.status_code}") from e
        except (httpx.HTTPError, ValueError) as e:
            log.warning("groq stt failed: %s", type(e).__name__)
            raise AIUnavailable(type(e).__name__) from e

        text = str(body.get("text", "")).strip()
        segments = body.get("segments")
        if isinstance(segments, list) and segments:
            conf = confidence_from_segments(segments)
        else:
            conf = 0.9 if text else 0.0
        return {
            "text": text,
            "confidence": conf,
            "language": str(body.get("language") or self.language or "auto"),
            "duration_s": round(float(body.get("duration") or 0.0), 2),
        }
