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

    created = add_doctor(client, name="Dr Second Ortho")
    doctor = created.json()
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
