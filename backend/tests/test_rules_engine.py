"""50+ Hinglish / Hindi / Devanagari / English red-flag and OPD routing cases."""
import pytest

from app.services import rules_engine as rules

RED_FLAGS = [
    # chest
    ("chest me bhaari pan, saans phool rahi", "CHEST_PAIN"),
    ("seene mein dard ho raha hai", "CHEST_PAIN"),
    ("sine me dard", "CHEST_PAIN"),
    ("chhati mein jakdan hai", "CHEST_PAIN"),
    ("chaati me dard subah se", "CHEST_PAIN"),
    ("chest pain since morning", "CHEST_PAIN"),
    ("lagta hai heart attack aa raha hai", "CHEST_PAIN"),
    ("सीने में दर्द हो रहा है", "CHEST_PAIN"),
    ("छाती में दर्द और पसीना", "CHEST_PAIN"),
    ("सीने mein bhaari pan", "CHEST_PAIN"),
    ("dil ka daura pada tha shayad", "CHEST_PAIN"),
    # breathing
    ("saans lene mein dikkat", "BREATHING"),
    ("sans phool rahi hai", "BREATHING"),
    ("shwas nahi aa rahi", "BREATHING"),
    ("dum ghut raha hai", "BREATHING"),
    ("breathless since night", "BREATHING"),
    ("सांस फूल रही है", "BREATHING"),
    ("साँस लेने में दिक्कत", "BREATHING"),
    ("shortness of breath", "BREATHING"),
    # stroke / neuro
    ("papa behosh ho gaye", "STROKE_NEURO"),
    ("achanak faint ho gayi", "STROKE_NEURO"),
    ("lakwa maar gaya lagta hai", "STROKE_NEURO"),
    ("chehra tedha ho gaya", "STROKE_NEURO"),
    ("bol nahi pa rahe hain", "STROKE_NEURO"),
    ("daura pad raha hai baar baar", "STROKE_NEURO"),
    ("seizure aaya tha", "STROKE_NEURO"),
    ("बेहोश हो गए", "STROKE_NEURO"),
    ("लकवा मार गया", "STROKE_NEURO"),
    ("seedhi se gir gaye", "STROKE_NEURO"),
    # bleeding / trauma
    ("bahut khoon beh raha hai", "BLEEDING_TRAUMA"),
    ("heavy bleeding ho rahi", "BLEEDING_TRAUMA"),
    ("khoon nahi ruk raha", "BLEEDING_TRAUMA"),
    ("road accident hua hai", "BLEEDING_TRAUMA"),
    ("sar mein chot lagi", "BLEEDING_TRAUMA"),
    ("खून बह रहा है", "BLEEDING_TRAUMA"),
    ("khoon ki ulti hui", "BLEEDING_TRAUMA"),
    # pregnancy
    ("pet mein tez dard pregnant hoon", "PREGNANCY_EMERGENCY"),
    ("garbhvati hai aur khoon aa raha", "PREGNANCY_EMERGENCY"),
    ("pregnancy bleeding", "PREGNANCY_EMERGENCY"),
    # paediatric
    ("baccha behosh ho gaya", "STROKE_NEURO"),
    ("baccha neela pad gaya", "PAEDIATRIC_EMERGENCY"),
    ("बच्चा नीला पड़ गया", "PAEDIATRIC_EMERGENCY"),
    ("chamki bukhar hai bacche ko", "PAEDIATRIC_EMERGENCY"),
    ("bacche ki tezi se saans chal rahi", "BREATHING"),
    # poison / bites / burns
    ("zeher kha liya", "POISON_BITE_BURN"),
    ("saap ne kaata", "POISON_BITE_BURN"),
    ("haath jal gaya", "POISON_BITE_BURN"),
]

NOT_RED = [
    "ghutne mein teen din se dard hai",
    "mujhe bukhar aur khansi hai",
    "blood pressure bahut high rehta hai",
    "kaan mein dard aur sunai kam",
    "pet mein dard aur dast",
    "kamar dard 5 din se",
    "sar dard aur jukam",
    "bacche ko teeka lagwana hai",
    "periods mein dard",
    "sugar ki dawai khatam ho gayi",
    "gala kharab hai",
    "neeli line kahan hai",
]

ROUTES = [
    ("ghutne mein teen din se dard hai", None, None, "ORTHO"),
    ("knee pain while climbing stairs", None, None, "ORTHO"),
    ("kamar dard bahut hai", None, None, "ORTHO"),
    ("pair mein moch aa gayi", None, None, "ORTHO"),
    ("हड्डी में दर्द", None, None, "ORTHO"),
    ("kaan mein dard", None, None, "ENT"),
    ("naak band hai, sinus", None, None, "ENT"),
    ("aawaz baith gayi", None, None, "ENT"),
    ("sunai kam deta hai", None, None, "ENT"),
    ("गला खराब", None, None, "ENT"),
    ("periods time pe nahi aa rahe", None, None, "GYN"),
    ("main pregnant hoon checkup", None, None, "GYN"),
    ("mahavari mein dard", None, None, "GYN"),
    ("pet dard mahila", None, None, "GYN"),
    ("bacche ko teeka lagwana hai", None, None, "PAED"),
    ("bukhar hai", None, 6, "PAED"),
    ("kaan mein dard", None, 10, "PAED"),
    ("bukhar aur khansi", None, None, "MED"),
    ("sugar badh gayi", None, None, "MED"),
    ("pet mein dard aur ulti", None, None, "MED"),
    ("कमजोरी और चक्कर", None, None, "MED"),
    ("", "haddi", None, "ORTHO"),
    ("", "mahila", None, "GYN"),
    ("", "ent", None, "ENT"),
    ("kuch samajh nahi aa raha", None, None, "MED"),
    # spoken words beat a tapped category; "kuch aur" (other) is not a vote for MED
    ("my ears hurt", "other", None, "ENT"),
    ("kaan mein dard hai", "other", None, "ENT"),
    ("मेरे कान में दर्द है", "other", None, "ENT"),
    ("मेरे कान में दर्द है", "pet", None, "ENT"),
    ("ghutne mein dard", "bukhar", None, "ORTHO"),
    ("", "other", None, "MED"),
    ("dard hai", "ent", None, "ENT"),
]


def test_tapped_category_that_contradicts_speech_is_flagged_for_review():
    r = rules.route_opd("मेरे कान में दर्द है", "pet")
    assert r.opd == "ENT" and r.needs_review
    agree = rules.route_opd("kaan mein dard", "ent")
    assert agree.opd == "ENT" and not agree.needs_review


@pytest.mark.parametrize("text,rule", RED_FLAGS)
def test_red_flags_detected(text, rule):
    res = rules.detect_red_flags(text)
    assert res.is_red_flag, f"missed red flag: {text!r} -> {rules.normalize_text(text)!r}"
    assert rule in res.rule_ids
    assert res.triggers


@pytest.mark.parametrize("text", NOT_RED)
def test_routine_complaints_not_flagged(text):
    assert not rules.detect_red_flags(text).is_red_flag, rules.detect_red_flags(text).triggers


@pytest.mark.parametrize("text,category,age,opd", ROUTES)
def test_opd_routing(text, category, age, opd):
    assert rules.route_opd(text, category, age).opd == opd


def test_case_count_at_least_50():
    assert len(RED_FLAGS) + len(NOT_RED) + len(ROUTES) >= 50


def test_ambiguous_or_conflicting_routes_to_med_with_review():
    r = rules.route_opd("kuch theek nahi lag raha")
    assert r.opd == "MED" and r.needs_review
    r = rules.route_opd("ghutne mein dard aur kaan mein dard")  # ORTHO vs ENT conflict
    assert r.opd == "MED" and r.needs_review


def test_normalisation_collapses_variants_and_scripts():
    assert rules.normalize_text("Seene MEIN dard!!") == rules.normalize_text("sine me dard") == "seena me dard"
    assert rules.normalize_text("सीने में दर्द") == "seena me dard"
    assert rules.normalize_text("साँस") == rules.normalize_text("सांस") == "saans"
    assert rules.normalize_text("३ दिन") == "3 din"


def test_closed_safety_answer_triggers_red_flag():
    res = rules.detect_red_flags("ghutne mein dard", answers={"safety": "yes"})
    assert res.is_red_flag and "SAFETY_SCREEN" in res.rule_ids
    assert not rules.detect_red_flags("ghutne mein dard", answers={"safety": "no"}).is_red_flag


def test_dual_pass_source_labels():
    raw = rules.detect_red_flags("chest pain")
    none = rules.RedFlagResult()
    assert rules.red_flag_source(raw, None) == "RAW_RULES"
    assert rules.red_flag_source(raw, raw) == "BOTH"
    assert rules.red_flag_source(none, raw) == "LLM_RULES"
    assert rules.red_flag_source(none, none) is None


def test_age_and_duration_extraction():
    assert rules.extract_age("umar 62 saal, ghutne mein dard 3 din se") == 62
    assert rules.extract_age("meri age 45 years") == 45
    assert rules.extract_age("3 saal se dard") is None
    assert rules.extract_duration("ghutne mein teen din se dard") == "3 din"
    assert rules.extract_duration("aaj se bukhar") == "aaj se"
