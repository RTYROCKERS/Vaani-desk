"""Public lobby display + patient tracker. Numeric tokens and rooms only — zero PII, zero time estimates."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Path, Query, Request

from .. import state_machine as sm
from ..state_machine import DomainError
from .deps import get_hub, rate_limit

router = APIRouter(prefix="/api")


@router.get("/display/state")
def display_state(request: Request):
    hub = get_hub(request)
    with hub.tx() as conn:
        boards = sm.display_state(conn)
    return {"boards": boards, "last_announcement_seq": hub.runtime.announce_seq,
            "boot_id": hub.runtime.boot_id, "outage": hub.runtime.outage}


@router.get("/display/announcements")
def announcements(request: Request, after: int = Query(0, ge=0)):
    """Serialized FIFO announcement queue; clients play in seq order with a 4 s gap."""
    hub = get_hub(request)
    return [a for a in hub.runtime.announcements if a["seq"] > after]


@router.get("/track/{slug}", dependencies=[Depends(rate_limit("track", 120, 60))])
def track(request: Request, slug: str = Path(..., pattern=r"^[A-Za-z0-9_-]{8,32}$")):
    hub = get_hub(request)
    with hub.tx() as conn:
        res = sm.resolve_track(conn, slug)
    if res is None:
        raise DomainError("not_found", "Tracker not found", 404)
    return res
