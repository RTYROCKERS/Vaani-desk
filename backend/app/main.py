"""FastAPI application factory: lifespan (DB init, workers, LLM crash-recovery), middleware, error handlers."""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import clock, logging_setup
from .config import Settings, get_settings
from .hub import Hub
from .routers import admin_api, auth_api, counter_api, demo_api, display_api, doctor_api, emergency_api, intake_api, pages, pharmacy_api, system, voice_api, ws
from .services import accounts, emergency, retention_worker, traffic
from .services.llm_worker import LlmWorker
from .state_machine import DomainError

log = logging.getLogger("opd.app")


def _err(status_code: int, code: str, message: str, request: Request, /, **extra: Any) -> JSONResponse:
    rid = getattr(request.state, "request_id", None)
    return JSONResponse({"error": {"code": code, "message": message, "request_id": rid, **extra}}, status_code=status_code)


def create_app(settings: Settings | None = None, ai: Any | None = None, sms: Any | None = None) -> FastAPI:
    settings = settings or get_settings()
    logging_setup.configure(settings.log_level, settings.log_json)
    clock.configure(settings.timezone)
    hub = Hub(settings, ai=ai, sms=sms)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        hub.db.init()
        with hub.db.tx() as conn:
            boot = accounts.bootstrap(conn, settings)
            if settings.demo_accounts_enabled:
                emergency.seed_demo_resources(conn)
            no_admin = not conn.execute("SELECT 1 FROM users WHERE role='ADMIN' AND active=1").fetchone()
        if boot["created"]:
            log.info("accounts bootstrapped", extra={"accounts_created": boot["created"]})
        if no_admin:
            log.warning("no admin account: set ADMIN_INITIAL_PASSWORD (and optionally ADMIN_INITIAL_PHONE) and "
                        "restart to create A0001; staff screens stay locked until then")
        hub.bus.hydrate_recent()
        settings.resolved_audio_dir.mkdir(parents=True, exist_ok=True)
        hub.llm = LlmWorker(hub)
        with hub.tx() as conn:  # crash recovery: briefs that never finished
            pending = [r[0] for r in conn.execute(
                "SELECT id FROM intakes WHERE llm_status='PENDING' AND status IN ('DRAFT','PRE_BOOKED','ESCALATED',"
                "'CONFIRMED')").fetchall()]
        for iid in pending:
            hub.llm.schedule(iid)
        tasks = []
        if settings.retention_interval_s > 0:
            tasks.append(asyncio.create_task(retention_worker.loop(hub)))
        with hub.db.read() as conn:  # demo traffic keeps running across restarts / redeploys
            if traffic.running(conn):
                traffic.ensure_task(hub)
        log.info("startup", extra={"env": settings.app_env, "demo_mode": hub.runtime.demo_mode,
                                   "ai_configured": hub.ai.enabled, "db": str(settings.resolved_db_path),
                                   "journal_mode": hub.db.journal_mode(), "recovered_briefs": len(pending)})
        try:
            yield
        finally:
            for t in tasks:
                t.cancel()
            for t in list(hub.llm.tasks):
                t.cancel()
            if getattr(hub, "traffic_task", None):
                hub.traffic_task.cancel()
            if hasattr(hub.ai, "close"):
                await hub.ai.close()
            if hasattr(hub.groq_stt, "close"):
                await hub.groq_stt.close()
            if hasattr(hub.sms, "close"):
                await hub.sms.close()
            log.info("shutdown")

    docs = settings.enable_docs
    app = FastAPI(title="OPD Intake & Flow Hub API", version=settings.app_version, lifespan=lifespan,
                  docs_url="/docs" if docs else None, redoc_url=None, openapi_url="/openapi.json" if docs else None)
    app.state.hub = hub

    app.add_middleware(GZipMiddleware, minimum_size=1024)  # low-bandwidth phones: compress JSON + static assets
    app.add_middleware(
        CORSMiddleware, allow_origins=settings.origins, allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "X-Request-ID"],
        expose_headers=["X-Request-ID", "X-TTS-Fallback", "X-TTS-Lang"], max_age=600)

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        rid = request.headers.get("x-request-id", "")[:64] or uuid.uuid4().hex[:16]
        request.state.request_id = rid
        t0 = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            log.exception("unhandled error", extra={"request_id": rid, "path": request.url.path})
            response = _err(500, "internal_error", "Internal server error", request)
        ms = round((time.perf_counter() - t0) * 1000, 1)
        response.headers["X-Request-ID"] = rid
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("X-Frame-Options", "DENY")
            response.headers.setdefault("Cache-Control", "no-store")
        else:
            response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
            response.headers.setdefault("Permissions-Policy", "microphone=(self), camera=(), geolocation=()")
        if request.url.path not in ("/healthz",):
            # path only — never query strings (may carry tokens/slugs) or bodies (patient words)
            log.info("request", extra={"request_id": rid, "method": request.method, "path": _redact(request.url.path),
                                       "status": response.status_code, "ms": ms})
        return response

    @app.exception_handler(DomainError)
    async def domain_error(request: Request, exc: DomainError):
        return _err(exc.status, exc.code, exc.message, request)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        if isinstance(exc.detail, dict):
            d = dict(exc.detail)
            return _err(exc.status_code, d.pop("code", "error"), d.pop("message", ""), request, **d)
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "error")
        return _err(exc.status_code, code, str(exc.detail), request)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        errors = [{"loc": [str(x) for x in e.get("loc", ())], "msg": e.get("msg", "")} for e in exc.errors()]
        return _err(422, "validation_error", "Invalid request", request, details=errors)

    for r in (system.router, auth_api.router, voice_api.router, emergency_api.public_router, emergency_api.router, intake_api.router, counter_api.router, doctor_api.router, pharmacy_api.router,
              pharmacy_api.patient_router, display_api.router,
              admin_api.router, demo_api.router, ws.router, pages.router):
        app.include_router(r)
    fdir = settings.resolved_frontend_dir
    if fdir:  # single-server mode (local dev / compose): FastAPI also serves the built frontend
        for asset in ("css", "js", "icons"):
            sub = fdir / asset
            if sub.is_dir():
                app.mount(f"/{asset}", StaticFiles(directory=str(sub)), name=f"static-{asset}")
    return app


def _redact(path: str) -> str:
    if path.startswith("/api/track/"):
        return "/api/track/<slug>"
    if path.startswith("/track/"):
        return "/track/<slug>"
    return path


def __getattr__(name: str) -> Any:
    """Lazy `app` so `uvicorn app.main:app` works without building an app on every import (tests use create_app)."""
    if name == "app":
        globals()["app"] = create_app()
        return globals()["app"]
    raise AttributeError(name)
