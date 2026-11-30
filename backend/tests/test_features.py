"""GET /api/config `features`: zero-key runs show demo simulation everywhere and stay ready."""
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

from .conftest import STAFF, FakeAI

ENV_KEYS = ("APP_ENV", "DEMO_MODE", "AI_BASE_URL", "ADMIN_INITIAL_PASSWORD", "ALLOWED_ORIGINS", "FRONTEND_BASE_URL",
            "DEMO_OTP_VISIBLE")
EXPECTED_KEYS = {"stt", "tts", "llm", "sms_otp", "accounts", "telephony"}


@pytest.fixture
def zero_config_client(tmp_path, monkeypatch):
    """Exactly what `docker compose up` does with no .env: only DATA_DIR differs from the code defaults."""
    for k in ENV_KEYS:
        monkeypatch.delenv(k, raising=False)
    settings = Settings(data_dir=tmp_path, retention_interval_s=0, log_json=False, log_level="WARNING")
    assert settings.app_env == "development"
    with TestClient(create_app(settings)) as c:
        yield c


def test_zero_config_features_are_all_simulation(zero_config_client):
    cfg = zero_config_client.get("/api/config").json()
    f = cfg["features"]
    assert set(f) == EXPECTED_KEYS
    assert f == {"stt": "demo_simulation", "tts": "demo_simulation", "llm": "demo_simulation",
                 "sms_otp": "demo_simulation", "accounts": "demo_accounts", "telephony": "browser_simulator"}
    assert cfg["app_env"] == "development" and cfg["demo_mode"] is True and cfg["ai_configured"] is False
    assert {a["code"] for a in cfg["demo_accounts"]} >= {"A0001", "D0001", "D0002", "S0001", "S0002", "S0003", "C0001"}


def test_zero_config_app_is_ready_and_demo_logins_work(zero_config_client):
    c = zero_config_client
    assert c.get("/healthz").json() == {"status": "ok"}
    r = c.get("/readyz")
    assert r.status_code == 200 and r.json()["status"] == "ready" and r.json()["ai"] == "disabled"
    # staff screens always need a login; the demo accounts are seeded so the demo works out of the box
    assert c.get("/api/counter/queue").status_code == 401
    tok = c.post("/api/auth/login", json={"login": "S0001", "password": "demo1234"}).json()["token"]
    assert c.get("/api/counter/queue", headers={"Authorization": f"Bearer {tok}"}).status_code == 200
    # TTS falls back to browser speech, OTP is shown on screen
    assert c.post("/api/tts", json={"text": "Token ek sau saat"}).status_code == 204
    assert "demo_otp" in c.post("/api/web/otp/request", json={"phone": "9876543210"}).json()


def test_features_never_leak_endpoint_or_secret(make_client):
    c = make_client(ai=FakeAI(), ai_base_url="http://ai-private-host.internal:9000", demo_mode=False)
    body = c.get("/api/config").text
    assert "ai-private-host" not in body and "password_hash" not in body


def test_features_live_when_ai_configured_and_demo_off(make_client):
    f = make_client(ai=FakeAI(), ai_base_url="http://ai.internal:9000", demo_mode=False).get("/api/config").json()["features"]
    assert f["stt"] == f["tts"] == f["llm"] == "live"
    assert f["accounts"] == "demo_accounts"
    assert f["sms_otp"] == "demo_simulation" and f["telephony"] == "browser_simulator"


def test_features_not_configured_when_demo_off_without_ai(make_client):
    f = make_client(demo_mode=False, ai_base_url="").get("/api/config").json()["features"]
    assert f["stt"] == f["tts"] == f["llm"] == "not_configured"


def test_features_follow_runtime_mode_toggle(make_client):
    c = make_client(ai=FakeAI(), ai_base_url="http://ai.internal:9000", demo_mode=False)
    assert c.get("/api/config").json()["features"]["llm"] == "live"
    assert c.post("/api/demo/mode", json={"demo_mode": True}, headers=STAFF).json()["demo_mode"] is True
    assert c.get("/api/config").json()["features"]["llm"] == "demo_simulation"


def test_production_without_admin_reports_locked_and_fails_closed(make_client):
    c = make_client(app_env="production")
    f = c.get("/api/config").json()["features"]
    assert f["accounts"] == "no_admin" and f["sms_otp"] == "not_configured"
    assert c.get("/api/counter/queue").status_code == 401


class PartialAI(FakeAI):
    """AI box up, but the LLM model is not pulled yet (gateway /health reports llm: false)."""

    def __init__(self):
        super().__init__()
        self.health_calls = 0

    async def health(self, timeout):
        self.health_calls += 1
        return {"status": "degraded", "stt": True, "tts": True, "llm": False}


def test_features_unavailable_when_ai_box_down(make_client):
    """Production truthfulness: configured but unreachable AI box must not be reported as live."""
    c = make_client(ai=FakeAI("down"), ai_base_url="http://ai.internal:9000", demo_mode=False)
    f = c.get("/api/config").json()["features"]
    assert f["stt"] == f["tts"] == f["llm"] == "unavailable"
    r = c.get("/readyz")
    assert r.status_code == 200 and r.json()["ai"] == "unreachable"   # backend stays ready (fallbacks)


def test_features_per_engine_from_gateway_health_and_cached(make_client):
    ai = PartialAI()
    c = make_client(ai=ai, ai_base_url="http://ai.internal:9000", demo_mode=False)
    f = c.get("/api/config").json()["features"]
    assert (f["stt"], f["tts"], f["llm"]) == ("live", "live", "unavailable")
    calls = ai.health_calls
    c.get("/api/config")
    assert ai.health_calls == calls          # cached for AI_HEALTH_TTL_S
    c.get("/readyz")
    assert ai.health_calls == calls + 1      # readiness always probes fresh


def test_features_demo_mode_never_probes_ai(make_client):
    ai = PartialAI()
    c = make_client(ai=ai, ai_base_url="http://ai.internal:9000", demo_mode=True)
    assert c.get("/api/config").json()["features"]["llm"] == "demo_simulation"
    assert ai.health_calls == 0


def test_readyz_effective_ai_is_fallback_when_ai_box_down(make_client):
    r = make_client(ai=FakeAI("down"), ai_base_url="http://ai.internal:9000", demo_mode=False).get("/readyz").json()
    assert r["ai"] == "unreachable" and r["effective_ai"] == "fallback"
