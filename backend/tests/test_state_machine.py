"""Queue interleaving, recall caps, referral loops, closed-OPD next-day priority, dedupe, anti-tout, expiry."""
from app import clock
from app import state_machine as sm

from .conftest import STAFF, confirm, intake_id, kiosk, walkin_token, web_book


def call_next(client, opd="MED"):
    r = client.post(f"/api/doctor/{opd}/call-next", headers=STAFF)
    assert r.status_code == 200, r.text
    return r.json()["called"]


def prebooked_token(client, phone, complaint="bukhar hai", opd="MED"):
    r = web_book(client, phone, complaint)
    assert r.status_code == 200 and r.json()["result"] == "PRE_BOOKED", r.text
    return confirm(client, r.json()["ref_code"], final_opd=opd, priority_reason="NONE")


# --------------------------------------------------------------------------- interleaving


def test_priority_then_two_walkins_per_booked(client):
    w = [walkin_token(client, f"bukhar {i}") for i in range(4)]
    b = [prebooked_token(client, f"98765000{i:02d}") for i in range(2)]
    p = [walkin_token(client, "bukhar senior", age=70, priority=None) for _ in range(2)]
    assert all(t["queue_bucket"] == "PRIORITY" for t in p)
    assert all(t["queue_bucket"] == "PREBOOKED" for t in b)
    order = [call_next(client)["token_id"] for _ in range(8)]
    ids = {t["token_id"]: name for name, t in
           [("P1", p[0]), ("P2", p[1]), ("W1", w[0]), ("W2", w[1]), ("W3", w[2]), ("W4", w[3]), ("B1", b[0]), ("B2", b[1])]}
    # P alternates 1:1 with regular; regular follows 2 walk-in : 1 pre-booked
    assert [ids[i] for i in order] == ["P1", "W1", "P2", "W2", "B1", "W3", "W4", "B2"]
    assert call_next(client) is None


def test_prebooked_does_not_hold_position_before_checkin(client):
    r = web_book(client, "9876500100", "bukhar hai")
    assert r.json()["result"] == "PRE_BOOKED"
    walkin_token(client)
    st = client.get("/api/doctor/MED/state", headers=STAFF).json()
    assert len(st["waiting"]) == 1  # web booking not in queue until counter check-in


def test_call_next_announces_and_display_shows_numbers_only(client):
    tok = walkin_token(client, name="Secret Name")
    called = call_next(client)
    assert called["token_number"] == tok["token_number"]
    ann = client.get("/api/display/announcements").json()[-1]
    assert ann["repeat"] == 2 and ann["gap_ms"] == 4000
    assert "ek sau ek" in ann["text_hinglish"] and "kamra gyaarah" in ann["text_hinglish"]
    board = client.get("/api/display/state").text
    assert "Secret Name" not in board and "bukhar" not in board


def test_doctor_on_break_cannot_call(client):
    walkin_token(client)
    client.post("/api/doctor/MED/status", json={"status": "ON_BREAK"}, headers=STAFF)
    assert client.post("/api/doctor/MED/call-next", headers=STAFF).status_code == 409


# --------------------------------------------------------------------------- absent / recall


def test_recall_inserts_three_behind_front_and_caps_at_two(client):
    toks = [walkin_token(client, f"bukhar {i}") for i in range(6)]
    first = call_next(client)
    assert first["token_id"] == toks[0]["token_id"]
    assert client.post(f"/api/doctor/token/{first['token_id']}/absent", headers=STAFF).json()["status"] == "ABSENT"
    r = client.post(f"/api/doctor/token/{first['token_id']}/recall", headers=STAFF).json()
    assert r["status"] == "WAITING" and r["recall_count"] == 1
    waiting = [w["token_id"] for w in client.get("/api/doctor/MED/state", headers=STAFF).json()["waiting"]]
    assert waiting.index(first["token_id"]) == 3  # exactly 3 patients ahead
    st = client.get("/api/doctor/MED/state", headers=STAFF).json()
    assert st["waiting"][3]["recalls_label"] == "Recalls: 1/2"
    # second recall allowed, third refused
    for _ in range(4):
        call_next(client)
    assert client.post(f"/api/doctor/token/{first['token_id']}/absent", headers=STAFF).status_code == 200
    assert client.post(f"/api/doctor/token/{first['token_id']}/recall", headers=STAFF).json()["recall_count"] == 2
    while True:
        c = call_next(client)
        if c["token_id"] == first["token_id"]:
            break
    client.post(f"/api/doctor/token/{first['token_id']}/absent", headers=STAFF)
    r = client.post(f"/api/doctor/token/{first['token_id']}/recall", headers=STAFF)
    assert r.status_code == 409 and r.json()["error"]["code"] == "recall_limit"


def test_recall_only_from_absent(client):
    t = walkin_token(client)
    assert client.post(f"/api/doctor/token/{t['token_id']}/recall", headers=STAFF).status_code == 409


# --------------------------------------------------------------------------- referrals


def test_referral_creates_linked_token_without_reregistration(client):
    t = walkin_token(client, "bukhar aur ghutne mein dard")
    call_next(client)
    r = client.post(f"/api/doctor/token/{t['token_id']}/refer", json={"target_opd": "ORTHO", "note": "Knee x-ray review"},
                    headers=STAFF).json()
    child = r["referral"]["token"]
    assert child["opd_code"] == "ORTHO" and child["queue_bucket"] == "REFERRAL" and child["referral_depth"] == 1
    assert r["token"]["status"] == "COMPLETED"
    # same tracker QR now follows the referral
    tr = client.get(f"/api/track/{t['track_slug']}").json()
    assert tr["opd_code"] == "ORTHO" and tr["referral"]["from_opd"] == "MED" and tr["patients_ahead"] == 0


def test_referral_loop_and_depth_blocked(client):
    t = walkin_token(client)
    call_next(client)
    c1 = client.post(f"/api/doctor/token/{t['token_id']}/refer", json={"target_opd": "ORTHO"}, headers=STAFF).json()
    ortho = c1["referral"]["token"]
    call_next(client, "ORTHO")
    loop = client.post(f"/api/doctor/token/{ortho['id']}/refer", json={"target_opd": "MED"}, headers=STAFF)
    assert loop.status_code == 409 and loop.json()["error"]["code"] == "referral_loop"
    c2 = client.post(f"/api/doctor/token/{ortho['id']}/refer", json={"target_opd": "ENT"}, headers=STAFF).json()
    ent = c2["referral"]["token"]
    assert ent["referral_depth"] == 2
    call_next(client, "ENT")
    deep = client.post(f"/api/doctor/token/{ent['id']}/refer", json={"target_opd": "GYN"}, headers=STAFF)
    assert deep.status_code == 409 and deep.json()["error"]["code"] == "referral_depth"


def test_referral_to_closed_opd_becomes_next_day_priority(client):
    client.post("/api/doctor/ORTHO/status", json={"status": "CLOSED"}, headers=STAFF)
    t = walkin_token(client)
    call_next(client)
    r = client.post(f"/api/doctor/token/{t['token_id']}/refer", json={"target_opd": "ORTHO"}, headers=STAFF).json()
    assert r["referral"]["next_day"] is True
    child = r["referral"]["token"]
    assert child["is_next_day_priority"] == 1 and child["status"] == "SCHEDULED"
    assert client.get("/api/doctor/ORTHO/state", headers=STAFF).json()["waiting"] == []
    # next morning: activated at the front of ORTHO's priority lane, OPD re-opened
    clock.advance(days=1)
    walkin_token(client, "ghutne mein dard", opd="ORTHO")
    first = call_next(client, "ORTHO")
    assert first["token_id"] == child["id"] and first["bucket"] == "PRIORITY"


def test_lab_pharmacy_next_stops_are_markers_only(client):
    t = walkin_token(client)
    call_next(client)
    r = client.post(f"/api/doctor/token/{t['token_id']}/refer", json={"next_stops": ["LAB", "PHARMACY"]},
                    headers=STAFF).json()
    assert r["referral"] is None
    assert r["next_stops"] == ["Next: Lab — Counter 4", "Next: Pharmacy — Ground Floor"]
    assert client.get(f"/api/track/{t['track_slug']}").json()["next_stops"] == r["next_stops"]
    with client.app.state.hub.db.read() as conn:  # no fake billing/lab queues created
        assert conn.execute("SELECT COUNT(*) FROM tokens").fetchone()[0] == 1


# --------------------------------------------------------------------------- dedupe & anti-tout


def test_same_day_duplicate_warning(client):
    a = kiosk(client, "bukhar hai", name="Ram Lal", age=50, phone="9876500200")
    b = kiosk(client, "bukhar hai", name="ram lal ", age=50, phone="9876500200")
    c = kiosk(client, "bukhar hai", name="Shyam Lal", age=20, phone="9876500200")  # family member, same phone
    assert a["duplicate_warning"] is False and b["duplicate_warning"] is True and c["duplicate_warning"] is False
    card = next(x for x in client.get("/api/counter/queue", headers=STAFF).json()["drafts"] if x["ref_code"] == b["ref_code"])
    assert card["duplicate_warning"] is True


def test_web_allows_multiple_bookings_same_phone_same_opd(client):
    first = web_book(client, "9876500300", "bukhar hai")
    assert first.status_code == 200 and first.json()["result"] == "PRE_BOOKED"
    second = web_book(client, "9876500300", "khansi aur bukhar")
    assert second.status_code == 200 and second.json()["result"] == "PRE_BOOKED"
    assert second.json()["ref_code"] != first.json()["ref_code"]
    # a different OPD the same day is also allowed
    assert web_book(client, "9876500300", "ghutne mein dard").json()["opd"]["code"] == "ORTHO"


def test_web_otp_required_and_single_use(client):
    otp = client.post("/api/web/otp/request", json={"phone": "9876500400"}).json()["demo_otp"]
    bad = "0000" if otp != "0000" else "1111"
    body = {"phone": "9876500400", "patient_name": "X", "patient_age": 30, "complaint": "bukhar hai"}
    assert client.post("/api/web/submit", json=body).status_code == 400  # no OTP
    assert client.post("/api/web/submit", json={**body, "otp": bad}).status_code == 400
    assert client.post("/api/web/submit", json={**body, "otp": otp}).status_code == 200
    assert client.post("/api/web/submit", json={**body, "otp": otp}).status_code == 400  # consumed


def test_web_rejects_invalid_phone(client):
    assert client.post("/api/web/otp/request", json={"phone": "12345"}).status_code == 422


# --------------------------------------------------------------------------- counter & lifecycle


def test_confirm_override_tracked_and_senior_auto_priority(client):
    res = kiosk(client, "ghutne mein dard", age=65)
    tok = confirm(client, res["ref_code"], final_opd="MED")
    assert tok["priority_reason"] == "SENIOR_60_PLUS" and tok["queue_bucket"] == "PRIORITY"
    m = client.get("/api/admin/metrics", headers=STAFF).json()
    assert m["override"]["confirmed"] == 1 and m["override"]["overridden"] == 1 and m["override"]["override_rate"] == 1.0


def test_discard_and_double_confirm(client):
    a = kiosk(client, "bukhar")
    iid = intake_id(client, a["ref_code"])
    assert client.post(f"/api/counter/discard/{iid}", headers=STAFF).json()["status"] == "DISCARDED"
    assert client.post(f"/api/counter/confirm/{iid}", json={}, headers=STAFF).status_code == 409
    b = kiosk(client, "bukhar")
    confirm(client, b["ref_code"])
    assert client.post(f"/api/counter/confirm/{b['ref_code'][1:]}", json={}, headers=STAFF).status_code == 409


def test_cannot_confirm_into_closed_opd(client):
    client.post("/api/doctor/ENT/status", json={"status": "CLOSED"}, headers=STAFF)
    a = kiosk(client, "kaan mein dard")
    r = client.post(f"/api/counter/confirm/{intake_id(client, a['ref_code'])}", json={}, headers=STAFF)
    assert r.status_code == 409 and r.json()["error"]["code"] == "opd_closed"


def test_wait_time_measured_from_checkin_not_booking(client):
    r = web_book(client, "9876500500", "bukhar hai")
    clock.advance(hours=2)  # booked online two hours before arriving
    confirm(client, r.json()["ref_code"], final_opd="MED", priority_reason="NONE")
    clock.advance(minutes=15)
    call_next(client)
    assert client.get("/api/admin/metrics", headers=STAFF).json()["queue_depth"]["MED"]["avg_wait_min"] == 15.0


def test_prebooked_lapses_after_cutoff(client):
    r = web_book(client, "9876500600", "bukhar hai").json()
    clock.advance(hours=4)  # cutoff window is 3 h
    q = client.get("/api/counter/queue", headers=STAFF).json()
    assert all(c["ref_code"] != r["ref_code"] for c in q["prebooked"])
    assert client.get(f"/api/track/{r['track_slug']}").json()["stage"] == "LAPSED"


def test_end_of_day_expiry_and_token_numbers_reset(client):
    t = walkin_token(client)
    k = kiosk(client, "bukhar")
    clock.advance(days=1)
    tr = client.get(f"/api/track/{t['track_slug']}").json()
    assert tr["stage"] == "EXPIRED"
    assert client.get("/api/counter/queue", headers=STAFF).json()["drafts"] == []
    t2 = walkin_token(client)
    assert t2["token_number"] == t["token_number"] == 101
    assert k  # draft from yesterday expired


def test_backfill_paper_token(client):
    r = client.post("/api/counter/backfill", json={"opd_code": "ORTHO", "patient_name": "Paper Patient",
                                                   "patient_age": 40, "complaint": "kamar dard",
                                                   "paper_token_number": 9001}, headers=STAFF).json()
    assert r["emergency"] is False and r["token_number"] == 9001 and r["ref_code"].startswith("MAN-")
    em = client.post("/api/counter/backfill", json={"opd_code": "MED", "patient_name": "P", "complaint": "seene mein dard"},
                     headers=STAFF).json()
    assert em["emergency"] is True


def test_family_lookup_lists_members(client):
    for name, age in (("Ram Lal", 60), ("Sita Devi", 55), ("Baby", 4)):
        res = kiosk(client, "bukhar", name=name, age=age, phone="9876500700")
        confirm(client, res["ref_code"])
    fam = client.get("/api/counter/lookup", params={"phone": "+91 98765 00700"}, headers=STAFF).json()["family"]
    assert sorted((f["name"], f["age"]) for f in fam) == [("Baby", 4), ("Ram Lal", 60), ("Sita Devi", 55)]
    assert all(f["visits"] for f in fam)


def test_pick_is_pure_and_preview_matches_calls(client):
    for i in range(3):
        walkin_token(client, f"bukhar {i}")
    prebooked_token(client, "9876500800")
    walkin_token(client, age=70, priority=None)
    with client.app.state.hub.db.read() as conn:
        preview = [t["id"] for t in sm.preview_order(conn, "MED")]
    actual = [call_next(client)["token_id"] for _ in range(len(preview))]
    assert preview == actual


def test_two_hop_referral_preserves_intermediate_next_stops(client):
    t = walkin_token(client, "bukhar aur ghutne aur kaan mein dard")
    call_next(client, "MED")
    r1 = client.post(f"/api/doctor/token/{t['token_id']}/refer",
                     json={"target_opd": "ORTHO", "next_stops": ["LAB"]}, headers=STAFF).json()
    ortho = r1["referral"]["token"]
    call_next(client, "ORTHO")
    r2 = client.post(f"/api/doctor/token/{ortho['id']}/refer",
                     json={"target_opd": "ENT", "next_stops": ["XRAY"]}, headers=STAFF).json()
    ent = r2["referral"]["token"]
    call_next(client, "ENT")
    client.post(f"/api/doctor/token/{ent['id']}/refer", json={"next_stops": ["PHARMACY"]}, headers=STAFF)
    tr = client.get(f"/api/track/{t['track_slug']}").json()
    assert tr["opd_code"] == "ENT"
    assert tr["next_stops"] == [
        "Next: Lab — Counter 4",
        "Next: X-Ray — Room 05",
        "Next: Pharmacy — Ground Floor",
    ]


def test_backfill_duplicate_token_rejected_and_seq_advances(client):
    r1 = client.post("/api/counter/backfill", json={"opd_code": "ENT", "patient_name": "Paper One",
                                                    "complaint": "kaan dard", "paper_token_number": 305}, headers=STAFF)
    assert r1.status_code == 200 and r1.json()["token_number"] == 305
    dup = client.post("/api/counter/backfill", json={"opd_code": "ENT", "patient_name": "Paper Dup",
                                                     "complaint": "kaan dard", "paper_token_number": 305}, headers=STAFF)
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "duplicate_token"
    nxt = walkin_token(client, "kaan dard", opd="ENT")
    assert nxt["token_number"] == 306
