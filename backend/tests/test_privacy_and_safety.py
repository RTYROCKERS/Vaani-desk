"""Emergency bypass on every channel, raw-text-first safety, tokens never wait for the LLM,
slug randomness, zero history on /web, privacy of display/tracker."""
import json
import re
import time

from app import state_machine as sm
from app.services import llm_worker

from .conftest import STAFF, FakeAI, db_val, confirm, intake_id, kiosk, wait_for, walkin_token, wav_bytes, web_book

# --------------------------------------------------------------------------- emergencies never enter a queue


def test_web_red_flag_blocks_booking_and_shows_108(client):
    r = web_book(client, "9876501000", "Papa ko chest me bhaari pan, saans phool rahi")
    body = r.json()
    assert r.status_code == 200 and body["result"] == "108_BLOCK" and body["booked"] is False and body["tel"] == "108"
    assert "ref_code" not in body and "track_slug" not in body
    q = client.get("/api/counter/queue", headers=STAFF).json()
    assert q["prebooked"] == [] and q["emergencies"] == []  # remote user: no counter alarm, nothing booked
    m = client.get("/api/admin/metrics", headers=STAFF).json()
    assert m["red_flags"]["by_channel"] == {"WEB": 1} and m["red_flags"]["by_source"] == {"RAW_RULES": 1}


def test_web_red_flag_shows_108_even_with_wrong_otp(client):
    body = {"phone": "9876501001", "otp": "0000", "patient_name": "X", "patient_age": 60,
            "complaint": "seene mein dard ho raha hai"}
    r = client.post("/api/web/submit", json=body)
    assert r.status_code == 200 and r.json()["result"] == "108_BLOCK"


def test_kiosk_red_flag_alerts_counter_and_cannot_be_queued(client):
    res = kiosk(client, "पापा अचानक बेहोश हो गए")
    assert res["emergency"] is True and res["status"] == "EMERGENCY"
    assert "Emergency" in res["speak"]["text_hinglish"]
    q = client.get("/api/counter/queue", headers=STAFF).json()
    card = q["emergencies"][0]
    assert card["red_flag_source"] == "RAW_RULES" and q["drafts"] == []
    r = client.post(f"/api/counter/confirm/{card['id']}", json={"final_opd": "MED"}, headers=STAFF)
    assert r.status_code == 409 and r.json()["error"]["code"] == "emergency"
    assert client.post(f"/api/counter/emergency/{card['id']}/ack", headers=STAFF).status_code == 200
    assert client.get("/api/counter/queue", headers=STAFF).json()["emergencies"] == []


def test_kiosk_safety_question_yes_is_emergency(client):
    res = kiosk(client, "ghutne mein dard", answers={"category": "haddi", "safety": "yes"})
    assert res["emergency"] is True


def test_call_red_flag_interrupts_and_never_books(client):
    hub = client.app.state.hub
    hub.runtime.demo_mode = True
    import asyncio

    from app import flows
    r = client.portal.call(lambda: flows.call_audio(hub, wav_bytes(), intake_id=None, call_token=None,
                                                    caller_number="9876501002", age=55,
                                                    hint="saans nahi aa rahi, seene mein dard", force_hint=True))
    assert r["emergency"] is True and r["action"] == "DIAL_108" and "108" in r["speak"]["text_hinglish"]
    d = client.post("/api/call/dtmf", json={"intake_id": r["intake_id"], "call_token": r["call_token"], "digit": "1"})
    assert d.status_code == 409  # cannot press 1 to book an emergency
    q = client.get("/api/counter/queue", headers=STAFF).json()
    assert q["emergencies"][0]["phone"] == "9876501002" and q["prebooked"] == []
    assert asyncio  # noqa


def test_call_flow_press2_twice_escalates_and_press1_prebooks(client):
    files = {"file": ("a.wav", wav_bytes(), "audio/wav")}
    r = client.post("/api/call/audio", files=files, data={"caller_number": "9876501003", "age": "70"}).json()
    assert r["emergency"] is False and r["expect_dtmf"] == ["1", "2", "0"]
    tok = r["call_token"]
    d1 = client.post("/api/call/dtmf", json={"intake_id": r["intake_id"], "call_token": tok, "digit": "2"}).json()
    assert d1["record_again"] is True and d1["retry_count"] == 1
    r2 = client.post("/api/call/audio", files=files, data={"intake_id": r["intake_id"], "call_token": tok}).json()
    assert "||" in client.get("/api/counter/queue", headers=STAFF).text or r2["status"] == "IN_PROGRESS"
    d2 = client.post("/api/call/dtmf", json={"intake_id": r["intake_id"], "call_token": tok, "digit": "2"}).json()
    assert d2["status"] == "ESCALATED"
    esc = client.get("/api/counter/queue", headers=STAFF).json()["escalated"][0]
    assert esc["audio_available"] and esc["audio_highlight"]
    assert client.get(f"/api/counter/audio/{esc['id']}", headers=STAFF).content.startswith(b"RIFF")
    # wrong session token is rejected
    bad = client.post("/api/call/dtmf", json={"intake_id": r["intake_id"], "call_token": "x" * 16, "digit": "1"})
    assert bad.status_code == 404
    # second call: press 1 -> PRE_BOOKED, reference announced twice
    r = client.post("/api/call/audio", files=files, data={"caller_number": "9876501004"}).json()
    d = client.post("/api/call/dtmf", json={"intake_id": r["intake_id"], "call_token": r["call_token"], "digit": "1"}).json()
    assert d["status"] == "PRE_BOOKED" and d["ref_code"].startswith("CALL-")
    num = d["ref_code"].split("-")[1]
    assert d["speak"]["text_hinglish"].count(f"reference number {num}") == 2


# --------------------------------------------------------------------------- dual pass & LLM never blocks


def test_raw_text_red_flag_holds_even_if_llm_drops_symptom(make_client):
    ai = FakeAI(response='{"chief_complaint": "Knee pain", "duration": "", "key_details": [], "flags": []}')
    c = make_client(ai=ai, demo_mode=False, ai_base_url="http://ai.invalid:9000")
    res = kiosk(c, "ghutne mein dard aur seene mein dard bhi")
    assert res["emergency"] is True
    with c.app.state.hub.db.read() as conn:
        row = conn.execute("SELECT * FROM intakes").fetchone()
    assert row["status"] == "EMERGENCY" and row["red_flag_source"] == "RAW_RULES"


def test_llm_pass2_upgrades_missed_red_flag_and_removes_token(make_client):
    ai = FakeAI(mode="slow", delay=0.6, response=json.dumps({"chief_complaint": "Pain", "duration": "",
                                                             "key_details": ["chest pain"], "flags": ["chest pain"]}))
    c = make_client(ai=ai, demo_mode=False, ai_base_url="http://ai.invalid:9000")
    hub = c.app.state.hub
    # The raw text contains "chest" + "pain" far apart, so the proximity rule misses it on pass 1.
    raw = "pehle ghutne mein dard tha phir kal raat se chest ke aas paas kuch ajeeb sa lagta hai aur pain hota hai"
    res = kiosk(c, raw)
    assert res["emergency"] is False
    tok = confirm(c, res["ref_code"], final_opd="MED", priority_reason="NONE")  # clerk is faster than the LLM
    wait_for(lambda: db_val(hub, "SELECT is_red_flag FROM intakes") == 1)
    with hub.db.read() as conn:
        i = conn.execute("SELECT * FROM intakes").fetchone()
        t = conn.execute("SELECT status FROM tokens WHERE id=?", (tok["token_id"],)).fetchone()
    assert i["status"] == "EMERGENCY" and i["red_flag_source"] == "LLM_RULES" and t["status"] == "REMOVED_EMERGENCY"
    assert any(e["emergency_acked_at"] is None for e in c.get("/api/counter/queue", headers=STAFF).json()["emergencies"])


def test_token_issued_while_llm_is_slow_then_template_fallback(make_client):
    ai = FakeAI(mode="slow", delay=30)
    c = make_client(ai=ai, demo_mode=False, ai_base_url="http://ai.invalid:9000", llm_timeout_s=0.5)
    t0 = time.perf_counter()
    res = kiosk(c, "ghutne mein teen din se dard hai", age=62,
                answers={"category": "haddi", "duration": "2_3_days", "safety": "no"})
    tok = confirm(c, res["ref_code"])
    elapsed = time.perf_counter() - t0
    assert tok["token_number"] == 201 and elapsed < 0.4  # token did not wait for the LLM
    assert tok["llm_status"] == "PENDING"
    hub = c.app.state.hub

    def status():
        with hub.db.read() as conn:
            return conn.execute("SELECT llm_status, llm_summary_json FROM intakes").fetchone()
    row = wait_for(lambda: (s := status()) and s["llm_status"] != "PENDING" and s)
    assert row["llm_status"] == "FALLBACK"
    summary = json.loads(row["llm_summary_json"])
    assert summary["source"] == "template" and "Senior citizen (60+)" in summary["flags"]


def test_token_issued_when_ai_box_is_down(make_client):
    c = make_client(ai=FakeAI(mode="down"), demo_mode=False, ai_base_url="http://ai.invalid:9000")
    tok = walkin_token(c)
    assert tok["token_number"] == 101
    hub = c.app.state.hub
    wait_for(lambda: db_val(hub, "SELECT llm_status FROM intakes") == "FALLBACK")
    assert c.get("/readyz").json()["ai"] == "unreachable"  # still ready: fallbacks keep the hospital running
    assert c.get("/readyz", params={"strict": 1}).status_code == 503


def test_llm_output_is_grounded_never_hallucinates(make_client):
    ai = FakeAI(response=json.dumps({"chief_complaint": "Knee pain", "duration": "3 days",
                                     "key_details": ["Difficulty climbing stairs", "Allergic to penicillin",
                                                     "History of diabetes"],
                                     "flags": ["Senior citizen (60+)", "Hypertension"]}))
    c = make_client(ai=ai, demo_mode=False, ai_base_url="http://ai.invalid:9000")
    kiosk(c, "Mere ghutne mein teen din se dard hai, seedhi chadhne mein dikkat hoti hai", age=62)
    hub = c.app.state.hub
    wait_for(lambda: db_val(hub, "SELECT llm_status FROM intakes") == "READY")
    with hub.db.read() as conn:
        s = json.loads(conn.execute("SELECT llm_summary_json FROM intakes").fetchone()[0])
    assert s["chief_complaint"] == "Knee pain" and s["duration"] == "3 days"
    assert s["key_details"] == ["Difficulty climbing stairs"]
    assert s["flags"] == ["Senior citizen (60+)"]


def test_invalid_llm_json_falls_back(make_client):
    c = make_client(ai=FakeAI(response="not json at all"), demo_mode=False, ai_base_url="http://ai.invalid:9000")
    kiosk(c, "bukhar hai")
    hub = c.app.state.hub
    wait_for(lambda: db_val(hub, "SELECT llm_status FROM intakes") == "FALLBACK")


def test_is_grounded_helper():
    src = llm_worker._source_set("ghutne mein teen din se dard", {}, 62)
    assert llm_worker.is_grounded("Knee pain (3 days)", src)
    assert not llm_worker.is_grounded("Allergy to sulfa", src)
    assert not llm_worker.is_grounded("Chest pain", src)


# --------------------------------------------------------------------------- privacy


def test_track_slugs_are_random_and_unguessable(client):
    slugs = {sm.new_slug() for _ in range(2000)}
    assert len(slugs) == 2000
    assert all(len(s) == 12 and re.fullmatch(r"[A-Za-z0-9_-]{12}", s) for s in slugs)
    t1, t2 = walkin_token(client), walkin_token(client)
    assert t1["track_slug"] != t2["track_slug"] and str(t1["token_number"]) not in t1["track_slug"]
    assert client.get("/api/track/AAAAAAAAAAAA").status_code == 404
    assert client.get("/api/track/short").status_code == 422


def test_tracker_shows_no_pii_no_medical_data_no_time_estimate(client):
    res = kiosk(client, "ghutne mein dard secretsymptom", name="Zubeida Secretname", phone="9876501100", age=44)
    tok = confirm(client, res["ref_code"])
    tr = client.get(f"/api/track/{tok['track_slug']}")
    txt = tr.text.lower()
    for forbidden in ("zubeida", "secretname", "9876501100", "ghutne", "secretsymptom", "minute", "eta", "wait_time"):
        assert forbidden not in txt
    body = tr.json()
    assert body["patients_ahead"] == 0 and body["token_number"] == tok["token_number"]
    assert set(body) <= {"stage", "token_number", "room_number", "opd_code", "opd_name_en", "opd_name_hi",
                         "doctor_id", "doctor_name", "wayfinding_hi", "doctor_status", "patients_ahead", "next_stops", "referral", "service_date",
                         "checkin_cutoff_at", "pharmacy"}
    assert body.get("pharmacy") is None  # no prescription yet


def test_web_has_zero_history_and_no_public_phone_lookup(client):
    res = kiosk(client, "purani bimari sugar", name="Old Visit", phone="9876501200", age=50)
    confirm(client, res["ref_code"])
    r = web_book(client, "9876501200", "bukhar hai", name="New Visit")
    txt = r.text
    assert "Old Visit" not in txt and "sugar" not in txt and "visits" not in txt
    assert set(r.json()) == {"result", "booked", "ref_code", "opd", "checkin_cutoff_at", "checkin_note",
                             "track_slug", "track_url", "qr_svg", "whatsapp_sent", "whatsapp_status"}
    otp = client.post("/api/web/otp/request", json={"phone": "9876501200"}).text
    assert "Old Visit" not in otp
    # family lookup is counter-only
    assert client.get("/api/counter/lookup", params={"phone": "9876501200"}).status_code == 401
    for path in ("/api/web/lookup", "/api/call/lookup", "/api/web/history"):
        assert client.get(path, params={"phone": "9876501200"}).status_code in (404, 405)


def test_events_and_display_never_carry_names_or_phones(client):
    res = kiosk(client, "bukhar", name="Hidden Person", phone="9876501300")
    confirm(client, res["ref_code"])
    client.post("/api/doctor/MED/call-next", headers=STAFF)
    for path in ("/api/events/recent", "/api/display/state", "/api/display/announcements"):
        txt = client.get(path).text
        assert "Hidden Person" not in txt and "9876501300" not in txt


def test_consent_refusal_never_blocks_care(client):
    r = client.post("/api/kiosk/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "false"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "consent_required"
    res = kiosk(client, "", answers={"category": "haddi", "duration": "today", "safety": "no"}, consent=False)
    assert res["status"] == "DRAFT"
    card = next(c for c in client.get("/api/counter/queue", headers=STAFF).json()["drafts"] if c["ref_code"] == res["ref_code"])
    assert card["consent_given"] is False and card["audio_available"] is False
    tok = confirm(client, res["ref_code"])
    assert tok["opd_code"] == "ORTHO"


def test_kiosk_audio_roundtrip_low_confidence_highlights(make_client):
    c = make_client(ai=FakeAI(response="ghutne mein dard"), demo_mode=False, ai_base_url="http://ai.invalid:9000")
    r = c.post("/api/kiosk/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "true"}).json()
    assert r["transcript"] == "ghutne mein dard" and r["low_confidence"] is True
    s = c.post("/api/kiosk/submit", json={"audio_ref": r["audio_ref"], "transcript": "", "answers": {}}).json()
    card = c.get("/api/counter/queue", headers=STAFF).json()["drafts"][0]
    assert card["ref_code"] == s["ref_code"] and card["audio_highlight"] and card["needs_review"]
    # an audio ref cannot be reused for a second intake
    again = c.post("/api/kiosk/submit", json={"audio_ref": r["audio_ref"], "transcript": "x", "answers": {}})
    assert again.status_code == 422


def test_audio_upload_validation(client):
    r = client.post("/api/kiosk/transcribe", files={"file": ("a.txt", b"hello world", "text/plain")}, data={"consent": "true"})
    assert r.status_code == 415
    big = b"RIFF" + b"\x00" * (6 * 1024 * 1024)
    assert client.post("/api/kiosk/transcribe", files={"file": ("a.wav", big, "audio/wav")},
                       data={"consent": "true"}).status_code == 413


def test_intake_id_helper_and_queue(client):
    res = kiosk(client, "bukhar")
    assert intake_id(client, res["ref_code"]) > 0


# --------------------------------------------------------------------------- spoken call prompts are Devanagari

def _devanagari(text: str) -> bool:
    return any("ऀ" <= ch <= "ॿ" for ch in text)


def test_call_prompts_carry_devanagari_for_tts(client):
    """Piper hi_IN / browser hi-IN read Devanagari; every call prompt must ship a text_hi next to text_hinglish."""
    cfg = client.get("/api/config").json()
    assert _devanagari(cfg["call_opening_hi"]) and "108" in cfg["call_opening_hi"]
    files = {"file": ("a.wav", wav_bytes(), "audio/wav")}
    r = client.post("/api/call/audio", files=files, data={"caller_number": "9876501005", "age": "45"}).json()
    assert _devanagari(r["speak"]["text_hi"]) and "1" in r["speak"]["text_hi"] and "उम्र 45 साल" in r["speak"]["text_hi"]
    d1 = client.post("/api/call/dtmf", json={"intake_id": r["intake_id"], "call_token": r["call_token"], "digit": "2"}).json()
    assert d1["record_again"] and _devanagari(d1["speak"]["text_hi"])
    d0 = client.post("/api/call/dtmf", json={"intake_id": r["intake_id"], "call_token": r["call_token"], "digit": "0"}).json()
    assert d0["status"] == "ESCALATED" and _devanagari(d0["speak"]["text_hi"])
    r = client.post("/api/call/audio", files=files, data={"caller_number": "9876501006"}).json()
    d = client.post("/api/call/dtmf", json={"intake_id": r["intake_id"], "call_token": r["call_token"], "digit": "1"}).json()
    num = d["ref_code"].split("-")[1]
    assert d["speak"]["text_hi"].count(f"नंबर {num}") == 2


def test_call_emergency_prompt_has_devanagari(client):
    hub = client.app.state.hub
    from app import flows
    r = client.portal.call(lambda: flows.call_audio(hub, wav_bytes(), intake_id=None, call_token=None,
                                                    caller_number="9876501007", age=60,
                                                    hint="saans nahi aa rahi, seene mein dard", force_hint=True))
    assert r["emergency"] and _devanagari(r["speak"]["text_hi"]) and "108" in r["speak"]["text_hi"]
