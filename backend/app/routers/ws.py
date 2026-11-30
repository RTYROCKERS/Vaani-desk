"""/ws/{role}: live event stream. Open access (no role-based login required).
Origin is checked against ALLOWED_ORIGINS for browser clients (CORS does not cover WebSockets)."""
from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from ..event_bus import ROLES

router = APIRouter()
IDLE_TIMEOUT_S = 120


@router.websocket("/ws/{role}")
async def ws_endpoint(ws: WebSocket, role: str):
    hub = ws.app.state.hub
    origin = ws.headers.get("origin")
    if role not in ROLES:
        await ws.close(code=4404)
        return
    if origin and origin.rstrip("/") not in hub.settings.origins:
        await ws.close(code=4403)
        return
    if not hub.bus.can_accept(role):
        await ws.close(code=4429)
        return
    await ws.accept()
    await hub.bus.connect(role, ws)
    try:
        await ws.send_text(json.dumps({
            "type": "hello", "channel": "SYSTEM", "stage": "QUEUE", "severity": "INFO", "message": f"connected as {role}",
            "payload": {"role": role, "boot_id": hub.runtime.boot_id, "outage": hub.runtime.outage,
                        "demo_mode": hub.runtime.demo_mode, "presence": hub.bus.presence(),
                        "user_code": None}}))
        while True:
            try:
                msg = await asyncio.wait_for(ws.receive_text(), IDLE_TIMEOUT_S)
            except asyncio.TimeoutError:
                await ws.send_text(json.dumps({"type": "pong", "message": "keepalive"}))
                continue
            if msg.strip().lower() in ("ping", '{"type":"ping"}'):
                await ws.send_text(json.dumps({"type": "pong"}))
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        await hub.bus.disconnect(role, ws)
