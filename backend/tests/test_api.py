"""Auth, CORS, WebSockets, health/readiness, error envelope, demo endpoints, outage, retention, TTS fallback."""
import json
from pathlib import Path

import pytest
from starlette.websockets import WebSocketDisconnect

from app import clock
from app.services import demo, retention_worker

from .conftest import ORIGIN, STAFF, FakeAI, auth, db_val, kiosk, walkin_token, wav_bytes

STAFF_GETS = ["/api/counter/queue", "/api/counter/lookup?phone=9876500000", "/api/doctor/MED/state",
              "/api/admin/metrics", "/api/demo/scenarios", "/api/counter/audio/1"]
STAFF_POSTS = ["/api/counter/confirm/1", "/api/counter/discard/1", "/api/counter/emergency/1/ack",
               "/api/counter/backfill", "/api/doctor/MED/call-next", "/api/doctor/MED/status",
               "/api/doctor/token/1/absent", "/api/doctor/token/1/recall", "/api/doctor/token/1/complete",
               "/api/doctor/token/1/refer", "/api/admin/retention/run", "/api/demo/reset",
               "/api/demo/inject/web_chest_pain", "/api/demo/outage", "/api/demo/mode"]


# --------------------------------------------------------------------------- auth (see test_accounts.py for more)


@pytest.mark.parametrize("path", STAFF_GETS)
def test_staff_get_requires_login(client, path):
    assert client.get(path).status_code == 401
    assert client.get(path, headers={"Authorization": "Bearer not-a-real-token"}).status_code == 401


@pytest.mark.parametrize("path", STAFF_POSTS)
def test_staff_post_requires_login(client, path):
    r = client.post(path, json={})
    assert r.status_code == 401 and r.json()["error"]["code"] == "unauthorized"


def test_old_pin_header_no_longer_works(client):
    assert client.get("/api/counter/queue", headers={"X-Staff-Pin": "4321"}).status_code == 401
    assert client.post("/api/auth/check", json={"pin": "4321"}).status_code in (404, 405)


def test_production_has_no_default_accounts_and_stays_locked(make_client):
    c = make_client(app_env="production", demo_mode=True)
    assert c.post("/api/auth/login", json={"login": "A0001", "password": "demo1234"}).status_code == 401
    assert c.get("/api/counter/queue").status_code == 401
    cfg = c.get("/api/config").json()
    assert cfg["demo_accounts"] is None and cfg["features"]["accounts"] == "no_admin"
    assert "demo_otp" not in c.post("/api/web/otp/request", json={"phone": "9876543210"}).json()


def test_production_first_admin_from_env(make_client):
    c = make_client(app_env="production", admin_initial_password="S3cure-pass!", admin_initial_phone="9876511111")
    r = c.post("/api/auth/login", json={"login": "A0001", "password": "S3cure-pass!"})
    assert r.status_code == 200 and r.json()["user"]["role"] == "ADMIN"
    assert c.get("/api/config").json()["features"]["accounts"] == "ready"
    assert c.post("/api/auth/login", json={"login": "D0001", "password": "demo1234"}).status_code == 401


def test_public_endpoints_need_no_login(client):
    for path in ("/healthz", "/readyz", "/api/config", "/api/opds", "/api/scripts", "/api/display/state",
                 "/api/display/announcements", "/api/events/recent"):
        assert client.get(path).status_code == 200, path


# --------------------------------------------------------------------------- CORS & headers


def test_cors_allows_configured_origin_only(client):
    pre = client.options("/api/counter/queue", headers={"Origin": ORIGIN, "Access-Control-Request-Method": "GET",
                                                         "Access-Control-Request-Headers": "Authorization"})
    assert pre.status_code == 200 and pre.headers["access-control-allow-origin"] == ORIGIN
    assert "authorization" in pre.headers["access-control-allow-headers"].lower()
    r = client.get("/api/config", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r.headers
    r = client.get("/api/config", headers={"Origin": ORIGIN})
    assert r.headers["access-control-allow-origin"] == ORIGIN


def test_security_headers_and_request_id(client):
    r = client.get("/api/config", headers={"X-Request-ID": "abc123"})
    assert r.headers["x-request-id"] == "abc123"
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["referrer-policy"] == "no-referrer"
    assert r.headers["cache-control"] == "no-store"


def test_error_envelope(client):
    r = client.get("/api/nope")
    assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"
    r = client.post("/api/kiosk/submit", json={"transcript": 5, "bogus": 1})
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error" and r.json()["error"]["details"]


# --------------------------------------------------------------------------- health


def test_healthz_and_readyz(client):
    assert client.get("/healthz").json() == {"status": "ok"}
    r = client.get("/readyz").json()
    assert r["status"] == "ready" and r["db"] == "ok" and r["ai"] == "disabled" and r["effective_ai"] == "fallback"
    assert client.app.state.hub.db.journal_mode() == "wal"


def test_readyz_reports_ai_ok(make_client):
    c = make_client(ai=FakeAI(), ai_base_url="http://ai.invalid:9000", demo_mode=False)
    r = c.get("/readyz", params={"strict": 1}).json()
    assert r["ai"] == "ok" and r["effective_ai"] == "live"


def test_readyz_fails_when_db_broken(client, tmp_path):
    hub = client.app.state.hub
    hub.db.path = Path("/proc/definitely/not/writable/hospital.db")
    assert client.get("/readyz").status_code == 503


def test_boots_with_zero_configuration(tmp_path, monkeypatch):
    """Default Settings (no env, no keys) must produce a working app."""
    from fastapi.testclient import TestClient

    from app.config import Settings
    from app.main import create_app
    monkeypatch.chdir(tmp_path)
    s = Settings(data_dir=tmp_path, retention_interval_s=0)
    assert s.admin_initial_password == "" and s.ai_base_url == "" and s.demo_mode is True
    with TestClient(create_app(s)) as c:
        assert c.get("/readyz").json()["status"] == "ready"
        assert kiosk(c, "bukhar hai")["status"] == "DRAFT"


# --------------------------------------------------------------------------- websockets


def test_ws_staff_role_requires_session(client):
    for path in ("/ws/counter", "/ws/counter?token=bogus", "/ws/monitor", "/ws/emergency", "/ws/doctor"):
        with pytest.raises(WebSocketDisconnect) as e:
            with client.websocket_connect(path) as ws:
                ws.receive_text()
        assert e.value.code == 4401, path
    # a patient token cannot open a staff channel; the counter clerk can open /ws/counter but not /ws/pharmacy
    patient = auth(client, "C0001")["Authorization"][7:]
    clerk = auth(client, "S0001")["Authorization"][7:]
    for path in (f"/ws/counter?token={patient}", f"/ws/pharmacy?token={clerk}"):
        with pytest.raises(WebSocketDisconnect) as e:
            with client.websocket_connect(path) as ws:
                ws.receive_text()
        assert e.value.code == 4401, path
    with client.websocket_connect(f"/ws/counter?token={clerk}") as ws:
        assert json.loads(ws.receive_text())["payload"]["user_code"] == "S0001"


def test_ws_token_as_first_message(client):
    clerk = auth(client, "S0001")["Authorization"][7:]
    with client.websocket_connect("/ws/counter") as ws:
        ws.send_text(json.dumps({"type": "auth", "token": clerk}))
        assert json.loads(ws.receive_text())["type"] == "hello"


def test_ws_rejects_foreign_origin_and_unknown_role(client):
    with pytest.raises(WebSocketDisconnect) as e:
        with client.websocket_connect("/ws/display", headers={"Origin": "https://evil.example"}) as ws:
            ws.receive_text()
    assert e.value.code == 4403
    with pytest.raises(WebSocketDisconnect) as e:
        with client.websocket_connect("/ws/hacker") as ws:
            ws.receive_text()
    assert e.value.code == 4404


def test_ws_events_flow_and_staff_payload_isolated(client):
    clerk = auth(client, "S0001")["Authorization"][7:]
    with client.websocket_connect(f"/ws/counter?token={clerk}", headers={"Origin": ORIGIN}) as counter, \
            client.websocket_connect("/ws/track") as monitor:  # public channel: never PII
        assert json.loads(counter.receive_text())["type"] == "hello"
        assert json.loads(monitor.receive_text())["type"] in ("hello", "client_presence")
        kiosk(client, "seene mein dard", phone="9876502000")

        def until(ws, type_):
            for _ in range(50):
                m = json.loads(ws.receive_text())
                if m["type"] == type_:
                    return m
            raise AssertionError(type_)
        c_alert = until(counter, "emergency_alert")
        assert c_alert["severity"] == "EMERGENCY" and c_alert["payload"]["phone"] == "9876502000"
        walkin_token(client, "bukhar hai", phone="9876502001")  # publishes queue_update to public channels
        m_update = until(monitor, "queue_update")
        assert "98765020" not in json.dumps(m_update)
        counter.send_text("ping")
        assert until(counter, "pong")


def test_ws_presence_counts(client):
    with client.websocket_connect("/ws/display"):
        with client.websocket_connect(f"/ws/monitor?token={STAFF['Authorization'][7:]}") as monitor:
            hello = json.loads(monitor.receive_text())
            assert hello["payload"]["presence"]["display"] == 1


# --------------------------------------------------------------------------- demo & outage


@pytest.mark.parametrize("scenario", [s["id"] for s in demo.load_scenarios()])
def test_demo_scenarios_run_real_pipeline(client, scenario):
    sc = next(s for s in demo.load_scenarios() if s["id"] == scenario)
    r = client.post(f"/api/demo/inject/{scenario}", headers=STAFF)
    assert r.status_code == 200, r.text
    last = r.json()["steps"][-1]["result"]
    for k, v in sc["expect"].items():
        if k == "suggested_opd":
            card = client.get("/api/counter/queue", headers=STAFF).json()["drafts"][-1]
            assert card["suggested_opd"] == v
        else:
            assert last.get(k) == v, (k, last)


def test_demo_reset_seeds_queues(client):
    kiosk(client, "bukhar")
    r = client.post("/api/demo/reset", headers=STAFF).json()
    assert r["ok"] and r["seeded_tokens"]
    boards = {b["opd_code"]: b for b in client.get("/api/display/state").json()["boards"]}
    assert boards["MED"]["now_serving"] is not None and boards["MED"]["up_next"]
    q = client.get("/api/counter/queue", headers=STAFF).json()
    assert len(q["drafts"]) == 1 and len(q["prebooked"]) == 1
    assert client.post("/api/demo/reset?seed=false", headers=STAFF).json()["ok"]
    assert client.get("/api/display/state").json()["boards"][0]["now_serving"] is None


def test_simulated_outage_blocks_intake_but_backfill_works(client):
    with client.websocket_connect("/ws/kiosk") as ws:
        json.loads(ws.receive_text())
        assert client.post("/api/demo/outage", json={"active": True}, headers=STAFF).json() == {"outage": True}
        msg = json.loads(ws.receive_text())
        while msg["type"] != "outage_toggle":
            msg = json.loads(ws.receive_text())
        assert msg["payload"]["outage"] is True
    r = client.post("/api/kiosk/submit", json={"transcript": "bukhar", "answers": {}})
    assert r.status_code == 503 and "PAPER TOKEN" in r.json()["error"]["message"]
    assert client.get("/api/config").json()["outage"] is True
    b = client.post("/api/counter/backfill", json={"opd_code": "MED", "patient_name": "P", "complaint": "bukhar"},
                    headers=STAFF)
    assert b.status_code == 200
    client.post("/api/demo/outage", json={"active": False}, headers=STAFF)
    assert client.post("/api/kiosk/submit", json={"transcript": "bukhar", "answers": {}}).status_code == 200


def test_mode_toggle(client):
    r = client.post("/api/demo/mode", json={"demo_mode": False}, headers=STAFF).json()
    assert r["demo_mode"] is False and r["effective_ai"] == "fallback"  # no AI configured => still fallback
    assert client.post("/api/demo/mode", headers=STAFF).json()["demo_mode"] is True


# --------------------------------------------------------------------------- retention


def test_audio_purged_after_30_days(client):
    hub = client.app.state.hub
    r = client.post("/api/kiosk/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "true"}).json()
    res = client.post("/api/kiosk/submit", json={"audio_ref": r["audio_ref"], "answers": {}}).json()
    audio_dir = hub.settings.resolved_audio_dir
    assert len(list(audio_dir.iterdir())) == 1
    clock.advance(days=29)
    assert retention_worker.run_once(hub)["audio_deleted"] == 0
    clock.advance(days=2)
    out = client.post("/api/admin/retention/run", headers=auth(client, "A0001")).json()  # 12 h session expired
    assert out["audio_deleted"] == 1 and list(audio_dir.iterdir()) == []
    assert db_val(hub, "SELECT audio_path FROM intakes WHERE ref_code=?", (res["ref_code"],)) is None
    assert client.get("/api/admin/metrics", headers=auth(client, "A0001")).json()["retention"]["audio_clips"] == 0


def test_orphan_transcriptions_purged_after_24h(client):
    hub = client.app.state.hub
    client.post("/api/kiosk/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "true"})
    clock.advance(hours=25)
    assert retention_worker.run_once(hub)["orphans_deleted"] >= 1
    assert db_val(hub, "SELECT COUNT(*) FROM audio_clips") == 0


def test_tokens_expire_at_end_of_day(client):
    hub = client.app.state.hub
    t = walkin_token(client)
    clock.set_fixed(clock.day_end())
    clock.advance(seconds=1)  # 00:00:00 next day
    retention_worker.run_once(hub)
    assert db_val(hub, "SELECT status FROM tokens WHERE id=?", (t["token_id"],)) == "EXPIRED"


# --------------------------------------------------------------------------- tts / qr / scripts


def test_tts_browser_fallback_and_live(make_client, client):
    r = client.post("/api/tts", json={"text": "टोकन नंबर 101"})
    assert r.status_code == 204 and r.headers["x-tts-fallback"] == "browser"
    c = make_client(ai=FakeAI(), ai_base_url="http://ai.invalid:9000", demo_mode=False)
    r = c.post("/api/tts", json={"text": "टोकन नंबर 101"})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/wav"


def test_qr_only_for_own_frontend(client):
    r = client.get("/api/qr", params={"path": "/kiosk.html"})
    assert r.status_code == 200 and r.text.startswith("<?xml")
    assert client.get("/api/qr", params={"path": "https://evil.example"}).status_code == 422


def test_scripts_and_config(client):
    s = client.get("/api/scripts").json()
    assert [q["id"] for q in s["questions"]] == ["category", "duration", "safety"]
    assert "red_flag_codes" not in json.dumps(s)
    cfg = client.get("/api/config").json()
    assert len(cfg["opds"]) == 5 and "108" in cfg["call_opening"] and "demo_accounts" in cfg


def test_display_and_ws_expose_boot_id_and_staff_headroom(client):
    hub = client.app.state.hub
    st = client.get("/api/display/state").json()
    assert st["boot_id"] == hub.runtime.boot_id and len(st["boot_id"]) == 12
    with client.websocket_connect("/ws/display", headers={"origin": ORIGIN}) as ws:
        hello = json.loads(ws.receive_text())
        assert hello["type"] == "hello" and hello["payload"]["boot_id"] == hub.runtime.boot_id
    # Staff / display headroom reserved when public trackers fill up
    from app.event_bus import MAX_CLIENTS, STAFF_RESERVE
    hub.bus.clients["track"] = {object() for _ in range(MAX_CLIENTS - STAFF_RESERVE)}
    assert not hub.bus.can_accept("track")
    assert hub.bus.can_accept("counter") and hub.bus.can_accept("display")
    hub.bus.clients["track"].clear()
    # Event rehydration restores persisted system_events after restart
    kiosk(client, "bukhar")
    hub.bus.recent.clear()
    hub.bus.hydrate_recent()
    assert len(hub.bus.recent) >= 1


def test_clean_frontend_routes_and_legacy_redirects(make_client, tmp_path):
    fdir = tmp_path / "frontend_dist"
    for rel in ("index.html", "kiosk.html", "call.html", "web.html", "counter.html", "doctor.html", "display.html",
                "admin.html", "track.html", "css/app.css", "js/config.js", "icons/icon.svg", "manifest.json", "sw.js"):
        f = fdir / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text("<!doctype html><div id=root></div>" if rel.endswith(".html") else "/* asset */")
    client = make_client(frontend_dir=fdir)
    assert client.get("/api/info").status_code == 200
    for route in ("/", "/kiosk", "/call", "/web", "/counter", "/doctor", "/display", "/admin", "/track/AbCdEfGh1234"):
        r = client.get(route)
        assert r.status_code == 200, route
        assert "text/html" in r.headers["content-type"]
        assert r.headers["x-frame-options"] == "SAMEORIGIN"
    for asset in ("/css/app.css", "/js/config.js", "/icons/icon.svg", "/manifest.json", "/sw.js"):
        assert client.get(asset).status_code == 200, asset
    # Legacy .html routes redirect cleanly while preserving query strings
    r = client.get("/doctor.html?opd=ORTHO", follow_redirects=False)
    assert r.status_code == 302 and r.headers["location"] == "/doctor?opd=ORTHO"
    r = client.get("/track.html?s=AbCdEfGh1234", follow_redirects=False)
    assert r.status_code == 302 and r.headers["location"] == "/track/AbCdEfGh1234"
    r = client.get("/index.html", follow_redirects=False)
    assert r.status_code == 302 and r.headers["location"] == "/"
