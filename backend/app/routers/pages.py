"""Route-based frontend pages served directly by FastAPI (Option A: single-server clean URLs)."""
from __future__ import annotations

from pathlib import Path
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Request
from fastapi import Path as FPath
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse

from .deps import get_hub

router = APIRouter(include_in_schema=False)

PAGE_MAP: dict[str, str] = {
    "kiosk": "kiosk.html",
    "call": "call.html",
    "web": "web.html",
    "counter": "counter.html",
    "doctor": "doctor.html",
    "pharmacy": "pharmacy.html",
    "emergency": "emergency.html",
    "emergency-board": "emergency-board.html",
    "display": "display.html",
    "admin": "admin.html",
    "track": "track.html",
}


def _page(request: Request, filename: str) -> FileResponse:
    fdir: Path | None = get_hub(request).settings.resolved_frontend_dir
    if not fdir:
        raise HTTPException(404, detail="Frontend assets directory not found")
    path = (fdir / filename).resolve()
    if fdir.resolve() not in path.parents or not path.is_file():
        raise HTTPException(404, detail="Page not found")
    return FileResponse(path, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-cache"})


@router.get("/")
def home(request: Request):
    hub = get_hub(request)
    fdir = hub.settings.resolved_frontend_dir
    if fdir and (fdir / "index.html").is_file():
        return _page(request, "index.html")
    return JSONResponse({
        "service": "OPD Intake & Flow Hub API",
        "version": hub.settings.app_version,
        "frontend": hub.settings.frontend_base_url,
        "health": "/healthz",
        "ready": "/readyz",
    })


@router.get("/kiosk")
def kiosk_page(request: Request):
    return _page(request, "kiosk.html")


@router.get("/call")
def call_page(request: Request):
    return _page(request, "call.html")


@router.get("/web")
def web_page(request: Request):
    return _page(request, "web.html")


@router.get("/counter")
def counter_page(request: Request):
    return _page(request, "counter.html")


@router.get("/doctor")
def doctor_page(request: Request):
    return _page(request, "doctor.html")


@router.get("/pharmacy")
def pharmacy_page(request: Request):
    return _page(request, "pharmacy.html")


@router.get("/emergency")
def emergency_page(request: Request):
    return _page(request, "emergency.html")


@router.get("/emergency-board")
def emergency_board_page(request: Request):
    return _page(request, "emergency-board.html")


@router.get("/display")
def display_page(request: Request):
    return _page(request, "display.html")


@router.get("/admin")
def admin_page(request: Request):
    return _page(request, "admin.html")


@router.get("/track")
def track_query_page(request: Request):
    slug = (request.query_params.get("s") or "").strip()
    if slug:
        return RedirectResponse(url=f"/track/{slug}", status_code=302)
    return _page(request, "track.html")


@router.get("/track/{slug}")
def track_page(request: Request, slug: str = FPath(..., pattern=r"^[A-Za-z0-9_-]{8,32}$")):
    return _page(request, "track.html")


@router.get("/manifest.json")
def manifest(request: Request):
    fdir = get_hub(request).settings.resolved_frontend_dir
    if not fdir or not (fdir / "manifest.json").is_file():
        raise HTTPException(404, detail="manifest.json not found")
    return FileResponse(fdir / "manifest.json", media_type="application/manifest+json",
                        headers={"Cache-Control": "no-cache"})


@router.get("/sw.js")
def service_worker(request: Request):
    fdir = get_hub(request).settings.resolved_frontend_dir
    if not fdir or not (fdir / "sw.js").is_file():
        raise HTTPException(404, detail="sw.js not found")
    return FileResponse(fdir / "sw.js", media_type="application/javascript; charset=utf-8",
                        headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"})


@router.get("/index.html")
def legacy_index():
    return RedirectResponse(url="/", status_code=302)


@router.get("/{page}.html")
def legacy_html_redirect(request: Request, page: str = FPath(..., pattern=r"^(kiosk|call|web|counter|doctor|pharmacy|display|admin|track)$")):
    if page == "track":
        slug = (request.query_params.get("s") or "").strip()
        if slug:
            return RedirectResponse(url=f"/track/{slug}", status_code=302)
    qs = urlencode(list(request.query_params.multi_items()))
    target = f"/{page}" + (f"?{qs}" if qs else "")
    return RedirectResponse(url=target, status_code=302)
