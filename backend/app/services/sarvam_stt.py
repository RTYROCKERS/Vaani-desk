"""Sarvam AI Speech-to-Text API client (all 22 Indian languages + English)."""
from __future__ import annotations

from typing import Any

import httpx

from .ai_client import AIUnavailable


class SarvamSttClient:
    """HTTP adapter for Sarvam AI's /speech-to-text endpoint."""

    def __init__(
        self,
        api_key: str,
        *,
        model: str = "saaras:v4",
        language_code: str = "unknown",
        mode: str = "transcribe",
        base_url: str = "https://api.sarvam.ai",
    ):
        self.api_key = api_key.strip()
        self.model = model.strip() or "saaras:v4"
        self.language_code = language_code.strip() or "unknown"
        self.mode = mode.strip() or "transcribe"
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
        """Send audio to Sarvam /speech-to-text and return {text, confidence, language}."""
        if not self.enabled:
            raise AIUnavailable("SARVAM_API_KEY not configured")
        data: dict[str, str] = {
            "model": self.model,
            "language_code": self.language_code,
        }
        if self.model.startswith("saaras") and self.mode:
            data["mode"] = self.mode
        try:
            r = await self.client().post(
                "/speech-to-text",
                headers={"api-subscription-key": self.api_key},
                files={"file": (filename, audio, content_type)},
                data=data,
                timeout=timeout,
            )
            r.raise_for_status()
            body = r.json()
        except (httpx.HTTPError, ValueError) as e:
            raise AIUnavailable(type(e).__name__) from e

        text = str(body.get("transcript", "")).strip()
        prob = body.get("language_probability")
        if prob is not None:
            try:
                conf = min(max(float(prob), 0.0), 1.0)
            except (TypeError, ValueError):
                conf = 0.9 if text else 0.0
        else:
            conf = 0.9 if text else 0.0
        return {
            "text": text,
            "confidence": conf,
            "language": str(body.get("language_code") or self.language_code),
        }
