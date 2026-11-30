"""Demo toolbar endpoints (ADMIN): reset, inject scenario, simulate outage, toggle demo mode, demo traffic."""
from __future__ import annotations

import shutil

from fastapi import APIRouter, Depends, Path, Request

from ..models import ModeBody, OutageBody
from ..services import demo, emergency, traffic
from .deps import get_hub, require_roles

router = APIRouter(prefix="/api/demo", dependencies=[Depends(require_roles("ADMIN"))])


@router.get("/scenarios")
def scenarios():
    return [{k: s[k] for k in ("id", "title", "channel", "expect")} for s in demo.load_scenarios()]


@router.post("/reset")
async def reset(request: Request, seed: bool = True):
    hub = get_hub(request)
    await hub.llm.drain()
    audio_dir = hub.settings.resolved_audio_dir
    if audio_dir.exists():
        shutil.rmtree(audio_dir)
    audio_dir.mkdir(parents=True, exist_ok=True)
    hub.runtime.announcements.clear()
    hub.limiter.reset()
    out = demo.seed_demo(hub) if seed else (hub.db.reset() or {})
    if hub.settings.demo_accounts_enabled:  # ambulances + rooms for the emergency desk demo
        with hub.db.tx() as conn:
            emergency.seed_demo_resources(conn)
    hub.bus.recent.clear()
    await hub.bus.publish("event_log", "SYSTEM", "QUEUE", "Demo DB reset" + (" + sample queues seeded" if seed else ""))
    await hub.bus.publish("queue_update", "SYSTEM", "QUEUE", "queue update: reset", payload={"opd_code": None, "kind": "reset"},
                          persist=False)
    return {"ok": True, **out}


@router.get("/traffic")
def traffic_status(request: Request):
    with get_hub(request).db.read() as conn:
        return traffic.status(conn)


@router.post("/traffic/start")
async def traffic_start(request: Request):
    """Bot doctors, staff and patients keep every screen busy; real users always go first (services/traffic.py)."""
    hub = get_hub(request)
    out = traffic.start(hub)
    await hub.bus.publish("event_log", "SYSTEM", "QUEUE", "Demo traffic started (bot doctors, staff and patients)")
    return out


@router.post("/traffic/stop")
async def traffic_stop(request: Request):
    hub = get_hub(request)
    out = traffic.stop(hub)
    await hub.bus.publish("event_log", "SYSTEM", "QUEUE", "Demo traffic stopped")
    return out


@router.post("/traffic/clear")
async def traffic_clear(request: Request):
    hub = get_hub(request)
    out = traffic.clear(hub)
    await hub.bus.publish("event_log", "SYSTEM", "QUEUE", "Demo traffic removed (all bot data deleted)")
    await hub.bus.publish("queue_update", "SYSTEM", "QUEUE", "queue update: demo traffic removed",
                          payload={"opd_code": None, "kind": "reset"}, persist=False)
    return out


@router.post("/inject/{scenario_id}")
async def inject(request: Request, scenario_id: str = Path(..., pattern=r"^[a-z0-9_]{1,40}$")):
    return await demo.inject(get_hub(request), scenario_id)


@router.post("/outage")
async def outage(request: Request, body: OutageBody | None = None):
    hub = get_hub(request)
    hub.runtime.outage = (not hub.runtime.outage) if body is None or body.active is None else body.active
    await hub.bus.publish("outage_toggle", "SYSTEM", "ALERT",
                          "Simulated server outage ON — paper token fallback" if hub.runtime.outage else "Simulated outage cleared",
                          severity="WARN" if hub.runtime.outage else "INFO", payload={"outage": hub.runtime.outage})
    return {"outage": hub.runtime.outage}


@router.post("/mode")
async def mode(request: Request, body: ModeBody | None = None):
    hub = get_hub(request)
    hub.runtime.demo_mode = (not hub.runtime.demo_mode) if body is None or body.demo_mode is None else body.demo_mode
    effective = "live" if (hub.ai.enabled and not hub.runtime.demo_mode) else "fallback"
    await hub.bus.publish("mode_toggle", "SYSTEM", "QUEUE",
                          f"Demo mode {'ON (instant mocks)' if hub.runtime.demo_mode else 'OFF'} — AI path: {effective}",
                          payload={"demo_mode": hub.runtime.demo_mode, "effective_ai": effective})
    return {"demo_mode": hub.runtime.demo_mode, "effective_ai": effective, "ai_configured": hub.ai.enabled}
