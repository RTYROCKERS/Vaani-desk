"""Voice commands: deterministic intent matcher per role/page and language, ambiguity → no action, and the
/api/voice/command endpoint in DEMO_MODE (STT mock: the `text` field is the transcript hint)."""
import pytest

from app.services.voice_commands import match, tokens

from .conftest import auth, walkin_token, wav_bytes

FAMILY = [{"id": 7, "name": "Ravi (son)"}, {"id": 8, "name": "Sunita Devi"}]


def intent(page, text, **kw):
    r = match(text, page, "X", {"family": FAMILY}, **kw)
    return r.intent, r.params


@pytest.mark.parametrize("text,want", [
    # English / Hinglish / Hindi / other Indian languages
    ("call next", "call_next"), ("next patient please", "call_next"), ("agle ko bulao", "call_next"),
    ("अगला मरीज़ बुलाओ", "call_next"), ("পরের রোগী ডাকুন", "call_next"), ("அடுத்த நோயாளி", "call_next"),
    ("తదుపరి రోగి", "call_next"), ("ਅਗਲਾ ਮਰੀਜ਼", "call_next"), ("اگلا مریض", "call_next"),
    ("mark absent", "mark_absent"), ("nahi aaya", "mark_absent"), ("मरीज़ अनुपस्थित है", "mark_absent"),
    ("pause", "pause"), ("break pe ja raha hoon", "pause"), ("चाय ब्रेक", "pause"),
    ("resume", "resume"), ("wapas aa gaya", "resume"), ("शुरू करो", "resume"),
])
def test_doctor_intents(text, want):
    assert intent("doctor", text)[0] == want


def test_doctor_refer_and_dictation():
    assert intent("doctor", "refer to ortho") == ("refer", {"target_opd": "ORTHO"})
    assert intent("doctor", "हड्डी वाले के पास भेजो") == ("refer", {"target_opd": "ORTHO"})
    assert intent("doctor", "kaan wale ko bhejo") == ("refer", {"target_opd": "ENT"})
    assert intent("doctor", "refer him")[0] == "unknown"                       # no department → no action
    assert intent("doctor", "refer to ortho or ent")[0] == "unknown"           # two departments → no action
    assert intent("doctor", "Note: paracetamol twice a day") == ("dictate", {"text": "paracetamol twice a day"})
    assert intent("doctor", "लिखो दिन में दो बार")[1]["text"] == "दिन में दो बार"


@pytest.mark.parametrize("page,text", [
    ("doctor", "next absent"),            # two different actions at once
    ("doctor", "don't call next"),        # negated action
    ("doctor", "mat bulao agle ko"),      # Hindi negation
    ("doctor", "do not mark absent"),
    ("doctor", "hello doctor sahab"),     # nothing actionable
    ("doctor", ""),
    ("emergency-board", "send ambulance and resolve"),
    ("counter", "confirm next"),
    ("home", "hello"),
    ("control", "nice weather"),
])
def test_ambiguous_or_negated_phrases_do_nothing(page, text):
    r = match(text, page, "X", {})
    assert r.intent == "unknown" and r.params["examples"]
    assert r.speak["key"] == "Sorry, I didn't understand. You can say:"


def test_actions_that_change_data_need_confirmation():
    for page, text in [("doctor", "call next"), ("doctor", "mark absent"), ("doctor", "refer to ent"),
                       ("counter", "confirm"), ("pharmacy", "mark supplied"), ("emergency-board", "send ambulance"),
                       ("emergency-board", "arrived"), ("emergency-board", "resolve")]:
        r = match(text, page, "X", {})
        assert r.needs_confirm and r.confirm["key"], (page, text)
    for page, text in [("doctor", "note abc"), ("counter", "next"), ("counter", "search Sunita"),
                       ("pharmacy", "find paracetamol"), ("home", "where is my turn")]:
        assert not match(text, page, "X", {}).needs_confirm, (page, text)


def test_client_intents():
    i, p = intent("home", "Book for Ravi, ear pain")
    assert i == "book" and p["member_id"] == 7 and p["opd_code"] == "ENT" and p["complaint"]
    assert intent("home", "kaan me dard hai")[0] == "book"                     # a complaint alone books
    assert intent("home", "सुनीता के लिए बुकिंग, घुटने में दर्द")[1]["member_id"] == 8
    for text in ("where is my turn", "मेरा नंबर कब आएगा", "meri baari kab aayegi", "আমার টোকেন"):
        assert intent("home", text)[0] == "my_turn", text
    for text in ("ambulance", "emergency", "एम्बुलेंस भेजो", "অ্যাম্বুলেন্স", "ஆம்புலன்ஸ்", "ایمبولینس"):
        assert intent("home", text)[0] == "emergency", text
    # a red flag is an emergency, never a booking
    assert intent("home", "book for papa, seene mein dard aur saans phool rahi hai")[0] == "emergency"
    assert intent("home", "phir se bolo")[0] == "repeat" and intent("home", "repeat")[0] == "repeat"


def test_counter_pharmacy_desk_admin_intents():
    assert intent("counter", "confirm") == ("confirm", {})
    assert intent("counter", "priority senior") == ("priority", {"priority_reason": "SENIOR_60_PLUS"})
    assert intent("counter", "गर्भवती है")[1] == {"priority_reason": "PREGNANT"}
    assert intent("counter", "search 98765 43210") == ("search", {"query": "9876543210"})
    assert intent("pharmacy", "find token 105") == ("find_token", {"token_number": 105})
    assert intent("pharmacy", "टोकन १०५ ढूंढो") == ("find_token", {"token_number": 105})
    assert intent("pharmacy", "find paracetamol") == ("find_medicine", {"query": "paracetamol"})
    assert intent("pharmacy", "दवाई दे दी")[0] == "mark_supplied"
    assert intent("emergency-board", "on the way, 10 minutes") == ("on_the_way", {"trip_status": "ON_THE_WAY",
                                                                                 "eta_minutes": 10})
    assert intent("emergency-board", "रास्ते में है पंद्रह मिनट")[1]["eta_minutes"] == 15
    assert intent("emergency-board", "pahunch gayi")[0] == "arrived"
    assert intent("emergency-board", "১০ মিনিট") == ("set_eta", {"eta_minutes": 10})
    assert intent("control", "how many waiting in ortho") == ("how_many_waiting", {"opd_code": "ORTHO"})
    assert intent("control", "कितने मरीज़ इंतज़ार कर रहे हैं") == ("how_many_waiting", {"opd_code": None})
    assert intent("control", "average wait today")[0] == "average_wait"
    assert intent("control", "any emergencies")[0] == "any_emergencies"


def test_yes_no_reply_and_public_emergency_page():
    for t in ("yes", "haan ji", "हाँ", "হ্যাঁ", "ஆம்", "ہاں"):
        assert match(t, "doctor", "X", expect="yes_no").intent == "yes", t
    for t in ("no", "nahi", "नहीं", "cancel", "না"):
        assert match(t, "doctor", "X", expect="yes_no").intent == "no", t
    assert match("hmm", "doctor", "X", expect="yes_no").intent == "unknown"
    r = match("House 4, Station Road, near the water tank", "emergency", None)
    assert r.intent == "dictate_address" and "Station Road" in r.params["text"]


def test_tokens_keep_every_script_and_native_digits():
    assert "অ্যাম্বুলেন্স" in tokens("অ্যাম্বুলেন্স ডাকুন")
    assert "105" in tokens("टोकन १०५") and "10" in tokens("১০ মিনিট")
    assert "dont" in tokens("Don't call next")


# --------------------------------------------------------------------------- API (DEMO_MODE)


def post(client, page, text=None, headers=None, file=False, **data):
    files = {"file": ("c.wav", wav_bytes(), "audio/wav")} if file else None
    return client.post("/api/voice/command", data={"page": page, "lang": "en", **({"text": text} if text else {}),
                                                   **data}, files=files, headers=headers or {})


def test_api_demo_mode_audio_uses_hint_as_transcript(client):
    r = post(client, "doctor", "call next", headers=auth(client, "D0001"), file=True)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["transcript"] == "call next" and body["stt"]["engine"] == "demo-mock"
    assert body["intent"] == "call_next" and body["needs_confirm"] is True
    assert body["confirm_text"]["key"] == "Call the next patient?" and "Call next" in body["examples"]


def test_api_role_gating(client):
    assert post(client, "doctor", "call next").status_code == 401
    assert post(client, "doctor", "call next", headers=auth(client, "S0001")).status_code == 403
    assert post(client, "counter", "confirm", headers=auth(client, "S0002")).status_code == 403
    assert post(client, "counter", "confirm", headers=auth(client, "A0001")).status_code == 200
    assert post(client, "nowhere", "x", headers=auth(client, "A0001")).status_code == 422
    # the public emergency page needs no login
    r = post(client, "emergency", "12 Station Road near the temple")
    assert r.status_code == 200 and r.json()["intent"] == "dictate_address"


def test_api_patient_my_turn_speaks_position(client):
    h = auth(client, "C0001")
    assert post(client, "home", "where is my turn", headers=h).json()["speak"]["key"] == \
        "You have no visits waiting today."
    client.post("/api/web/submit", headers=h, json={"phone": "9876500001", "patient_name": "Demo Patient",
                                                    "patient_age": 40, "complaint": "kaan me dard hai"})
    sp = post(client, "home", "mera number kab aayega", headers=h).json()["speak"]
    assert sp["key"] == "{who}: booked. Please check in at the registration counter."
    assert sp["vars"]["who"] == "Demo Patient"


def test_api_admin_spoken_answers(client):
    walkin_token(client, "ghutne me dard", opd="ORTHO")
    h = auth(client, "A0001")
    sp = post(client, "control", "how many waiting in ortho", headers=h).json()["speak"]
    assert sp == {"key": "{n} patients waiting in {dept}.", "vars": {"n": 1, "dept": "ORTHO"}}
    assert post(client, "control", "any emergencies", headers=h).json()["speak"]["key"] == "No active emergencies."
    assert post(client, "control", "average wait", headers=h).json()["speak"]["key"] == "No waiting data yet today."


def test_api_confirmation_reply_and_bad_audio(client):
    h = auth(client, "S0003")
    assert post(client, "emergency-board", "haan", headers=h, expect="yes_no").json()["intent"] == "yes"
    r = client.post("/api/voice/command", data={"page": "emergency-board"}, headers=h,
                    files={"file": ("x.bin", b"not audio at all", "application/octet-stream")})
    assert r.status_code == 415
