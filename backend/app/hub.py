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
from .services.ai_client import AIGateway
from .services.tts_service import TtsCache


@dataclass
class Runtime:
    demo_mode: bool
    outage: bool = False
    announce_seq: int = 0
    announcements: deque = field(default_factory=lambda: deque(maxlen=50))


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
    def __init__(self, settings: Settings, ai: Any | None = None):
        self.settings = settings
        self.db = Database(settings.resolved_db_path)
        self.bus = EventBus(self.db)
        self.ai = ai or AIGateway(settings.ai_base_url, whisper_model=settings.whisper_model,
                                  ollama_model=settings.ollama_model)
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

    def next_announcement(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.runtime.announce_seq += 1
        item = {"seq": self.runtime.announce_seq, **payload}
        self.runtime.announcements.append(item)
        return item
