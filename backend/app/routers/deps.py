"""Shared router dependencies: hub access, session auth + role checks, client IP, rate limits, simulated outage.

Every staff endpoint needs `Authorization: Bearer <session token>` from /api/auth/login:
    require_roles("ADMIN")            admin only
    require_roles("DOCTOR")           doctors (ADMIN always passes)
    require_desk("COUNTER")           STAFF whose desks include COUNTER (ADMIN always passes)
Without a token → 401; with a token for the wrong role/desk → 403."""
from __future__ import annotations

import json
from typing import Any

from fastapi import HTTPException, Request

from ..hub import Hub
from ..services import accounts


def get_hub(request: Request) -> Hub:
    return request.app.state.hub


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def bearer_token(request: Request) -> str | None:
    h = request.headers.get("authorization") or ""
    if h[:7].lower() == "bearer ":
        return h[7:].strip() or None
    return None


def _unauthorized() -> HTTPException:
    return HTTPException(401, detail={"code": "unauthorized", "message": "Please log in"})


def _forbidden(what: str) -> HTTPException:
    return HTTPException(403, detail={"code": "forbidden", "message": f"This screen is for {what}"})


def user_from_token(hub: Hub, token: str | None) -> dict[str, Any] | None:
    if not token:
        return None
    with hub.db.read() as conn:
        return accounts.user_for_token(conn, token)


def optional_user(request: Request) -> dict[str, Any] | None:
    """Public endpoints that behave better for a logged-in patient (prefill, link the booking). Never 401s."""
    if not hasattr(request.state, "user"):
        request.state.user = user_from_token(get_hub(request), bearer_token(request))
    return request.state.user


def current_user(request: Request) -> dict[str, Any]:
    user = optional_user(request)
    if not user:
        raise _unauthorized()
    return user


def user_desks(user: dict[str, Any]) -> list[str]:
    try:
        return list(json.loads(user.get("desks") or "[]"))
    except ValueError:
        return []


def can_role(user: dict[str, Any] | None, roles: tuple[str, ...], desk: str | None = None) -> bool:
    if not user:
        return False
    if user["role"] == "ADMIN":
        return True
    if user["role"] not in roles:
        return False
    return desk is None or desk in user_desks(user)


def require_roles(*roles: str):
    def dep(request: Request) -> dict[str, Any]:
        user = current_user(request)
        if not can_role(user, roles):
            raise _forbidden(" / ".join(r.lower() for r in roles))
        return user
    return dep


def require_desk(desk: str):
    def dep(request: Request) -> dict[str, Any]:
        user = current_user(request)
        if not can_role(user, ("STAFF",), desk):
            raise _forbidden(f"{desk.lower()} staff")
        return user
    return dep


def check_doctor_opd(user: dict[str, Any], opd_code: str) -> None:
    """A doctor works only their own department's queue (ADMIN may open any)."""
    if user["role"] != "ADMIN" and user.get("opd_code") != opd_code:
        raise HTTPException(403, detail={"code": "forbidden", "message": "This is another department's queue"})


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
