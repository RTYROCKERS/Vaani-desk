"""Shared router dependencies: hub access, staff PIN auth, client IP, rate limits, simulated outage."""
from __future__ import annotations

import hmac

from fastapi import Header, HTTPException, Request

from ..hub import Hub

PIN_FAIL_LIMIT = 10
PIN_FAIL_WINDOW_S = 300


def get_hub(request: Request) -> Hub:
    return request.app.state.hub


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def check_pin(hub: Hub, pin: str | None, ip: str) -> None:
    """Raise HTTPException unless the staff PIN is valid (or auth is disabled outside production)."""
    s = hub.settings
    if not s.staff_auth_enabled:
        return
    if not s.staff_pin:
        raise HTTPException(503, detail={"code": "staff_auth_not_configured",
                                         "message": "STAFF_PIN is not set on the server"})
    key = f"pinfail:{ip}"
    if hub.limiter.blocked(key, PIN_FAIL_LIMIT, PIN_FAIL_WINDOW_S):
        raise HTTPException(429, detail={"code": "rate_limited", "message": "Too many wrong PIN attempts"})
    if not pin or not hmac.compare_digest(pin.encode(), s.staff_pin.encode()):
        hub.limiter.hit(key)
        raise HTTPException(401, detail={"code": "unauthorized", "message": "Valid staff PIN required"})


def require_staff(request: Request, x_staff_pin: str | None = Header(None)) -> None:
    check_pin(get_hub(request), x_staff_pin, client_ip(request))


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
