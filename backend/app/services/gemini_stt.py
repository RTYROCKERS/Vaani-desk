"""Google Gemini multimodal Speech-to-Text client (Indian languages + English)."""
from __future__ import annotations

import asyncio
import base64
import json
import logging
from typing import Any

import httpx

from .ai_client import AIUnavailable

log = logging.getLogger("opd.gemini_stt")

_TRANSCRIBE_PROMPT = (
    "Transcribe the spoken audio verbatim in its original language "
    "(Indian languages such as Hindi, Odia, Bengali, Tamil, Telugu, Marathi, Gujarati, "
    "Kannada, Malayalam, Punjabi, or English, including code-mixed speech like Hinglish). "
    "Do not translate. Return JSON with keys: "
    '"transcript" (string, empty if no speech), '
    '"language" (ISO-639-1 or BCP-47 code), '
    '"confidence" (number between 0.0 and 1.0).'
)


class GeminiSttClient:
    """HTTP adapter for Google Gemini generateContent audio transcription."""

    def __init__(
        self,
        api_key: str,
        *,
        model: str = "gemini-3.8-flash",
        base_url: str = "https://generativelanguage.googleapis.com",
    ):
        self.api_key = api_key.strip().strip('"').strip("'")
        self.model = model.strip() or "gemini-3.8-flash"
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
        """Send inline audio to Gemini generateContent and return {text, confidence, language}."""
        if not self.enabled:
            raise AIUnavailable("GEMINI_API_KEY not configured")
        gen_cfg: dict[str, Any] = {
            "temperature": 0,
            "responseMimeType": "application/json",
        }
        if "2.5" in self.model:
            gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}
        payload = {
            "contents": [
                {
                    "parts": [
                        {"text": _TRANSCRIBE_PROMPT},
                        {
                            "inline_data": {
                                "mime_type": content_type or "audio/wav",
                                "data": base64.b64encode(audio).decode("ascii"),
                            }
                        },
                    ]
                }
            ],
            "generationConfig": gen_cfg,
        }
        body = None
        last_err: Exception | None = None
        for attempt in range(2):
            try:
                r = await self.client().post(
                    f"/v1beta/models/{self.model}:generateContent",
                    headers={"x-goog-api-key": self.api_key},
                    json=payload,
                    timeout=timeout,
                )
                r.raise_for_status()
                body = r.json()
                break
            except httpx.HTTPStatusError as e:
                detail = ""
                try:
                    err = e.response.json().get("error", {})
                    detail = f" ({err.get('status', '')}: {str(err.get('message', ''))[:160]})"
                except ValueError:
                    pass
                log.warning("gemini stt HTTP %s%s", e.response.status_code, detail)
                last_err = AIUnavailable(f"HTTP {e.response.status_code}")
                if e.response.status_code in (429, 503) and attempt == 0:
                    await asyncio.sleep(0.5)
                    continue
                raise last_err from e
            except (httpx.HTTPError, ValueError) as e:
                log.warning("gemini stt failed: %s", type(e).__name__)
                last_err = AIUnavailable(type(e).__name__)
                if isinstance(e, httpx.TimeoutException) and attempt == 0:
                    await asyncio.sleep(0.3)
                    continue
                raise last_err from e
        if body is None:
            raise last_err or AIUnavailable("gemini stt failed")

        raw_text = ""
        try:
            parts = body["candidates"][0]["content"]["parts"]
            raw_text = "".join(str(p.get("text", "")) for p in parts if isinstance(p, dict)).strip()
        except (KeyError, IndexError, TypeError):
            raw_text = ""

        if not raw_text:
            return {"text": "", "confidence": 0.0, "language": "unknown"}

        cleaned = raw_text
        if cleaned.startswith("```"):
            cleaned = cleaned.strip("`").lstrip("json").strip()
        try:
            parsed = json.loads(cleaned)
            if isinstance(parsed, dict):
                text = str(parsed.get("transcript", "")).strip()
                lang = str(parsed.get("language") or "unknown").strip()
                try:
                    conf = min(max(float(parsed.get("confidence", 0.9 if text else 0.0)), 0.0), 1.0)
                except (TypeError, ValueError):
                    conf = 0.9 if text else 0.0
                return {"text": text, "confidence": conf, "language": lang}
        except ValueError:
            pass
        return {"text": raw_text, "confidence": 0.85, "language": "unknown"}
