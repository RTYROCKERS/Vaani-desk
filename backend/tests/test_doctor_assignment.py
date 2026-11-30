from tests.conftest import STAFF, auth, intake_id, kiosk


def add_doctor(client, *, name, opd="ORTHO", room="22"):
    return client.post("/api/admin/users", headers=STAFF, json={
        "role": "DOCTOR", "name": name, "password": "doctorpass1", "opd_code": opd,
        "room_number": room, "duty_status": "IN_OPD",
    })


def test_problem_routes_to_balanced_doctor_and_tracker_includes_cabin(client):
    created = add_doctor(client, name="Dr Second Ortho")
    assert created.status_code == 200, created.text
    second = created.json()
    assert second["room_number"] == "22"

    issued = []
    for i in range(3):
        intake = kiosk(client, "ghutne mein dard", name=f"Knee Patient {i}")
        confirmed = client.post(f"/api/counter/confirm/{intake_id(client, intake['ref_code'])}", headers=STAFF, json={"priority_reason": "NONE"})
        assert confirmed.status_code == 200, confirmed.text
        issued.append(confirmed.json())

    assert all(t["opd_code"] == "ORTHO" for t in issued)
    assert {t["doctor_name"] for t in issued} == {"Dr. Rao", "Dr Second Ortho"}
    assert {t["room_number"] for t in issued} == {"12", "22"}
    assert abs(sum(t["doctor_id"] == second["id"] for t in issued) -
               sum(t["doctor_name"] == "Dr. Rao" for t in issued)) <= 1

    tracked = client.get(f"/api/track/{issued[0]['track_slug']}")
    assert tracked.status_code == 200
    assert tracked.json()["doctor_name"] == issued[0]["doctor_name"]
    assert tracked.json()["room_number"] == issued[0]["room_number"]


def test_room_must_be_unique_per_profession_and_completion_reduces_cabin_queue(client):
    duplicate = add_doctor(client, name="Duplicate cabin", room="12")
    assert duplicate.status_code == 409

    assert add_doctor(client, name="Dr Second Ortho").status_code == 200
    intake = kiosk(client, "ghutne mein dard", name="Queue Patient")
    confirmed = client.post(f"/api/counter/confirm/{intake_id(client, intake['ref_code'])}", headers=STAFF,
                            json={"priority_reason": "NONE"}).json()
    assigned = client.get("/api/admin/users", headers=STAFF).json()
    doctor_code = next(u["user_code"] for u in assigned if u["id"] == confirmed["doctor_id"])
    doctor_headers = auth(client, doctor_code)

    before = client.get("/api/counter/cabin-queues", headers=STAFF).json()
    row = next(x for x in before if x["doctor_id"] == confirmed["doctor_id"])
    assert row["queue_count"] == 1
    called = client.post("/api/doctor/ORTHO/call-next", headers=doctor_headers).json()["called"]
    assert called and called["token_id"] == confirmed["token_id"]
    completed = client.post(f"/api/doctor/token/{confirmed['token_id']}/complete", headers=doctor_headers)
    assert completed.status_code == 200, completed.text
    after = client.get("/api/counter/cabin-queues", headers=STAFF).json()
    row = next(x for x in after if x["doctor_id"] == confirmed["doctor_id"])
    assert row["queue_count"] == 0


def test_general_or_unmatched_problem_falls_back_to_general_medicine(client):
    intake = kiosk(client, "I feel unwell", name="General Problem")
    confirmed = client.post(f"/api/counter/confirm/{intake_id(client, intake['ref_code'])}", headers=STAFF,
                            json={"priority_reason": "NONE"})
    assert confirmed.status_code == 200, confirmed.text
    result = confirmed.json()
    assert result["opd_code"] == "MED"
    assert result["room_number"] == "11"
    assert result["doctor_name"] == "Dr. Sharma"


def test_admin_cabin_picker_shows_and_acts_on_one_doctors_cabin(client):
    second = add_doctor(client, name="Dr Second Ortho").json()
    issued = []
    for i in range(4):
        intake = kiosk(client, "ghutne mein dard", name=f"Cabin Patient {i}")
        issued.append(client.post(f"/api/counter/confirm/{intake_id(client, intake['ref_code'])}", headers=STAFF,
                                  json={"priority_reason": "NONE"}).json())
    cabins = client.get("/api/doctor/ORTHO/cabins", headers=STAFF).json()
    assert [c["room_number"] for c in cabins] == ["12", "22"]
    assert sum(c["queue_count"] for c in cabins) == 4 and all(c["queue_count"] == 2 for c in cabins)  # balanced
    mine = {t["token_id"] for t in issued if t["doctor_id"] == second["id"]}
    # one cabin: only that doctor's patients
    st = client.get(f"/api/doctor/ORTHO/state?cabin={second['id']}", headers=STAFF).json()
    assert {w["token_id"] for w in st["waiting"]} == mine
    assert st["opd"]["room_number"] == "22" and st["opd"]["doctor_name"] == "Dr Second Ortho"
    # whole department without ?cabin=
    assert len(client.get("/api/doctor/ORTHO/state", headers=STAFF).json()["waiting"]) == 4
    # Call Next for that cabin calls that doctor's patient
    called = client.post(f"/api/doctor/ORTHO/call-next?cabin={second['id']}", headers=STAFF).json()["called"]
    assert called["token_id"] in mine
    # status for one cabin changes only that doctor
    client.post(f"/api/doctor/ORTHO/status?cabin={second['id']}", json={"status": "ON_BREAK"}, headers=STAFF)
    cabins = {c["id"]: c for c in client.get("/api/doctor/ORTHO/cabins", headers=STAFF).json()}
    assert cabins[second["id"]]["duty_status"] == "ON_BREAK"
    assert [c for c in cabins.values() if c["id"] != second["id"]][0]["duty_status"] == "IN_OPD"
    # a cabin from another department is refused
    assert client.get(f"/api/doctor/MED/state?cabin={second['id']}", headers=STAFF).status_code == 404


def test_doctor_cannot_use_cabin_to_see_another_doctor(client):
    second = add_doctor(client, name="Dr Second Ortho").json()
    rao = auth(client, "D0002")
    me = client.get("/api/auth/me", headers=rao).json()
    st = client.get(f"/api/doctor/ORTHO/state?cabin={second['id']}", headers=rao).json()
    assert st["opd"]["doctor_name"] == me["name"]  # ?cabin= is ignored for a doctor: always their own cabin
