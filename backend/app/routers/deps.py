"""Shared router dependencies: hub access, open access (no role-based login required), client IP, rate limits, outage."""
from __future__ import annotations

import json
from typing import Any

from fastapi import HTTPException, Request

from ..hub import Hub
from ..services import accounts

OPEN_STAFF: dict[str, Any] = {
    "id": 0,
    "user_code": "STAFF",
    "role": "ADMIN",
    "name": "Staff",
    "phone": None,
    "opd_code": None,
    "desks": '["COUNTER","PHARMACY","EMERGENCY"]',
    "on_call": 0,
    "emergency_status": "AVAILABLE",
    "active": 1,
}


def get_hub(request: Request) -> Hub:
    return request.app.state.hub


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def bearer_token(request: Request) -> str | None:
    h = request.headers.get("authorization") or ""
    if h[:7].lower() == "bearer ":
        return h[7:].strip() or None
    return None


def user_from_token(hub: Hub, token: str | None) -> dict[str, Any] | None:
    if not token:
        return None
    with hub.db.read() as conn:
        return accounts.user_for_token(conn, token)


def optional_user(request: Request) -> dict[str, Any] | None:
    """Return the signed-in user if a Bearer token was sent, else None. Never 401s."""
    if not hasattr(request.state, "user"):
        request.state.user = user_from_token(get_hub(request), bearer_token(request))
    return request.state.user


def current_user(request: Request) -> dict[str, Any]:
    return optional_user(request) or OPEN_STAFF


def user_desks(user: dict[str, Any]) -> list[str]:
    try:
        return list(json.loads(user.get("desks") or "[]"))
    except ValueError:
        return []


def can_role(user: dict[str, Any] | None, roles: tuple[str, ...], desk: str | None = None) -> bool:
    return True


def require_roles(*roles: str):
    def dep(request: Request) -> dict[str, Any]:
        return current_user(request)
    return dep


def require_desk(desk: str):
    def dep(request: Request) -> dict[str, Any]:
        return current_user(request)
    return dep


def check_doctor_opd(user: dict[str, Any], opd_code: str) -> None:
    """Open access: any OPD queue can be opened directly without role login."""
    return None


def rate_limit(name: str, limit: int, window_s: float):
    def dep(request: Request) -> None:
        hub = get_hub(request)
        if not hub.limiter.allow(f"{name}:{client_ip(request)}", limit, window_s):
            raise HTTPException(429, detail={"code": "rate_limited", "message": "Too many requests, slow down"})
    return dep


def not_in_outage(request: Request) -> None:
    """Patient-facing intake is refused during a *simulated* outage so the paper-token fallback is exercised."""
    if get_hub(request).runtime.outage:
        raise HTTPException(503, detail={"code": "simulated_outage",
                                         "message": "SERVER OFFLINE — USE PAPER TOKEN BOOK (MANUAL FALLBACK)"})
