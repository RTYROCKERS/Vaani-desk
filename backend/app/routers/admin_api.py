"""Superintendent analytics (ADMIN)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from .. import state_machine as sm
from ..services import retention_worker
from .deps import get_hub, require_roles

router = APIRouter(prefix="/api/admin", dependencies=[Depends(require_roles("ADMIN"))])


@router.get("/metrics")
def metrics(request: Request):
    hub = get_hub(request)
    with hub.tx() as conn:
        m = sm.admin_metrics(conn, hub.settings)
    m["clients"] = hub.bus.presence()
    m["ai"] = {"configured": hub.ai.enabled, "demo_mode": hub.runtime.demo_mode}
    return m


@router.post("/retention/run")
async def run_retention(request: Request):
    hub = get_hub(request)
    res = retention_worker.run_once(hub)
    await hub.bus.publish("event_log", "SYSTEM", "QUEUE", f"Retention job ran: {res['audio_deleted']} audio clips purged",
                          payload=res)
    return res
