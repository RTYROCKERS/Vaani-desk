"""HTTP adapter for the private AI box (ai-gateway on :9000, which fronts faster-whisper, Piper and Ollama).

Contract (implemented by infra/ai/ai-gateway in Session 3):
    GET  /health                -> {"status": "ok", "stt": bool, "tts": bool, "llm": bool}
    POST /stt   multipart file=<audio>, language=hi, model=<whisper model>
                                -> {"text": str, "confidence": float, "language": str, "duration_s": float}
    POST /tts   json {"text": str, "lang": "hi"}            -> audio/wav bytes
    POST /llm/generate json {"model", "prompt", "format": "json", "stream": false, "options": {...}}
                                -> Ollama /api/generate response ({"response": "<json text>", ...})
"""
from __future__ import annotations

from typing import Any

import httpx


class AIUnavailable(Exception):
    pass


class AIGateway:
    def __init__(self, base_url: str, *, whisper_model: str, ollama_model: str):
        self.base_url = base_url.rstrip("/")
        self.whisper_model = whisper_model
        self.ollama_model = ollama_model
        self._client: httpx.AsyncClient | None = None

    @property
    def enabled(self) -> bool:
        return bool(self.base_url)

    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(base_url=self.base_url, timeout=httpx.Timeout(10.0, connect=2.0))
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def health(self, timeout: float) -> dict[str, Any]:
        if not self.enabled:
            raise AIUnavailable("AI_BASE_URL not configured")
        try:
            r = await self.client().get("/health", timeout=timeout)
            r.raise_for_status()
            return r.json()
        except (httpx.HTTPError, ValueError) as e:
            raise AIUnavailable(str(e)) from e

    async def stt(self, audio: bytes, filename: str, content_type: str, timeout: float) -> dict[str, Any]:
        if not self.enabled:
            raise AIUnavailable("AI_BASE_URL not configured")
        try:
            r = await self.client().post(
                "/stt", files={"file": (filename, audio, content_type)},
                data={"language": "hi", "model": self.whisper_model}, timeout=timeout)
            r.raise_for_status()
            return r.json()
        except (httpx.HTTPError, ValueError) as e:
            raise AIUnavailable(str(e)) from e

    async def tts(self, text: str, timeout: float) -> bytes:
        if not self.enabled:
            raise AIUnavailable("AI_BASE_URL not configured")
        try:
            r = await self.client().post("/tts", json={"text": text, "lang": "hi"}, timeout=timeout)
            r.raise_for_status()
            return r.content
        except httpx.HTTPError as e:
            raise AIUnavailable(str(e)) from e

    async def generate(self, prompt: str, timeout: float) -> str:
        if not self.enabled:
            raise AIUnavailable("AI_BASE_URL not configured")
        try:
            r = await self.client().post(
                "/llm/generate",
                json={"model": self.ollama_model, "prompt": prompt, "format": "json", "stream": False,
                      "options": {"temperature": 0, "num_predict": 200}},
                timeout=timeout)
            r.raise_for_status()
            return r.json().get("response", "")
        except (httpx.HTTPError, ValueError) as e:
            raise AIUnavailable(str(e)) from e
