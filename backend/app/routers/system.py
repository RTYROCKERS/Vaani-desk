"""Service info, health/readiness, public config, scripts, TTS proxy and QR generator."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from .. import state_machine as sm
from ..models import TtsBody
from ..services import accounts, qr_service, question_scripts, tts_service
from .deps import get_hub, rate_limit

router = APIRouter()


@router.get("/api/info")
def api_info(request: Request):
    hub = get_hub(request)
    return {"service": "OPD Intake & Flow Hub API", "version": hub.settings.app_version,
            "frontend": hub.settings.frontend_base_url, "health": "/healthz", "ready": "/readyz"}


@router.get("/healthz")
def healthz():
    """Liveness: the process is up. No dependency checks."""
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(request: Request, strict: bool = False):
    """Readiness: DB must be OK (503 otherwise). AI reachability is reported; required only with ?strict=1,
    because the backend is designed to keep working (template fallbacks) while the AI box is off."""
    hub = get_hub(request)
    db_status, ai_status, ai_detail = "ok", "disabled", None
    try:
        with hub.db.read() as conn:
            conn.execute("SELECT 1 FROM opd_config LIMIT 1").fetchone()
            if conn.execute("PRAGMA journal_mode").fetchone()[0].lower() != "wal":
                db_status = "not_wal"
    except Exception as e:  # noqa: BLE001
        db_status, ai_detail = "error", type(e).__name__
    if hub.ai.enabled:
        comp = await hub.ai_component_health(max_age_s=0)  # always a fresh probe; also refreshes the features cache
        if comp is None:
            ai_status = "unreachable"
        else:
            ai_detail, ai_status = comp, "ok"
    ready = db_status == "ok" and (not strict or ai_status == "ok")
    body = {"status": "ready" if ready else "not_ready", "db": db_status, "ai": ai_status, "ai_detail": ai_detail,
            "demo_mode": hub.runtime.demo_mode, "effective_ai": "live" if (ai_status == "ok" and not hub.runtime.demo_mode)
            else "fallback", "version": hub.settings.app_version}
    if not ready:
        raise HTTPException(503, detail={"code": "not_ready", "message": "dependency check failed", **body})
    return body


def feature_status(hub, ai_health: dict[str, bool] | None = None) -> dict[str, str]:
    """What each key/endpoint-dependent feature is doing right now (UI shows a badge per feature).

    live              — AI box configured, DEMO_MODE off, and its last /health says this engine is up
    unavailable       — AI box configured and DEMO_MODE off, but it (or this engine) is down → template /
                        browser fallback is in use (tokens never wait)
    demo_simulation   — DEMO_MODE (or no provider exists): deterministic simulation, nothing fails
    not_configured    — DEMO_MODE is off but AI_BASE_URL is empty: falls back to the same simulation
    Values never contain URLs, hosts or secrets."""
    s = hub.settings
    if hub.runtime.demo_mode:
        ai = dict.fromkeys(("stt", "tts", "llm"), "demo_simulation")
    elif not hub.ai.enabled:
        ai = dict.fromkeys(("stt", "tts", "llm"), "not_configured")
    else:
        ai = {k: "live" if (ai_health or {}).get(k) else "unavailable" for k in ("stt", "tts", "llm")}
    if not hub.runtime.demo_mode and hub.groq_stt.enabled:
        ai["stt"] = "live"   # Groq cloud STT configured (AI-box Whisper stays as fallback)
    otp_status = "live" if hub.whatsapp.enabled else ("demo_simulation" if s.show_demo_otp else "not_configured")
    return {**ai, "sms_otp": otp_status, "accounts": accounts_status(hub), "telephony": "browser_simulator"}


def accounts_status(hub) -> str:
    """demo_accounts — demo logins exist (never in production); ready — an active admin exists;
    no_admin — nobody can log in yet: set ADMIN_INITIAL_PASSWORD and restart."""
    if hub.settings.demo_accounts_enabled:
        return "demo_accounts"
    with hub.db.read() as conn:
        has_admin = conn.execute("SELECT 1 FROM users WHERE role='ADMIN' AND active=1").fetchone()
    return "ready" if has_admin else "no_admin"


@router.get("/api/config")
async def public_config(request: Request):
    hub = get_hub(request)
    ai_health = await hub.ai_component_health() if (hub.ai.enabled and not hub.runtime.demo_mode) else None
    with hub.tx() as conn:
        opds = [sm.opd_public(o) for o in sm.list_opds(conn)]
    return {"demo_mode": hub.runtime.demo_mode, "outage": hub.runtime.outage, "ai_configured": hub.ai.enabled,
            "features": feature_status(hub, ai_health), "app_env": hub.settings.app_env,
            "demo_otp_visible": hub.settings.show_demo_otp,
            "demo_accounts": accounts.demo_accounts_hint(hub.settings),
            "hospital_name_hi": hub.settings.hospital_name_hi, "retention_days": hub.settings.retention_days,
            "opds": opds, "version": hub.settings.app_version,
            "call_opening": question_scripts.PROMPTS["call_opening"].format(hospital=hub.settings.hospital_name_hi),
            "call_opening_hi": question_scripts.PROMPTS["call_opening_hi"].format(hospital=hub.settings.hospital_name_hi),
            "call_opening_en": question_scripts.PROMPTS["call_opening_en"].format(hospital=hub.settings.hospital_name_hi)}


@router.get("/api/opds")
def opds(request: Request):
    with get_hub(request).tx() as conn:
        return [sm.opd_public(o) for o in sm.list_opds(conn)]


@router.get("/api/scripts")
def scripts(opd: str | None = Query(None, pattern=r"^(MED|ORTHO|ENT|GYN|PAED)$")):
    return question_scripts.get_script(opd)


@router.post("/api/tts", dependencies=[Depends(rate_limit("tts", 60, 60))])
async def tts(body: TtsBody, request: Request):
    """WAV from Piper, or 204 + X-TTS-Fallback: browser (client uses Web Speech API hi-IN)."""
    audio = await tts_service.synthesize(get_hub(request), body.text)
    if audio is None:
        return Response(status_code=204, headers={"X-TTS-Fallback": "browser", "X-TTS-Lang": "hi-IN"})
    return Response(audio, media_type="audio/wav")


@router.get("/api/qr", dependencies=[Depends(rate_limit("qr", 60, 60))])
def qr(request: Request, path: str = Query(..., max_length=200, pattern=r"^/[A-Za-z0-9_\-./?=&]*$")):
    """QR for a page of OUR frontend only (join links on the control centre)."""
    if ".." in path:
        raise HTTPException(422, detail={"code": "bad_path", "message": "invalid path"})
    url = get_hub(request).settings.frontend_base_url.rstrip("/") + path
    return Response(qr_service.qr_svg(url), media_type="image/svg+xml")


@router.get("/api/events/recent")
def recent_events(request: Request, limit: int = Query(50, ge=1, le=200)):
    """Ticker history (event messages never contain names or phone numbers)."""
    return list(get_hub(request).bus.recent)[-limit:]
