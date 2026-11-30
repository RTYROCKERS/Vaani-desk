"""Pharmacy: doctor prescription → pharmacy dispense / delivery, and what the public tracker may show."""
from .conftest import STAFF, confirm, kiosk

ADDRESS = {"house_flat": "H-12 Secrethouse", "street_area": "Civil Lines", "landmark": "Near Temple",
           "city": "Prayagraj", "pin_code": "211001", "receiver_phone": "9876512345"}
RX = {"doctor_name": "Dr. Verma", "items": [
    {"medicine_name": "Paracetamol 500", "dosage": "1 tab", "frequency": "TDS", "duration": "3 days", "quantity": 9},
    {"medicine_name": "Secretdrug 10mg", "dosage": "1 tab", "frequency": "OD", "duration": "5 days", "quantity": 5}]}


def _token(client):
    res = kiosk(client, "bukhar hai", name="Rx Patient", phone="9876500999", age=40)
    return confirm(client, res["ref_code"])


def _dispense(client, tid, **kw):
    order = client.get(f"/api/doctor/token/{tid}/prescription", headers=STAFF).json()
    items = [{"item_id": it["id"], "availability": "AVAILABLE", "dispensed_quantity": it["prescribed_quantity"],
              "unit_price": 2.0} for it in order["items"]]
    return client.post(f"/api/pharmacy/token/{tid}/dispense", json={"items": items, **kw}, headers=STAFF)


def test_prescription_to_counter_pickup(client):
    tok = _token(client)
    tid = tok["token_id"]
    r = client.put(f"/api/doctor/token/{tid}/prescription", json=RX, headers=STAFF)
    assert r.status_code == 200 and r.json()["status"] == "PENDING" and len(r.json()["items"]) == 2
    look = client.get(f"/api/pharmacy/lookup?token_number={tok['token_number']}&opd_code=MED", headers=STAFF).json()
    assert look["token"]["id"] == tid and look["token"]["patient_name"] == "Rx Patient"
    d = _dispense(client, tid, payment_status="PAID", payment_mode="CASH")
    assert d.status_code == 200 and d.json()["status"] == "SUPPLIED" and d.json()["order"]["grand_total"] == 28.0
    assert _dispense(client, tid).status_code == 409  # already supplied
    assert client.put(f"/api/doctor/token/{tid}/prescription", json=RX, headers=STAFF).status_code == 409  # locked


def test_staff_endpoints_open_without_login(client):
    tok = _token(client)
    assert client.put(f"/api/doctor/token/{tok['token_id']}/prescription", json=RX).status_code == 200
    assert client.get(f"/api/pharmacy/lookup?token_id={tok['token_id']}").status_code == 200


def test_home_delivery_and_tracker_shows_status_only(client):
    tok = _token(client)
    tid, slug = tok["token_id"], tok["track_slug"]
    early = client.post(f"/api/pharmacy/track/{slug}/request-delivery", json=ADDRESS)
    assert early.status_code == 409  # no prescription yet
    client.put(f"/api/doctor/token/{tid}/prescription", json=RX, headers=STAFF)
    r = client.post(f"/api/pharmacy/track/{slug}/request-delivery", json=ADDRESS)
    assert r.status_code == 200 and "Secrethouse" not in r.text
    tr = client.get(f"/api/track/{slug}")
    txt = tr.text
    for leak in ("Secrethouse", "Civil Lines", "9876512345", "211001", "Secretdrug", "Paracetamol", "Dr. Verma"):
        assert leak not in txt, leak
    assert tr.json()["pharmacy"] == {"status": "PENDING", "fulfilment": "HOME_DELIVERY", "payment_status": "PENDING",
                                     "amount_due": None, "delivery_requested": True}
    # pharmacist sees the address and dispatches
    staff = client.get(f"/api/doctor/token/{tid}/prescription", headers=STAFF).json()
    assert staff["delivery_address"]["house_flat"] == "H-12 Secrethouse"
    d = _dispense(client, tid, fulfilment="HOME_DELIVERY", payment_status="COD", delivery_charge=20)
    assert d.status_code == 200 and d.json()["status"] == "OUT_FOR_DELIVERY"
    assert client.post(f"/api/pharmacy/track/{slug}/request-delivery", json=ADDRESS).status_code == 409
    assert client.get(f"/api/track/{slug}").json()["pharmacy"]["amount_due"] == 48.0
    done = client.post(f"/api/pharmacy/token/{tid}/delivered", headers=STAFF)
    assert done.status_code == 200 and done.json()["status"] == "SUPPLIED"


def test_delivery_request_is_rate_limited(client):
    tok = _token(client)
    client.put(f"/api/doctor/token/{tok['token_id']}/prescription", json=RX, headers=STAFF)
    codes = [client.post(f"/api/pharmacy/track/{tok['track_slug']}/request-delivery", json=ADDRESS).status_code
             for _ in range(7)]
    assert codes[:5] == [200] * 5 and codes[-1] == 429


def test_retention_clears_old_delivery_addresses(client):
    from datetime import datetime

    from app import clock
    from app.services import retention_worker

    tok = _token(client)
    client.put(f"/api/doctor/token/{tok['token_id']}/prescription", json=RX, headers=STAFF)
    client.post(f"/api/pharmacy/track/{tok['track_slug']}/request-delivery", json=ADDRESS)
    hub = client.app.state.hub
    clock.set_fixed(datetime(2027, 1, 30, 9, 0, 0))  # noqa: DTZ001 - > 30 days later, same convention as conftest
    out = retention_worker.run_once(hub)
    assert out["addresses_cleared"] == 1
    with hub.db.read() as conn:
        assert conn.execute("SELECT delivery_address_json FROM pharmacy_orders").fetchone()[0] is None


def test_cross_origin_prescription_save_passes_cors_preflight(client):
    # GitHub Pages and the API are different origins: the browser preflights PUT with the Authorization header
    r = client.options("/api/doctor/token/1/prescription", headers={
        "Origin": "https://rtyrockers.github.io", "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "content-type,authorization"})
    assert r.status_code == 200
    assert "PUT" in r.headers["access-control-allow-methods"]
