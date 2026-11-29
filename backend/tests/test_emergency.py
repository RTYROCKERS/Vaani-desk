from conftest import STAFF, walkin_token


def test_emergency_case_dispatch_and_resource_release(client):
    token = walkin_token(client, phone="9876543210")
    slug = token["track_slug"]

    created = client.post("/api/emergency/cases", json={
        "pickup_address": "12 Lake Road, City 400001", "token_slug": slug,
    })
    assert created.status_code == 200, created.text
    case_id = created.json()["id"]
    assert created.json()["status"] == "ACTIVE"

    headers = STAFF
    ambulance = client.post("/api/emergency/resources/ambulances", headers=headers,
                            json={"unit_code": "AMB-01", "eta": "10 minutes"})
    room = client.post("/api/emergency/resources/rooms", headers=headers,
                       json={"room_code": "ICU-04", "room_type": "ICU"})
    doctor = client.post("/api/emergency/resources/doctors", headers=headers,
                         json={"name": "Dr. Rao", "specialty": "Cardiology", "phone": "9876543211"})
    assert (ambulance.status_code, room.status_code, doctor.status_code) == (200, 200, 200)

    dispatched = client.post(f"/api/emergency/cases/{case_id}/ambulance", headers=headers)
    assert dispatched.status_code == 200, dispatched.text
    assigned_room = client.put(f"/api/emergency/cases/{case_id}/room", headers=headers,
                               json={"room_id": room.json()["id"], "status": "PREPARING"})
    assigned_doctor = client.put(f"/api/emergency/cases/{case_id}/doctor", headers=headers,
                                 json={"doctor_id": doctor.json()["id"]})
    assert assigned_room.status_code == assigned_doctor.status_code == 200
    active = client.get("/api/emergency/cases", headers=headers).json()["cases"][0]
    assert active["ambulance_status"] == "DISPATCHED"
    assert active["room_code"] == "ICU-04"
    assert active["doctor_name"] == "Dr. Rao"
    assert active["whatsapp_status"] == "QUEUED"  # no provider credentials in test config

    closed = client.post(f"/api/emergency/cases/{case_id}/resolve", headers=headers)
    assert closed.status_code == 200, closed.text
    resources = client.get("/api/emergency/resources", headers=headers).json()
    assert all(item["status"] == "AVAILABLE" for item in resources["ambulances"])
    assert all(item["status"] == "AVAILABLE" for item in resources["rooms"])
    assert all(item["status"] == "AVAILABLE" for item in resources["doctors"])
    assert client.get("/api/emergency/cases", headers=headers).json()["cases"] == []


def test_emergency_staff_endpoints_require_staff_pin(client):
    response = client.get("/api/emergency/cases")
    assert response.status_code == 401


def test_emergency_create_validates_token_and_address(client):
    missing_address = client.post("/api/emergency/cases", json={
        "patient_name": "Test Patient", "phone": "9876543210", "pickup_address": "x",
    })
    assert missing_address.status_code == 422
    missing_token = client.post("/api/emergency/cases", json={
        "patient_name": "Test Patient", "phone": "9876543210", "pickup_address": "12 Lake Road, City",
        "token_slug": "abcdefgh",
    })
    assert missing_token.status_code == 404
