"""Demo traffic (bots): fills the site for a demo while real users always go first and never get stuck."""
import pytest

from app import clock
from app.services import traffic

from .conftest import STAFF, auth, confirm, kiosk


@pytest.fixture
def traffic_on(client, hub):
    r = client.post("/api/demo/traffic/start", headers=STAFF)
    assert r.status_code == 200, r.text
    hub.traffic_task.cancel()  # tests drive the ticks themselves (deterministic)
    return r.json()


def run(hub, ticks=1, seconds=4):
    out = None
    for _ in range(ticks):
        clock.advance(seconds=seconds)
        out = traffic.tick(hub)
    return out


def rows(hub, sql, *args):
    with hub.db.read() as conn:
        return [dict(r) for r in conn.execute(sql, args).fetchall()]


def test_admin_only_and_roster(client, traffic_on):
    assert client.post("/api/demo/traffic/start").status_code == 401
    assert client.post("/api/demo/traffic/start", headers=auth(client, "S0001")).status_code == 403
    assert traffic_on["running"] is True
    assert traffic_on["bot_doctors"] == 15 and traffic_on["bot_staff"] == 6
    people = client.get("/api/admin/users", headers=STAFF).json()
    bots = [u for u in people if u["is_bot"]]
    assert len(bots) == 21 and all(not u["phone"] for u in bots)
    # nobody can log in as a bot (random passwords)
    assert client.post("/api/auth/login", json={"login": bots[0]["user_code"], "password": "demo1234"}).status_code == 401
    # cabins are unique per department
    rooms = {(u["opd_code"], u["room_number"]) for u in bots if u["role"] == "DOCTOR"}
    assert len(rooms) == 15


def test_bots_flow_through_counter_doctors_and_pharmacy(hub, traffic_on):
    run(hub, ticks=120)  # ~8 simulated minutes
    tokens = rows(hub, "SELECT t.status, t.is_bot, u.is_bot doc_bot FROM tokens t JOIN users u ON u.id=t.doctor_user_id")
    assert tokens and all(t["is_bot"] for t in tokens)
    assert all(t["doc_bot"] for t in tokens)  # bot patients only ever go to bot doctors
    statuses = {t["status"] for t in tokens}
    assert {"WAITING", "CALLING", "COMPLETED"} <= statuses
    assert rows(hub, "SELECT 1 FROM pharmacy_orders WHERE status='SUPPLIED'")
    # caps keep it light: at most 4 waiting bot patients per bot doctor
    for opd in ("MED", "ORTHO", "ENT", "GYN", "PAED"):
        waiting = rows(hub, "SELECT COUNT(*) n FROM tokens WHERE is_bot=1 AND status='WAITING' AND opd_code=?", opd)
        assert waiting[0]["n"] <= 3 * traffic.BOT_WAITING_PER_DOCTOR + 3
    # bot patients have no phone, so nothing is ever texted
    assert not rows(hub, "SELECT 1 FROM intakes WHERE is_bot=1 AND phone IS NOT NULL")


def test_real_patient_goes_first_on_a_bot_doctor(client, hub, traffic_on):
    client.post("/api/doctor/ORTHO/status", json={"status": "ON_BREAK"}, headers=auth(client, "D0002"))
    run(hub, ticks=60)  # bot queues fill up
    res = kiosk(client, "ghutne mein dard", name="Real Knee Patient")
    tok = confirm(client, res["ref_code"], final_opd="ORTHO")
    doc = rows(hub, "SELECT is_bot FROM users WHERE id=?", tok["doctor_id"])[0]
    assert doc["is_bot"] == 1  # no human ORTHO doctor on duty → a bot doctor serves the real patient
    assert rows(hub, "SELECT COUNT(*) n FROM tokens WHERE is_bot=1 AND status='WAITING' AND doctor_user_id=?",
                tok["doctor_id"])[0]["n"] > 0
    track = client.get(f"/api/track/{tok['track_slug']}").json()
    assert track["patients_ahead"] == 0  # bot patients never count as "ahead" of a real one
    run(hub, ticks=30)
    t = rows(hub, "SELECT status FROM tokens WHERE id=?", tok["token_id"])[0]
    assert t["status"] in ("CALLING", "COMPLETED")  # called before any waiting bot


def test_real_patients_prefer_human_doctors_and_bots_never_reach_them(client, hub, traffic_on):
    run(hub, ticks=40)
    res = kiosk(client, "bukhar hai", name="Real Fever Patient")
    tok = confirm(client, res["ref_code"], final_opd="MED")
    assert rows(hub, "SELECT is_bot FROM users WHERE id=?", tok["doctor_id"])[0]["is_bot"] == 0
    assert not rows(hub, "SELECT 1 FROM tokens t JOIN users u ON u.id=t.doctor_user_id WHERE t.is_bot=1 AND u.is_bot=0")


def test_unhandled_real_intake_is_confirmed_by_the_bot_counter(client, hub, traffic_on):
    res = kiosk(client, "kaan me dard hai", name="Real Ear Patient")
    out = run(hub, ticks=1, seconds=5)
    iid = rows(hub, "SELECT id FROM intakes WHERE ref_code=?", res["ref_code"])[0]["id"]
    assert iid not in out["real_to_confirm"]  # a human clerk gets the first 45 s
    out = run(hub, ticks=1, seconds=traffic.REAL_COUNTER_GRACE_S)
    assert iid in out["real_to_confirm"]
    client.portal.call(traffic._publish, hub, out, {})
    assert rows(hub, "SELECT status FROM intakes WHERE id=?", iid)[0]["status"] == "CONFIRMED"


def test_bots_never_touch_real_emergencies_and_leave_an_ambulance(client, hub, traffic_on):
    real = client.post("/api/emergency/cases", json={"patient_name": "Real Caller", "phone": "9876543299",
                                                     "pickup_address": "12 Civil Lines, Prayagraj"}).json()
    run(hub, ticks=400)
    case = rows(hub, "SELECT * FROM emergency_cases WHERE case_ref=?", real["case_ref"])[0]
    assert case["acknowledged_at"] is None and case["ambulance_id"] is None and case["is_bot"] == 0
    bot_cases = rows(hub, "SELECT * FROM emergency_cases WHERE is_bot=1")
    assert bot_cases, "expected at least one bot ambulance case in ~27 simulated minutes"
    assert rows(hub, "SELECT COUNT(*) n FROM emergency_ambulances WHERE status='AVAILABLE'")[0]["n"] >= 1
    # the real desk's on-call list never offers a bot doctor
    desk = client.get("/api/emergency/resources", headers=STAFF).json()
    bot_ids = {u["id"] for u in rows(hub, "SELECT id FROM users WHERE is_bot=1")}
    assert not {d["id"] for d in desk["doctors"]} & bot_ids


def test_stop_moves_real_patients_off_bot_doctors_and_clear_removes_everything(client, hub, traffic_on):
    client.post("/api/doctor/ENT/status", json={"status": "ON_BREAK"}, headers=auth(client, "D0001"))
    run(hub, ticks=30)
    res = kiosk(client, "kaan me dard hai", name="Real Ear Patient 2")
    tok = confirm(client, res["ref_code"], final_opd="ENT")
    assert rows(hub, "SELECT is_bot FROM users WHERE id=?", tok["doctor_id"])[0]["is_bot"] == 1
    stopped = client.post("/api/demo/traffic/stop", headers=STAFF).json()
    assert stopped["running"] is False
    t = rows(hub, "SELECT doctor_user_id FROM tokens WHERE id=?", tok["token_id"])[0]
    assert t["doctor_user_id"] is None or not rows(hub, "SELECT is_bot FROM users WHERE id=?", t["doctor_user_id"])[0]["is_bot"]
    assert traffic.tick(hub)["opds"] == set()  # nothing moves while stopped
    # new real patients no longer go to (idle) bot doctors
    res = kiosk(client, "kaan me dard hai", name="Real Ear Patient 3")
    tok3 = confirm(client, res["ref_code"], final_opd="ENT")
    assert tok3["doctor_id"] is None or not rows(hub, "SELECT is_bot FROM users WHERE id=?", tok3["doctor_id"])[0]["is_bot"]

    cleared = client.post("/api/demo/traffic/clear", headers=STAFF).json()
    assert cleared["bot_doctors"] == 0 and cleared["bot_staff"] == 0 and cleared["bot_patients_today"] == 0
    for table in ("users", "intakes", "tokens", "emergency_cases"):
        assert not rows(hub, f"SELECT 1 FROM {table} WHERE is_bot=1"), table
    assert rows(hub, "SELECT 1 FROM tokens WHERE id=?", tok["token_id"])  # real data stays
    # it can be started again afterwards
    again = client.post("/api/demo/traffic/start", headers=STAFF).json()
    hub.traffic_task.cancel()
    assert again["bot_doctors"] == 15
