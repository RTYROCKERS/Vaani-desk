"""Emergency ambulance (ported from f-santosh, extended): request without login, desk dispatch, trip status,
on-call doctor assignment, public status page privacy, WhatsApp updates through the shared client, role access."""
import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.services.whatsapp import WhatsAppError, WhatsAppClient

from .conftest import auth, make_settings, walkin_token, wait_for

ADDRESS = "12 Lake Road, Civil Lines, Prayagraj 211001"


def request_case(client, headers=None, **body):
    payload = {"patient_name": "Ramesh Kumar", "phone": "9876543210", "pickup_address": ADDRESS, **body}
    r = client.post("/api/emergency/cases", json=payload, headers=headers or {})
    assert r.status_code == 200, r.text
    return r.json()


def case_id(client, desk, ref):
    cases = client.get("/api/emergency/cases", headers=desk).json()["cases"]
    return next(c["id"] for c in cases if c["case_ref"] == ref)


@pytest.fixture
def desk(client):
    return auth(client, "S0003")


def test_request_needs_no_login_and_desk_sees_newest_first(client, desk):
    first = request_case(client)
    second = request_case(client, patient_name="Sita Devi", phone="9876543211")
    assert first["slug"] != second["slug"] and first["status_url"].endswith(f"/emergency/case/{first['slug']}")
    assert first["dispatch_phone"] == "108"
    cases = client.get("/api/emergency/cases", headers=desk).json()["cases"]
    assert [c["case_ref"] for c in cases[:2]] == [second["case_ref"], first["case_ref"]]
    assert cases[0]["phone"] == "9876543211" and cases[0]["pickup_address"] == ADDRESS
    assert cases[0]["acknowledged_at"] is None  # loud alert until acknowledged
    cid = cases[0]["id"]
    assert client.post(f"/api/emergency/cases/{cid}/ack", headers=desk).json()["acknowledged_at"]


def test_dispatch_trip_room_doctor_resolve_releases_everything(client, desk):
    ref = request_case(client)["case_ref"]
    cid = case_id(client, desk, ref)
    res = client.get("/api/emergency/resources", headers=desk).json()
    assert [a["unit_code"] for a in res["ambulances"]][:2] == ["AMB-01", "AMB-02"]  # demo units
    assert [d["user_code"] for d in res["doctors"]] == ["D0002"]  # only on-call doctors

    c = client.post(f"/api/emergency/cases/{cid}/ambulance", json={"eta_minutes": 15}, headers=desk).json()
    assert (c["ambulance_code"], c["trip_status"], c["eta_minutes"]) == ("AMB-01", "DISPATCHED", 15)
    assert c["acknowledged_at"]  # acting on a case silences its alert
    again = client.post(f"/api/emergency/cases/{cid}/ambulance", headers=desk)
    assert again.status_code == 409 and again.json()["error"]["code"] == "ambulance_already_assigned"

    c = client.put(f"/api/emergency/cases/{cid}/trip", json={"trip_status": "ON_THE_WAY", "eta_minutes": 10},
                   headers=desk).json()
    assert (c["trip_status"], c["eta_minutes"]) == ("ON_THE_WAY", 10)
    c = client.put(f"/api/emergency/cases/{cid}/room", headers=desk).json()  # one tap: first free room
    assert c["room_code"] == "ER-1" and c["room_status"] == "PREPARING"
    c = client.put(f"/api/emergency/cases/{cid}/doctor", headers=desk).json()  # first free on-call doctor
    assert c["doctor_code"] == "D0002" and c["doctor_name"] == "Dr. Rao"

    closed = client.post(f"/api/emergency/cases/{cid}/resolve", headers=desk).json()
    assert closed["status"] == "RESOLVED"
    res = client.get("/api/emergency/resources", headers=desk).json()
    assert all(x["status"] == "AVAILABLE" for x in res["ambulances"] + res["rooms"] + res["doctors"])
    assert client.get("/api/emergency/cases", headers=desk).json()["cases"] == []
    assert client.post(f"/api/emergency/cases/{cid}/resolve", headers=desk).status_code == 409


def test_trip_status_moves_forward_only_and_needs_an_ambulance(client, desk):
    cid = case_id(client, desk, request_case(client)["case_ref"])
    r = client.put(f"/api/emergency/cases/{cid}/trip", json={"trip_status": "ON_THE_WAY"}, headers=desk)
    assert r.status_code == 409 and r.json()["error"]["code"] == "no_ambulance"
    client.post(f"/api/emergency/cases/{cid}/ambulance", headers=desk)
    for step in ("ON_THE_WAY", "ARRIVED_AT_PICKUP", "TRANSPORTING"):
        assert client.put(f"/api/emergency/cases/{cid}/trip", json={"trip_status": step},
                          headers=desk).json()["trip_status"] == step
    back = client.put(f"/api/emergency/cases/{cid}/trip", json={"trip_status": "ON_THE_WAY"}, headers=desk)
    assert back.status_code == 409 and back.json()["error"]["code"] == "trip_backwards"
    eta = client.put(f"/api/emergency/cases/{cid}/trip", json={"eta_minutes": 5}, headers=desk).json()
    assert (eta["trip_status"], eta["eta_minutes"]) == ("TRANSPORTING", 5)
    done = client.put(f"/api/emergency/cases/{cid}/trip", json={"trip_status": "AT_HOSPITAL"}, headers=desk).json()
    assert done["trip_status"] == "AT_HOSPITAL" and done["eta_minutes"] is None
    assert client.put(f"/api/emergency/cases/{cid}/trip", json={"trip_status": "FLYING"},
                      headers=desk).status_code == 422


def test_public_status_page_shows_progress_but_no_personal_data(client, desk):
    made = request_case(client)
    cid = case_id(client, desk, made["case_ref"])
    pub = client.get(f"/api/emergency/case/{made['slug']}").json()
    assert pub == {"case_ref": made["case_ref"], "status": "ACTIVE", "trip_status": None, "ambulance_code": None,
                   "eta_minutes": None, "room_ready": False, "room_status": None, "doctor_assigned": False,
                   "updated_at": pub["updated_at"], "dispatch_phone": "108"}
    client.post(f"/api/emergency/cases/{cid}/ambulance", json={"eta_minutes": 10}, headers=desk)
    client.put(f"/api/emergency/cases/{cid}/trip", json={"trip_status": "ON_THE_WAY"}, headers=desk)
    client.put(f"/api/emergency/cases/{cid}/room", json={"status": "RESERVED"}, headers=desk)
    client.put(f"/api/emergency/cases/{cid}/doctor", headers=desk)
    pub = client.get(f"/api/emergency/case/{made['slug']}").json()
    assert (pub["trip_status"], pub["ambulance_code"], pub["eta_minutes"]) == ("ON_THE_WAY", "AMB-01", 10)
    assert pub["room_ready"] is True and pub["doctor_assigned"] is True
    text = json.dumps(pub)
    for secret in ("Ramesh", "9876543210", "Lake Road", "Dr. Rao", "D0002", "ER-1"):
        assert secret not in text
    assert client.get("/api/emergency/case/doesnotexist").status_code == 404


def test_on_call_doctor_sees_assigned_case_on_console(client, desk):
    cid = case_id(client, desk, request_case(client)["case_ref"])
    rao, sharma = auth(client, "D0002"), auth(client, "D0001")
    r = client.put(f"/api/emergency/cases/{cid}/doctor", json={"doctor_user_id": 99999}, headers=desk)
    assert r.status_code == 404
    with client.app.state.hub.db.read() as conn:
        sharma_id = conn.execute("SELECT id FROM users WHERE user_code='D0001'").fetchone()[0]
    r = client.put(f"/api/emergency/cases/{cid}/doctor", json={"doctor_user_id": sharma_id}, headers=desk)
    assert r.status_code == 404 and r.json()["error"]["code"] == "doctor_not_on_call"
    client.post(f"/api/emergency/cases/{cid}/ambulance", json={"eta_minutes": 20}, headers=desk)
    client.put(f"/api/emergency/cases/{cid}/room", headers=desk)
    client.put(f"/api/emergency/cases/{cid}/doctor", headers=desk)
    mine = client.get("/api/doctor/me/emergencies", headers=rao).json()["cases"]
    assert len(mine) == 1 and mine[0]["room_code"] == "ER-1" and mine[0]["eta_minutes"] == 20
    assert mine[0]["pickup_address"] == ADDRESS
    assert client.get("/api/doctor/me/emergencies", headers=sharma).json()["cases"] == []
    # the only on-call doctor is busy now
    cid2 = case_id(client, desk, request_case(client, phone="9876543299")["case_ref"])
    r = client.put(f"/api/emergency/cases/{cid2}/doctor", headers=desk)
    assert r.status_code == 409 and r.json()["error"]["code"] == "no_doctor_available"


def test_case_linked_to_token_and_to_logged_in_patient(client, desk):
    tok = walkin_token(client, "bukhar hai", phone="9876500123", name="Token Patient")
    made = request_case(client, patient_name=None, phone=None, token_slug=tok["track_slug"])
    card = next(c for c in client.get("/api/emergency/cases", headers=desk).json()["cases"]
                if c["case_ref"] == made["case_ref"])
    assert card["patient_name"] == "Token Patient" and card["phone"] == "9876500123"
    patient = auth(client, "C0001")
    made = request_case(client, headers=patient, patient_name=None, phone=None)
    with client.app.state.hub.db.read() as conn:
        row = conn.execute("SELECT c.patient_name, c.phone, u.user_code FROM emergency_cases c "
                           "JOIN users u ON u.id = c.user_id WHERE case_ref=?", (made["case_ref"],)).fetchone()
    assert tuple(row) == ("Demo Patient", "9876500001", "C0001")


def test_create_validates_token_and_address(client):
    r = client.post("/api/emergency/cases", json={"patient_name": "X", "phone": "9876543210", "pickup_address": "x"})
    assert r.status_code == 422
    r = client.post("/api/emergency/cases", json={"patient_name": "X", "phone": "9876543210",
                                                  "pickup_address": ADDRESS, "token_slug": "abcdefgh"})
    assert r.status_code == 404
    r = client.post("/api/emergency/cases", json={"pickup_address": ADDRESS})
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_phone"


@pytest.mark.parametrize("code,expected", [(None, 401), ("S0001", 403), ("S0002", 403), ("D0002", 403),
                                           ("C0001", 403), ("S0003", 200), ("A0001", 200)])
def test_desk_role_access(client, code, expected):
    headers = auth(client, code) if code else {}
    assert client.get("/api/emergency/cases", headers=headers).status_code == expected
    assert client.get("/api/emergency/resources", headers=headers).status_code == expected


def test_setup_drawer_adds_resources(client, desk):
    assert client.post("/api/emergency/resources/ambulances", json={"unit_code": "amb-09"},
                       headers=desk).json()["unit_code"] == "AMB-09"
    dup = client.post("/api/emergency/resources/ambulances", json={"unit_code": "AMB-09"}, headers=desk)
    assert dup.status_code == 409
    assert client.post("/api/emergency/resources/rooms", json={"room_code": "ICU-4", "room_type": "ICU"},
                       headers=desk).json()["room_type"] == "ICU"


def test_whatsapp_not_configured_is_shown_not_an_error(client, desk):
    cid = case_id(client, desk, request_case(client)["case_ref"])
    wait_for(lambda: client.get("/api/emergency/cases", headers=desk).json()["cases"][0]["whatsapp_status"]
             == "NOT_CONFIGURED")
    assert client.post(f"/api/emergency/cases/{cid}/whatsapp/retry", headers=desk).json()["configured"] is False


class FakeWA:
    enabled = True

    def __init__(self, fail=False):
        self.fail, self.sent = fail, []

    async def send_otp(self, phone, code, **kw):
        return {"messages": [{"id": "wamid.otp"}]}

    async def send_emergency_update(self, phone, *, lines, link, hospital_name=""):
        if self.fail:
            raise WhatsAppError("simulated outage")
        self.sent.append({"phone": phone, "lines": lines, "link": link})
        return {"messages": [{"id": f"wamid.em{len(self.sent)}"}]}

    async def close(self):
        pass


@pytest.mark.parametrize("fail,status", [(False, "SENT"), (True, "FAILED")])
def test_whatsapp_updates_through_shared_client(tmp_path, fail, status):
    wa = FakeWA(fail=fail)
    with TestClient(create_app(make_settings(tmp_path), whatsapp=wa)) as c:
        desk = auth(c, "S0003")
        made = request_case(c)
        cid = case_id(c, desk, made["case_ref"])
        c.post(f"/api/emergency/cases/{cid}/ambulance", json={"eta_minutes": 10}, headers=desk)
        card = wait_for(lambda: next(x for x in c.get("/api/emergency/cases", headers=desk).json()["cases"]
                                     if x["id"] == cid and x["whatsapp_status"] != "QUEUED") or None)
        assert card["whatsapp_status"] == status
        if not fail:
            assert wa.sent[-1]["phone"] == "9876543210"
            assert wa.sent[-1]["link"].endswith(f"/emergency/case/{made['slug']}")
            assert wa.sent[-1]["lines"][:4] == [made["case_ref"], "Dispatched", "AMB-01", "10 min"]


def test_whatsapp_client_payloads_text_and_template():
    payloads: list[dict[str, Any]] = []

    class Capture(WhatsAppClient):
        async def _post_message(self, payload):
            payloads.append(payload)
            return {"messages": [{"id": "x"}]}

    import asyncio
    lines = ["EM-ABC123", "On The Way", "AMB-01", "10 min", "ER-1", "Yes", "https://h/emergency/case/s"]
    asyncio.run(Capture("t", "p").send_emergency_update("9876543210", lines=lines, link=lines[-1]))
    asyncio.run(Capture("t", "p", emergency_template="em_update").send_emergency_update("9876543210", lines=lines,
                                                                                         link=lines[-1]))
    assert payloads[0]["type"] == "text" and "EM-ABC123" in payloads[0]["text"]["body"]
    assert "108" in payloads[0]["text"]["body"] and payloads[0]["to"] == "919876543210"
    assert payloads[1]["template"]["name"] == "em_update"
    assert [p["text"] for p in payloads[1]["template"]["components"][0]["parameters"]] == lines


def test_ws_desk_channel_requires_emergency_desk(client):
    from starlette.websockets import WebSocketDisconnect
    clerk = auth(client, "S0001")["Authorization"][7:]
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"/ws/emergency?token={clerk}") as ws:
            ws.receive_text()
    desk_tok = auth(client, "S0003")["Authorization"][7:]
    with client.websocket_connect(f"/ws/emergency?token={desk_tok}") as ws:
        assert json.loads(ws.receive_text())["type"] == "hello"
        request_case(client)
        for _ in range(20):
            m = json.loads(ws.receive_text())
            if m["type"] == "emergency_case_update":
                assert m["severity"] == "EMERGENCY" and m["payload"]["case_id"]
                break
        else:
            raise AssertionError("no emergency_case_update")
