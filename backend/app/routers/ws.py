"""/ws/{role}: live event stream. Staff channels (counter, pharmacy, emergency, doctor, admin, monitor) need a
valid session token — `?token=` or a first message {"type": "auth", "token": "..."} within 5 s — whose account
may open that channel. Origin is checked against ALLOWED_ORIGINS for browser clients (CORS does not cover
WebSockets)."""
from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from ..event_bus import ROLES, STAFF_ROLES, WS_ACCESS
from .deps import can_role, user_from_token

router = APIRouter()
IDLE_TIMEOUT_S = 120
AUTH_TIMEOUT_S = 5


def _allowed(hub, role: str, token: str | None) -> dict | None:
    user = user_from_token(hub, token)
    roles, desk = WS_ACCESS[role]
    return user if can_role(user, roles, desk) else None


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
    user = None
    if role in STAFF_ROLES:
        token = ws.query_params.get("token")
        if token:
            user = _allowed(hub, role, token)
            if not user:
                await ws.close(code=4401)
                return
            await ws.accept()
        else:
            await ws.accept()
            try:
                first = json.loads(await asyncio.wait_for(ws.receive_text(), AUTH_TIMEOUT_S))
                user = _allowed(hub, role, first.get("token")) if first.get("type") == "auth" else None
            except (asyncio.TimeoutError, ValueError, AttributeError, WebSocketDisconnect):
                user = None
            if not user:
                await ws.close(code=4401)
                return
    else:
        await ws.accept()
    await hub.bus.connect(role, ws)
    try:
        await ws.send_text(json.dumps({
            "type": "hello", "channel": "SYSTEM", "stage": "QUEUE", "severity": "INFO", "message": f"connected as {role}",
            "payload": {"role": role, "boot_id": hub.runtime.boot_id, "outage": hub.runtime.outage,
                        "demo_mode": hub.runtime.demo_mode, "presence": hub.bus.presence(),
                        "user_code": user["user_code"] if user else None}}))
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
