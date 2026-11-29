"""In-memory WebSocket registry + broadcast emitter. Event messages never contain names or phone numbers;
PII-bearing details travel only in `staff_payload`, which is delivered to staff roles alone."""
from __future__ import annotations

import asyncio
import json
import logging
from collections import deque
from typing import Any

from fastapi import WebSocket

from . import clock
from .database import Database
from .models import Event

log = logging.getLogger("opd.bus")

ROLES = ("monitor", "counter", "doctor", "pharmacy", "emergency", "display", "track", "kiosk", "call", "web", "admin")
STAFF_ROLES = frozenset({"counter", "doctor", "pharmacy", "emergency", "admin", "monitor"})
# Which account may open each staff channel: (user roles, desk). ADMIN may open every channel.
WS_ACCESS: dict[str, tuple[tuple[str, ...], str | None]] = {
    "counter": (("STAFF",), "COUNTER"),
    "pharmacy": (("STAFF",), "PHARMACY"),
    "emergency": (("STAFF",), "EMERGENCY"),
    "doctor": (("DOCTOR",), None),
    "admin": (("ADMIN",), None),
    "monitor": (("ADMIN",), None),
}
ALL = frozenset(ROLES)

ROUTING: dict[str, frozenset[str]] = {
    "pipeline_step": frozenset({"monitor", "counter", "doctor", "admin"}),
    "event_log": frozenset({"monitor", "counter", "admin"}),
    "queue_update": frozenset({"monitor", "counter", "doctor", "pharmacy", "display", "track", "admin"}),
    "emergency_alert": frozenset({"monitor", "counter", "emergency", "admin"}),
    # ambulance cases: the desk, the assigned doctor (filters by doctor_user_id) and admin; the public status page
    # only hears "something changed" (no ids) and re-fetches its own case by slug
    "emergency_case_update": frozenset({"monitor", "emergency", "doctor", "admin"}),
    "emergency_status": frozenset({"track"}),
    "display_announce": frozenset({"display", "monitor", "doctor"}),
    "llm_update": frozenset({"monitor", "counter", "doctor"}),
    "client_presence": frozenset({"monitor", "admin"}),
    "outage_toggle": ALL,
    "mode_toggle": ALL,
}
MAX_CLIENTS = 500
STAFF_RESERVE = 50
PRIORITY_ROLES = STAFF_ROLES | frozenset({"display", "monitor"})
SEND_TIMEOUT_S = 2.0


class EventBus:
    def __init__(self, db: Database):
        self.db = db
        self.clients: dict[str, set[WebSocket]] = {r: set() for r in ROLES}
        self.recent: deque[dict[str, Any]] = deque(maxlen=200)

    # ------------------------------------------------------------------ presence
    def total(self) -> int:
        return sum(len(s) for s in self.clients.values())

    def can_accept(self, role: str) -> bool:
        """Reserve headroom for staff, lobby display and monitor so patient trackers cannot lock them out."""
        limit = MAX_CLIENTS if role in PRIORITY_ROLES else max(1, MAX_CLIENTS - STAFF_RESERVE)
        return self.total() < limit

    def hydrate_recent(self, limit: int = 100) -> None:
        """Re-populate recent ticker events from SQLite after a backend restart."""
        try:
            with self.db.read() as conn:
                rows = conn.execute(
                    "SELECT channel, stage, severity, message, latency_ms, meta_json, created_at "
                    "FROM system_events ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
            self.recent.clear()
            for r in reversed(rows):
                try:
                    meta = json.loads(r["meta_json"] or "{}")
                except ValueError:
                    meta = {}
                etype = meta.pop("type", "event_log")
                self.recent.append({
                    "type": etype, "channel": r["channel"], "stage": r["stage"], "severity": r["severity"],
                    "latency_ms": r["latency_ms"], "message": r["message"], "payload": meta, "ts": r["created_at"],
                })
        except Exception:
            log.exception("event hydrate failed")

    def presence(self) -> dict[str, int]:
        return {r: len(s) for r, s in self.clients.items()}

    async def connect(self, role: str, ws: WebSocket) -> None:
        self.clients[role].add(ws)
        await self.publish("client_presence", "SYSTEM", "QUEUE", f"/{role} connected",
                           payload={"presence": self.presence()}, persist=False)

    async def disconnect(self, role: str, ws: WebSocket) -> None:
        self.clients[role].discard(ws)
        await self.publish("client_presence", "SYSTEM", "QUEUE", f"/{role} disconnected",
                           payload={"presence": self.presence()}, persist=False)

    # ------------------------------------------------------------------ publish
    async def publish(self, type_: str, channel: str, stage: str, message: str, *, severity: str = "INFO",
                      latency_ms: int | None = None, payload: dict[str, Any] | None = None,
                      staff_payload: dict[str, Any] | None = None, persist: bool = True) -> dict[str, Any]:
        evt = Event(type=type_, channel=channel, stage=stage, severity=severity, latency_ms=latency_ms,
                    message=message, payload=payload or {}, ts=clock.ts()).model_dump()
        if persist:
            self._persist(evt)
            self.recent.append(evt)
        roles = ROUTING.get(type_, ALL)
        public_text = json.dumps(evt, ensure_ascii=False)
        staff_text = public_text
        if staff_payload:
            staff_evt = dict(evt, payload={**evt["payload"], **staff_payload})
            staff_text = json.dumps(staff_evt, ensure_ascii=False)
        sends = []
        for role in roles:
            text = staff_text if role in STAFF_ROLES else public_text
            for ws in list(self.clients.get(role, ())):
                sends.append(self._send(role, ws, text))
        if sends:
            await asyncio.gather(*sends)
        return evt

    async def _send(self, role: str, ws: WebSocket, text: str) -> None:
        try:
            await asyncio.wait_for(ws.send_text(text), SEND_TIMEOUT_S)
        except Exception:  # dead or slow client: drop it
            self.clients[role].discard(ws)

    def _persist(self, evt: dict[str, Any]) -> None:
        try:
            with self.db.tx() as conn:
                conn.execute(
                    "INSERT INTO system_events(channel, stage, severity, message, latency_ms, meta_json, created_at)"
                    " VALUES(?,?,?,?,?,?,?)",
                    (evt["channel"], evt["stage"], evt["severity"], evt["message"], evt["latency_ms"],
                     json.dumps({"type": evt["type"], **evt["payload"]}, ensure_ascii=False, default=str), evt["ts"]),
                )
        except Exception:
            log.exception("event persist failed")
