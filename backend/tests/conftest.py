import asyncio
import os
import time
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("APP_ENV", "test")

from app import clock  # noqa: E402
from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.services.ai_client import AIUnavailable  # noqa: E402

DEMO_PASSWORD = "demo1234"
# Authorization header of the demo ADMIN (A0001) for the most recently created test client. ADMIN passes every
# role check, so existing staff-flow tests keep using STAFF; role-specific tests use auth(client, "S0001").
STAFF: dict[str, str] = {}
ORIGIN = "https://rtyrockers.github.io"


class FakeAI:
    """Stand-in for the AI box. mode: 'ok' | 'slow' | 'down' | 'drop_symptom' | custom response."""

    def __init__(self, mode="ok", response=None, delay=0.0):
        self.enabled = True
        self.mode, self.response, self.delay = mode, response, delay
        self.calls = 0

    async def health(self, timeout):
        if self.mode == "down":
            raise AIUnavailable("down")
        return {"status": "ok", "stt": True, "tts": True, "llm": True}

    async def stt(self, audio, filename, content_type, timeout):
        if self.mode == "down":
            raise AIUnavailable("down")
        return {"text": self.response or "ghutne mein dard", "confidence": 0.6}

    async def tts(self, text, timeout):
        if self.mode == "down":
            raise AIUnavailable("down")
        return b"RIFF....WAVEfake"

    async def generate(self, prompt, timeout):
        self.calls += 1
        if self.mode == "down":
            raise AIUnavailable("down")
        if self.mode == "slow":
            await asyncio.sleep(self.delay or 30)
        return self.response or '{"chief_complaint": "Knee pain", "duration": "3 days", "key_details": [], "flags": []}'

    async def close(self):
        pass


def make_settings(tmp_path, **kw):
    base = dict(app_env="test", data_dir=tmp_path, password_scrypt_n=2 ** 8, session_hours_staff=24 * 90,
                retention_interval_s=0, log_json=False,
                log_level="WARNING", allowed_origins=f"{ORIGIN},http://localhost:8080",
                frontend_base_url="https://rtyrockers.github.io/Vaani-desk", demo_mode=True)
    base.update(kw)
    return Settings(**base)


@pytest.fixture(autouse=True)
def frozen_clock():
    clock.set_fixed(datetime(2026, 11, 27, 9, 30, 0))
    yield
    clock.set_fixed(None)


@pytest.fixture
def make_client(tmp_path):
    clients = []

    def _make(ai=None, sms=None, **kw):
        app = create_app(make_settings(tmp_path, **kw), ai=ai, sms=sms)
        c = TestClient(app)
        c.__enter__()
        clients.append(c)
        STAFF.clear()
        if app.state.hub.settings.demo_accounts_enabled:
            STAFF.update(auth(c, "A0001"))
        return c

    yield _make
    for c in clients:
        c.__exit__(None, None, None)


@pytest.fixture
def client(make_client):
    return make_client()


@pytest.fixture
def hub(client):
    return client.app.state.hub


def wait_for(fn, timeout=5.0, interval=0.02):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(interval)
    raise AssertionError("condition not met in time")


# ----------------------------------------------------------------------------- API helpers


def login(client, login_id, password=DEMO_PASSWORD):
    r = client.post("/api/auth/login", json={"login": login_id, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def auth(client, login_id, password=DEMO_PASSWORD):
    """Authorization header for a demo account (A0001, D0001 MED, D0002 ORTHO, S0001 counter, S0002 pharmacy,
    S0003 emergency, C0001 patient)."""
    return {"Authorization": f"Bearer {login(client, login_id, password)['token']}"}

def kiosk(client, transcript, age=40, name="Test Patient", answers=None, phone=None, **kw):
    body = {"transcript": transcript, "patient_name": name, "patient_age": age,
            "answers": answers if answers is not None else {"safety": "no"}, **kw}
    if phone:
        body["phone"] = phone
    r = client.post("/api/kiosk/submit", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def intake_id(client, ref_code):
    q = client.get("/api/counter/queue", headers=STAFF).json()
    for col in q.values():
        for card in col:
            if card["ref_code"] == ref_code:
                return card["id"]
    raise AssertionError(f"{ref_code} not in counter queue")


def confirm(client, ref_code, **body):
    r = client.post(f"/api/counter/confirm/{intake_id(client, ref_code)}", json=body, headers=STAFF)
    assert r.status_code == 200, r.text
    return r.json()


def walkin_token(client, transcript="bukhar hai", opd="MED", age=30, priority="NONE", **kw):
    res = kiosk(client, transcript, age=age, **kw)
    return confirm(client, res["ref_code"], final_opd=opd, priority_reason=priority)


def web_book(client, phone, complaint, age=40, name="Web Patient", answers=None):
    otp_res = client.post("/api/web/otp/request", json={"phone": phone})
    assert otp_res.status_code == 200, otp_res.text
    otp = otp_res.json().get("demo_otp") or "0000"
    return client.post("/api/web/submit", json={"phone": phone, "otp": otp, "patient_name": name,
                                                "patient_age": age, "complaint": complaint,
                                                "answers": answers or {}})


def wav_bytes():
    from app.services.demo import silent_wav
    return silent_wav()


def db_val(hub, sql, args=()):
    with hub.db.read() as conn:
        r = conn.execute(sql, args).fetchone()
        return r[0] if r else None
