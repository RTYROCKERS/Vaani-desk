"""Voice-first kiosk: spoken complaint / answers → closed-question codes, name and age."""
import pytest

from app.services import voice_answers as va

from .conftest import wav_bytes


@pytest.mark.parametrize("text,code", [
    ("हाँ", "yes"), ("हां जी", "yes"), ("haan ji", "yes"), ("yes", "yes"), ("बिल्कुल", "yes"),
    ("नहीं", "no"), ("nahi", "no"), ("no", "no"), ("नहीं है", "no"), ("ऐसा कुछ नहीं है", "no"),
    ("", None), ("hmm", None),
])
def test_yes_no(text, code):
    assert va.match_answer("med_fever", text) == code


def test_bare_hai_is_not_yes_for_danger_questions():
    assert va.match_answer("safety", "hai") is None
    assert va.match_answer("med_fever", "bukhar hai") == "yes"


@pytest.mark.parametrize("text,code", [
    ("पता नहीं", "unsure"), ("pata nahi", "unsure"), ("shayad", "unsure"), ("हाँ", "yes"), ("नहीं", "no"),
])
def test_gyn_pregnant_unsure(text, code):
    assert va.match_answer("gyn_pregnant", text) == code


@pytest.mark.parametrize("text,code", [
    ("आज से", "today"), ("aaj se", "today"), ("कल से", "2_3_days"), ("teen din se", "2_3_days"),
    ("2 din", "2_3_days"), ("एक हफ्ते से", "week_plus"), ("10 din se", "week_plus"), ("do mahine se", "week_plus"),
    ("bahut din se", "week_plus"), ("pata nahi", None),
])
def test_duration(text, code):
    assert va.match_answer("duration", text) == code


@pytest.mark.parametrize("text,code", [
    ("मेरे कान में दर्द है", "ent"), ("my ears hurt", "ent"), ("ghutne mein dard", "haddi"),
    ("बच्चे को बुखार है", "baccha"), ("pet mein dard", "pet"), ("bukhar aur khansi", "bukhar"),
    ("periods mein dard", "mahila"), ("kuch aur", "other"), ("kuch theek nahi lag raha", None),
])
def test_category_from_speech(text, code):
    assert va.match_answer("category", text) == code


@pytest.mark.parametrize("text,code", [
    ("चोट लगी थी", "injury"), ("gir gaye the", "injury"), ("धीरे-धीरे", "gradual"), ("dheere dheere shuru hua", "gradual"),
    ("नहीं", "gradual"), ("हाँ", "injury"),
])
def test_ortho_injury(text, code):
    assert va.match_answer("ortho_injury", text) == code


@pytest.mark.parametrize("text,name,age", [
    ("मेरा नाम रमेश कुमार है, उम्र 62 साल", "रमेश कुमार", 62),
    ("Mera naam Sunita Devi hai aur meri umar 45 saal hai", "Sunita Devi", 45),
    ("Ramesh, 62", "Ramesh", 62),
    ("my name is john and I am 30 years old", "John", 30),
    ("62", None, 62),
])
def test_name_and_age(text, name, age):
    assert va.extract_name(text) == name
    assert va.extract_age_loose(text) == age


def test_understand_prefills_from_first_sentence():
    u = va.understand("मेरे घुटने में तीन दिन से दर्द है")
    assert u["opd_code"] == "ORTHO" and u["category"] == "haddi" and u["duration"] == "2_3_days" and u["confident"]
    vague = va.understand("tabiyat theek nahi")
    assert vague["opd_code"] is None and not vague["confident"]


def _answer(c, qid, hint=None, consent="true"):
    data = {"question_id": qid, "consent": consent}
    if hint is not None:
        data["hint"] = hint
    return c.post("/api/kiosk/answer", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data=data)


def test_kiosk_transcribe_returns_understanding_with_opd(make_client):
    c = make_client(demo_mode=True)
    r = c.post("/api/kiosk/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "true"})
    u = r.json()["understanding"]
    assert u["opd_code"] == "ORTHO" and u["opd"]["room_number"] and u["opd"]["opd_name_hi"]


def test_kiosk_answer_endpoint(make_client):
    c = make_client(demo_mode=True)
    assert _answer(c, "safety", "नहीं").json()["code"] == "no"
    assert _answer(c, "duration", "teen din se").json()["code"] == "2_3_days"
    demo = _answer(c, "demographics", "Mera naam Kamla Devi hai, umar 62 saal").json()
    assert demo["name"] == "Kamla Devi" and demo["age"] == 62
    assert _answer(c, "confirm", "haan sahi hai").json()["code"] == "yes"
    # demo mock without a hint is not taken as an answer
    assert _answer(c, "safety").json()["code"] is None
    # a red-flag symptom said while answering is surfaced so the kiosk escalates
    assert _answer(c, "med_fever", "seene mein dard aur saans phool rahi hai").json()["red_flag"] is True
    assert _answer(c, "nope", "haan").status_code == 422
    assert _answer(c, "safety", "haan", consent="false").status_code == 400


def test_kiosk_answer_audio_is_not_stored(make_client):
    c = make_client(demo_mode=True)
    hub = c.app.state.hub
    before = len(list(hub.settings.resolved_audio_dir.glob("*")))
    _answer(c, "safety", "nahi")
    assert len(list(hub.settings.resolved_audio_dir.glob("*"))) == before
    with hub.db.read() as conn:
        assert conn.execute("SELECT COUNT(*) FROM audio_clips").fetchone()[0] == 0


def test_kiosk_submit_returns_suggested_department(make_client):
    c = make_client(demo_mode=True)
    r = c.post("/api/kiosk/submit", json={"transcript": "मेरे कान में दर्द है", "answers": {"category": "other"}})
    body = r.json()
    assert body["suggested_opd"]["opd_code"] == "ENT"
    assert "कमरा" in body["speak"]["text_hi"]


def test_kiosk_understand_typed_complaint(make_client):
    c = make_client(demo_mode=True)
    u = c.post("/api/kiosk/understand", json={"text": "my ears hurt since 2 days"}).json()
    assert u["opd_code"] == "ENT" and u["category"] == "ent" and u["duration"] == "2_3_days" and not u["red_flag"]
    assert c.post("/api/kiosk/understand", json={"text": "seene mein dard"}).json()["red_flag"] is True


def test_phone_booking_tells_caller_the_department(make_client):
    c = make_client(demo_mode=True)  # demo STT "hears" knee pain → Orthopaedics
    r = c.post("/api/call/audio", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"consent": "true"}).json()
    d = c.post("/api/call/dtmf", json={"intake_id": r["intake_id"], "call_token": r["call_token"], "digit": "1"}).json()
    assert d["suggested_opd"]["opd_code"] == "ORTHO"
    assert "कमरा 12" in d["speak"]["text_hi"] and "room 12" in d["speak"]["text_en"]
