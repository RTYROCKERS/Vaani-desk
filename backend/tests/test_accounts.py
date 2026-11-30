"""Accounts: register (SMS OTP), login, lockout, forgot-reset (SMS OTP), session expiry, logout, family, visits,
admin people management, and the role-access matrix (401 without token, 403 wrong role)."""
import pytest

from app import clock
from app.services import accounts

from .conftest import DEMO_PASSWORD, auth, login


def otp(client, phone, path="/api/auth/register/otp"):
    r = client.post(path, json={"phone": phone})
    assert r.status_code == 200, r.text
    return r.json()["demo_otp"]


def register(client, phone="9811122233", name="Asha Verma", password="secret66"):
    return client.post("/api/auth/register", json={"phone": phone, "otp": otp(client, phone), "name": name,
                                                   "password": password})


def bearer(tok):
    return {"Authorization": f"Bearer {tok}"}


# --------------------------------------------------------------------------- passwords & codes


def test_scrypt_hash_roundtrip_and_salted():
    h1, h2 = accounts.hash_password("pass1234", 2 ** 8), accounts.hash_password("pass1234", 2 ** 8)
    assert h1 != h2 and h1.startswith("scrypt$256$")
    assert accounts.verify_password("pass1234", h1) and not accounts.verify_password("pass1235", h1)
    assert not accounts.verify_password("x", "garbage")


def test_demo_accounts_seeded_with_codes(client):
    hub = client.app.state.hub
    with hub.db.read() as conn:
        rows = {r["user_code"]: dict(r) for r in conn.execute("SELECT * FROM users")}
    assert set(rows) >= {"A0001", "D0001", "D0002", "S0001", "S0002", "S0003", "C0001"}
    assert rows["D0002"]["opd_code"] == "ORTHO" and rows["D0002"]["on_call"] == 1
    assert rows["S0002"]["desks"] == '["PHARMACY"]'
    assert all(r["password_hash"].startswith("scrypt$") and DEMO_PASSWORD not in r["password_hash"]
               for r in rows.values())


# --------------------------------------------------------------------------- register / login


def test_register_creates_client_with_next_code(client):
    r = register(client)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["user_code"] == "C0002" and body["user"]["role"] == "CLIENT"
    assert body["user"]["family"] == [] and len(body["token"]) >= 40
    me = client.get("/api/auth/me", headers=bearer(body["token"])).json()
    assert me["name"] == "Asha Verma" and me["phone"] == "9811122233" and "password_hash" not in me
    # one account per phone (household)
    assert register(client).status_code == 409


def test_register_rejects_missing_or_bad_otp_and_short_password(client):
    phone = "9811122244"
    r = client.post("/api/auth/register", json={"phone": phone, "name": "X", "password": "secret66"})
    assert r.status_code == 422  # otp is required
    wrong = f"{(int(otp(client, phone)) + 1) % 10000:04d}"
    r = client.post("/api/auth/register", json={"phone": phone, "otp": wrong, "name": "X", "password": "secret66"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_otp"
    r = client.post("/api/auth/register", json={"phone": "9811122255", "otp": otp(client, "9811122255"),
                                                 "name": "X", "password": "abc"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "weak_password"
    # passwordless OTP login is not offered
    assert client.post("/api/auth/login/otp", json={"phone": phone, "otp": "1234"}).status_code in (404, 405)


def test_forgot_reset_changes_password_and_revokes_sessions(client):
    old = login(client, "C0001")["token"]
    code = otp(client, "9876500001", "/api/auth/forgot/otp")
    r = client.post("/api/auth/forgot/reset", json={"phone": "9876500001", "otp": code, "new_password": "brandnew7"})
    assert r.status_code == 200 and r.json()["accounts"] == ["C0001"]
    assert client.get("/api/auth/me", headers=bearer(old)).status_code == 401
    assert client.post("/api/auth/login", json={"login": "C0001", "password": DEMO_PASSWORD}).status_code == 401
    assert login(client, "C0001", "brandnew7")["user"]["user_code"] == "C0001"


def test_forgot_reset_needs_the_otp_and_follows_role_policy(client):
    h = auth(client, "A0001")
    client.patch("/api/admin/users/D0001", json={"phone": "9811177777"}, headers=h)
    r = client.post("/api/auth/forgot/reset", json={"phone": "9811177777", "otp": "0000", "new_password": "longer-pass"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_otp"  # no OTP requested yet
    code = otp(client, "9811177777", "/api/auth/forgot/otp")
    r = client.post("/api/auth/forgot/reset", json={"phone": "9811177777", "otp": code, "new_password": "short"})
    assert r.status_code == 422  # doctors need 8+
    code = otp(client, "9811177777", "/api/auth/forgot/otp")
    r = client.post("/api/auth/forgot/reset", json={"phone": "9811177777", "otp": code, "new_password": "longer-pass"})
    assert r.status_code == 200 and r.json()["accounts"] == ["D0001"]
    assert login(client, "D0001", "longer-pass")


def test_login_with_code_or_phone(client):
    assert login(client, "d0002")["user"]["opd_code"] == "ORTHO"          # code is case-insensitive
    assert login(client, "9876500001")["user"]["user_code"] == "C0001"    # patients may use their phone
    r = client.post("/api/auth/login", json={"login": "D0001", "password": "nope-nope"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "invalid_login"
    r = client.post("/api/auth/login", json={"login": "Z9999", "password": "whatever"})
    assert r.status_code == 401


def test_staff_password_policy_min_8(client):
    h = auth(client, "A0001")
    r = client.post("/api/admin/users", json={"role": "STAFF", "name": "New Clerk", "password": "short1",
                                              "desks": ["COUNTER"]}, headers=h)
    assert r.status_code == 422 and r.json()["error"]["code"] == "weak_password"


def test_lockout_after_five_failures_for_15_minutes(client):
    for _ in range(5):
        assert client.post("/api/auth/login", json={"login": "S0001", "password": "wrong-pass"}).status_code == 401
    r = client.post("/api/auth/login", json={"login": "S0001", "password": DEMO_PASSWORD})
    assert r.status_code == 423 and r.json()["error"]["code"] == "account_locked"
    clock.advance(minutes=16)
    assert client.post("/api/auth/login", json={"login": "S0001", "password": DEMO_PASSWORD}).status_code == 200


def test_login_rate_limited_per_ip_and_login(client):
    for _ in range(10):
        client.post("/api/auth/login", json={"login": "D0001", "password": "x"})
    r = client.post("/api/auth/login", json={"login": "D0001", "password": DEMO_PASSWORD})
    assert r.status_code == 429
    assert client.post("/api/auth/login", json={"login": "D0002", "password": DEMO_PASSWORD}).status_code == 200


def test_session_expiry_staff_12h_client_30d(make_client):
    client = make_client(session_hours_staff=12)
    staff, patient = login(client, "S0001")["token"], login(client, "C0001")["token"]
    clock.advance(hours=11)
    assert client.get("/api/auth/me", headers=bearer(staff)).status_code == 200
    clock.advance(hours=2)
    assert client.get("/api/auth/me", headers=bearer(staff)).status_code == 401
    assert client.get("/api/auth/me", headers=bearer(patient)).status_code == 200
    clock.advance(days=30)
    assert client.get("/api/auth/me", headers=bearer(patient)).status_code == 401


def test_logout_revokes_token_and_only_hash_is_stored(client):
    tok = login(client, "D0001")["token"]
    hub = client.app.state.hub
    with hub.db.read() as conn:
        stored = [r[0] for r in conn.execute("SELECT token_hash FROM sessions")]
    assert tok not in stored and all(len(h) == 64 for h in stored)
    assert client.post("/api/auth/logout", headers=bearer(tok)).json() == {"ok": True}
    assert client.get("/api/auth/me", headers=bearer(tok)).status_code == 401
    assert client.get("/api/doctor/MED/state", headers=bearer(tok)).status_code == 401


# --------------------------------------------------------------------------- admin: people


def test_admin_creates_and_edits_people(client):
    h = auth(client, "A0001")
    r = client.post("/api/admin/users", json={"role": "DOCTOR", "name": "Dr. Iyer", "password": "doctor-pass",
                                              "opd_code": "ENT", "on_call": True}, headers=h)
    assert r.status_code == 200 and r.json()["user_code"] == "D0003" and r.json()["on_call"] is True
    r = client.post("/api/admin/users", json={"role": "STAFF", "name": "Clerk 2", "password": "clerk-pass",
                                              "desks": []}, headers=h)
    assert r.status_code == 422 and r.json()["error"]["code"] == "desk_required"
    r = client.post("/api/admin/users", json={"role": "DOCTOR", "name": "Dr. X", "password": "doctor-pass"}, headers=h)
    assert r.json()["error"]["code"] == "department_required"
    tok = login(client, "D0003", "doctor-pass")["token"]
    assert client.get("/api/doctor/ENT/state", headers=bearer(tok)).status_code == 200
    r = client.patch("/api/admin/users/D0003", json={"opd_code": "GYN", "on_call": False}, headers=h).json()
    assert r["opd_code"] == "GYN" and r["on_call"] is False
    r = client.patch("/api/admin/users/S0001", json={"desks": ["COUNTER", "PHARMACY"]}, headers=h).json()
    assert r["desks"] == ["COUNTER", "PHARMACY"]
    # deactivate signs the person out everywhere
    assert client.patch("/api/admin/users/D0003", json={"active": False}, headers=h).json()["active"] is False
    assert client.get("/api/auth/me", headers=bearer(tok)).status_code == 401
    assert client.post("/api/auth/login", json={"login": "D0003", "password": "doctor-pass"}).status_code == 401
    # admin password reset
    client.patch("/api/admin/users/S0002", json={"password": "fresh-pass1"}, headers=h)
    assert login(client, "S0002", "fresh-pass1")
    users = client.get("/api/admin/users?role=STAFF", headers=h).json()
    assert {u["user_code"] for u in users} == {"S0001", "S0002", "S0003"}
    assert all("password_hash" not in u for u in users)
    r = client.patch("/api/admin/users/A0001", json={"active": False}, headers=h)
    assert r.status_code == 409


def test_only_admin_manages_people(client):
    for code in ("D0001", "S0001", "C0001"):
        h = auth(client, code)
        assert client.get("/api/admin/users", headers=h).status_code == 403
        assert client.post("/api/admin/users", json={"role": "ADMIN", "name": "Evil", "password": "evil-pass"},
                           headers=h).status_code == 403


# --------------------------------------------------------------------------- family & visits


def test_family_and_visits_linked_to_household(client):
    h = auth(client, "C0001")
    m = client.post("/api/me/family", json={"name": "Ravi (son)", "age": 9, "gender": "M"}, headers=h).json()
    assert client.get("/api/me/family", headers=h).json() == [m]
    assert client.get("/api/auth/me", headers=h).json()["family"] == [m]
    # logged-in patient books on /web without a fresh OTP (phone verified at registration)
    r = client.post("/api/web/submit", headers=h, json={"phone": "9876500001", "patient_name": "Ravi (son)",
                                                         "patient_age": 9, "complaint": "kaan me dard hai"})
    assert r.status_code == 200 and r.json()["booked"], r.text
    visits = client.get("/api/me/visits", headers=h).json()
    assert len(visits) == 1 and visits[0]["ref_code"] == r.json()["ref_code"]
    assert visits[0]["track_slug"] == r.json()["track_slug"] and visits[0]["stage"] == "PRE_BOOKED"
    assert set(visits[0]) == {"ref_code", "patient_name", "opd_code", "service_date", "stage", "token_number",
                              "track_slug"}  # no complaint / medical history
    # another household sees nothing
    other = bearer(register(client).json()["token"])
    assert client.get("/api/me/visits", headers=other).json() == []
    assert client.delete(f"/api/me/family/{m['id']}", headers=other).status_code == 404
    assert client.delete(f"/api/me/family/{m['id']}", headers=h).json() == {"ok": True}


def test_anonymous_web_booking_needs_the_sms_otp(client):
    r = client.post("/api/web/submit", json={"phone": "9811100001", "patient_name": "A", "patient_age": 30,
                                             "complaint": "kaan me dard hai"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_otp"


# --------------------------------------------------------------------------- role-access matrix

ENDPOINTS = {
    "counter": ("GET", "/api/counter/queue"),
    "pharmacy": ("GET", "/api/pharmacy/lookup?token_number=999"),
    "doctor_med": ("GET", "/api/doctor/MED/state"),
    "doctor_ortho": ("GET", "/api/doctor/ORTHO/state"),
    "admin_metrics": ("GET", "/api/admin/metrics"),
    "admin_users": ("GET", "/api/admin/users"),
    "demo": ("GET", "/api/demo/scenarios"),
    "family": ("GET", "/api/me/family"),
}
# allowed[endpoint] = roles that get through the auth layer (ADMIN passes everything except the household)
ALLOWED = {
    "counter": {"A0001", "S0001"},
    "pharmacy": {"A0001", "S0002"},
    "doctor_med": {"A0001", "D0001"},
    "doctor_ortho": {"A0001", "D0002"},
    "admin_metrics": {"A0001"},
    "admin_users": {"A0001"},
    "demo": {"A0001"},
    "family": {"C0001"},
}
CODES = ("A0001", "D0001", "D0002", "S0001", "S0002", "S0003", "C0001")


@pytest.mark.parametrize("name", list(ENDPOINTS))
def test_role_matrix(client, name):
    method, path = ENDPOINTS[name]
    assert client.request(method, path).status_code == 401
    for code in CODES:
        status = client.request(method, path, headers=auth(client, code)).status_code
        if code in ALLOWED[name]:
            assert status not in (401, 403), (name, code, status)
        else:
            assert status == 403, (name, code, status)


def test_doctor_cannot_act_on_other_departments_token(client):
    from .conftest import STAFF, walkin_token
    tok = walkin_token(client, "bukhar hai", opd="MED")
    ortho = auth(client, "D0002")
    assert client.post(f"/api/doctor/token/{tok['token_id']}/absent", headers=ortho).status_code == 403
    assert client.post(f"/api/doctor/token/{tok['token_id']}/absent", headers=auth(client, "D0001")).status_code == 200
    assert STAFF  # admin header still set for the shared helpers


# --------------------------------------------------------------------------- doctor / staff self-registration


def staff_body(**kw):
    body = {"role": "DOCTOR", "name": "Dr New", "password": "doctorpass1", "opd_code": "ENT", "room_number": "31",
            "admin_login": "A0001", "admin_password": DEMO_PASSWORD}
    return {**body, **kw}


def test_doctor_registers_with_admin_approval_and_lands_on_own_opd(client):
    r = client.post("/api/auth/register/staff", json=staff_body())
    assert r.status_code == 200, r.text
    u = r.json()["user"]
    assert u["role"] == "DOCTOR" and u["opd_code"] == "ENT" and u["user_code"].startswith("D")
    assert u["room_number"] == "31"
    tok = bearer(r.json()["token"])
    assert client.get("/api/doctor/ENT/state", headers=tok).status_code == 200
    assert client.get("/api/doctor/MED/state", headers=tok).status_code == 403
    # the doctor's own login works afterwards
    assert login(client, u["user_code"], "doctorpass1")["user"]["role"] == "DOCTOR"


def test_staff_registers_with_desks(client):
    r = client.post("/api/auth/register/staff", json=staff_body(role="STAFF", name="New Clerk", opd_code=None,
                                                                room_number=None, desks=["COUNTER"]))
    assert r.status_code == 200, r.text
    u = r.json()["user"]
    assert u["role"] == "STAFF" and u["desks"] == ["COUNTER"] and u["user_code"].startswith("S")
    assert client.get("/api/counter/queue", headers=bearer(r.json()["token"])).status_code == 200
    r = client.post("/api/auth/register/staff", json=staff_body(role="STAFF", opd_code=None, desks=[]))
    assert r.status_code == 422 and r.json()["error"]["code"] == "desk_required"


def test_staff_registration_refused_without_a_valid_admin(client):
    for creds in ({"admin_password": "wrong-pass"}, {"admin_login": "D0001"}, {"admin_login": "S0001"},
                  {"admin_login": "Z9999"}):
        r = client.post("/api/auth/register/staff", json=staff_body(**creds))
        assert r.status_code == 403 and r.json()["error"]["code"] == "admin_approval_failed", (creds, r.text)
    # only patients may be created without approval; admins can't be self-registered at all
    assert client.post("/api/auth/register/staff", json=staff_body(role="ADMIN")).status_code == 422
    assert client.post("/api/auth/register/staff", json=staff_body(role="CLIENT")).status_code == 422
    r = client.post("/api/auth/register/staff", json={k: v for k, v in staff_body().items() if k != "admin_password"})
    assert r.status_code == 422
    # staff passwords need 8+ characters
    r = client.post("/api/auth/register/staff", json=staff_body(password="short1"))
    assert r.status_code == 422 and r.json()["error"]["code"] == "weak_password"


def test_guessing_the_admin_password_locks_the_admin_account(client):
    for _ in range(5):
        client.post("/api/auth/register/staff", json=staff_body(admin_password="guess-1234"))
    r = client.post("/api/auth/register/staff", json=staff_body())
    assert r.status_code == 423 and r.json()["error"]["code"] == "account_locked"
    clock.advance(minutes=16)
    assert client.post("/api/auth/register/staff", json=staff_body()).status_code == 200
