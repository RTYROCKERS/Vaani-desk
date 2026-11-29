"""Process-wide service container shared by routers, workers and demo scenarios."""
from __future__ import annotations

import secrets
import time
from collections import defaultdict, deque
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

from . import state_machine as sm
from .config import Settings
from .database import Database
from .event_bus import EventBus
from .services.ai_client import AIGateway, AIUnavailable
from .services.gemini_stt import GeminiSttClient
from .services.groq_stt import GroqSttClient
from .services.sarvam_stt import SarvamSttClient
from .services.tts_service import TtsCache
from .services.whatsapp import WhatsAppClient


@dataclass
class Runtime:
    demo_mode: bool
    outage: bool = False
    boot_id: str = field(default_factory=lambda: secrets.token_hex(6))
    announce_seq: int = 0
    announcements: deque = field(default_factory=lambda: deque(maxlen=50))
    # Last AI-box health probe: (monotonic time, {"stt": bool, "tts": bool, "llm": bool} or None if unreachable)
    ai_health: tuple[float, dict[str, bool] | None] | None = None


class RateLimiter:
    """Small in-memory sliding-window limiter (single process)."""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def _prune(self, key: str, window: float) -> deque[float]:
        q, now = self._hits[key], time.monotonic()
        while q and now - q[0] > window:
            q.popleft()
        return q

    def allow(self, key: str, limit: int, window: float) -> bool:
        q = self._prune(key, window)
        if len(q) >= limit:
            return False
        q.append(time.monotonic())
        return True

    def blocked(self, key: str, limit: int, window: float) -> bool:
        return len(self._prune(key, window)) >= limit

    def hit(self, key: str) -> None:
        self._hits[key].append(time.monotonic())

    def reset(self) -> None:
        self._hits.clear()


class Hub:
    def __init__(self, settings: Settings, ai: Any | None = None, groq_stt: Any | None = None,
                 sarvam_stt: Any | None = None, gemini_stt: Any | None = None,
                 whatsapp: Any | None = None):
        self.settings = settings
        self.db = Database(settings.resolved_db_path)
        self.bus = EventBus(self.db)
        self.ai = ai or AIGateway(settings.ai_base_url, whisper_model=settings.whisper_model,
                                  ollama_model=settings.ollama_model)
        self.gemini_stt = gemini_stt or GeminiSttClient(
            settings.gemini_api_key,
            model=settings.gemini_stt_model,
            base_url=settings.gemini_base_url,
        )
        self.sarvam_stt = sarvam_stt or SarvamSttClient(
            settings.sarvam_api_key,
            model=settings.sarvam_stt_model,
            language_code=settings.sarvam_stt_language,
            mode=settings.sarvam_stt_mode,
            base_url=settings.sarvam_base_url,
        )
        self.groq_stt = groq_stt or GroqSttClient(
            settings.groq_api_key,
            model=settings.groq_stt_model,
            language=settings.groq_stt_language,
            prompt=settings.groq_stt_prompt,
            base_url=settings.groq_base_url,
        )
        self.whatsapp = whatsapp or WhatsAppClient(
            settings.whatsapp_token,
            settings.whatsapp_phone_number_id,
            api_version=settings.whatsapp_api_version,
            base_url=settings.whatsapp_base_url,
            country_code=settings.whatsapp_country_code,
            otp_template=settings.whatsapp_otp_template,
            booking_template=settings.whatsapp_booking_template,
            timeout_s=settings.whatsapp_timeout_s,
        )
        self.runtime = Runtime(demo_mode=settings.demo_mode)
        self.limiter = RateLimiter()
        self.tts_cache = TtsCache()
        self.otp_salt = secrets.token_bytes(16)
        self.llm = None  # set in main (LlmWorker)

    @contextmanager
    def tx(self) -> Iterator[Any]:
        with self.db.tx() as conn:
            sm.tick(conn, self.settings)
            yield conn

    async def ai_component_health(self, max_age_s: float | None = None) -> dict[str, bool] | None:
        """Cached GET /health of the AI box (None = unreachable). Re-probes when older than AI_HEALTH_TTL_S."""
        ttl = self.settings.ai_health_ttl_s if max_age_s is None else max_age_s
        cached = self.runtime.ai_health
        if cached is not None and time.monotonic() - cached[0] < ttl:
            return cached[1]
        try:
            body = await self.ai.health(self.settings.ai_health_timeout_s)
            comp = {k: bool(body.get(k)) for k in ("stt", "tts", "llm")} if isinstance(body, dict) else None
        except AIUnavailable:
            comp = None
        self.runtime.ai_health = (time.monotonic(), comp)
        return comp

    def next_announcement(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.runtime.announce_seq += 1
        item = {"seq": self.runtime.announce_seq, **payload}
        self.runtime.announcements.append(item)
        return item
