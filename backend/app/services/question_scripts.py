"""Fixed, closed Hindi/Hinglish question scripts. No free-form LLM chat with patients — ever."""
from __future__ import annotations

from typing import Any


def _opt(code: str, hi: str, hinglish: str, en: str, icon: str = "") -> dict[str, str]:
    return {"code": code, "label_hi": hi, "label_hinglish": hinglish, "label_en": en, "icon": icon}


YES_NO = [_opt("yes", "हाँ", "Haan", "Yes", "check"), _opt("no", "नहीं", "Nahi", "No", "cross")]

COMMON_QUESTIONS: list[dict[str, Any]] = [
    {
        "id": "category",
        "text_hi": "आपको तकलीफ कहाँ है? पेट, छाती, घुटना/हड्डी, कान-नाक-गला, महिला रोग, या बच्चे के लिए?",
        "text_hinglish": "Aapko takleef kahan hai? Pet, chhaati, ghutna/haddi, kaan-naak-gala, mahila rog, ya bacche ke liye?",
        "options": [
            _opt("pet", "पेट", "Pet", "Stomach", "stomach"),
            _opt("chhati", "छाती", "Chhaati", "Chest", "chest"),
            _opt("haddi", "घुटना / हड्डी", "Ghutna / Haddi", "Bones / joints", "bone"),
            _opt("ent", "कान-नाक-गला", "Kaan-Naak-Gala", "Ear, nose, throat", "ear"),
            _opt("mahila", "महिला रोग", "Mahila rog", "Women's health", "female"),
            _opt("baccha", "बच्चे के लिए", "Bacche ke liye", "For a child", "child"),
            _opt("bukhar", "बुखार / कमजोरी", "Bukhar / Kamzori", "Fever / weakness", "fever"),
            _opt("other", "कुछ और", "Kuch aur", "Something else", "other"),
        ],
    },
    {
        "id": "duration",
        "text_hi": "यह तकलीफ कब से है? आज से, 2–3 दिन से, या एक हफ्ते से ज्यादा?",
        "text_hinglish": "Yeh takleef kab se hai? Aaj se, 2–3 din se, ya ek hafte se zyada?",
        "options": [
            _opt("today", "आज से", "Aaj se", "Since today", "sun"),
            _opt("2_3_days", "2–3 दिन से", "2–3 din se", "2–3 days", "calendar"),
            _opt("week_plus", "एक हफ्ते से ज्यादा", "Ek hafte se zyada", "More than a week", "calendar-plus"),
        ],
    },
    {
        "id": "safety",
        "text_hi": "क्या आपको सीने में दर्द, सांस फूलना, तेज खून बहना, या चक्कर/बेहोशी हो रही है?",
        "text_hinglish": "Kya aapko seene mein dard, saans phoolna, tez khoon behna, ya chakkar/behoshi ho rahi hai?",
        "options": YES_NO,
        "red_flag_codes": {"yes": "Safety screen YES (chest pain / breathlessness / bleeding / fainting)"},
    },
]

FOLLOWUPS: dict[str, list[dict[str, Any]]] = {
    "MED": [{
        "id": "med_fever",
        "text_hi": "क्या बुखार भी है?",
        "text_hinglish": "Kya bukhar bhi hai?",
        "options": YES_NO,
    }],
    "ORTHO": [{
        "id": "ortho_injury",
        "text_hi": "क्या चोट लगी थी, या दर्द धीरे-धीरे शुरू हुआ?",
        "text_hinglish": "Kya chot lagi thi, ya dard dheere-dheere shuru hua?",
        "options": [_opt("injury", "चोट लगी", "Chot lagi", "Injury"), _opt("gradual", "धीरे-धीरे", "Dheere-dheere", "Gradual")],
    }],
    "ENT": [{
        "id": "ent_discharge",
        "text_hi": "क्या कान से पानी या मवाद आ रहा है?",
        "text_hinglish": "Kya kaan se paani ya mawaad aa raha hai?",
        "options": YES_NO,
    }],
    "GYN": [
        {
            "id": "gyn_pregnant",
            "text_hi": "क्या आप गर्भवती हैं?",
            "text_hinglish": "Kya aap garbhvati hain?",
            "options": YES_NO + [_opt("unsure", "पता नहीं", "Pata nahi", "Not sure")],
        },
        {
            "id": "gyn_danger",
            "text_hi": "क्या खून आ रहा है या पेट में बहुत तेज दर्द है?",
            "text_hinglish": "Kya khoon aa raha hai ya pet mein bahut tez dard hai?",
            "options": YES_NO,
            "red_flag_codes": {"yes": "GYN screen YES (bleeding / severe abdominal pain)"},
        },
    ],
    "PAED": [{
        "id": "paed_danger",
        "text_hi": "क्या बच्चा बहुत सुस्त है, दूध/पानी नहीं पी रहा, या सांस तेज चल रही है?",
        "text_hinglish": "Kya baccha bahut sust hai, doodh/paani nahi pee raha, ya saans tez chal rahi hai?",
        "options": YES_NO,
        "red_flag_codes": {"yes": "Paediatric screen YES (lethargic / not feeding / fast breathing)"},
    }],
}

ALL_QUESTIONS: dict[str, dict[str, Any]] = {q["id"]: q for q in COMMON_QUESTIONS}
for _qs in FOLLOWUPS.values():
    for _q in _qs:
        ALL_QUESTIONS[_q["id"]] = _q

CLOSED_KEYS = frozenset(ALL_QUESTIONS)
FREE_TEXT_KEYS = frozenset({"complaint", "notes"})
MAX_FREE_TEXT = 500

CATEGORY_TO_OPD = {"pet": "MED", "chhati": "MED", "haddi": "ORTHO", "ent": "ENT", "mahila": "GYN",
                   "baccha": "PAED", "bukhar": "MED", "other": "MED"}
DURATION_LABELS = {"today": "since today", "2_3_days": "2–3 days", "week_plus": "more than a week"}


def category_to_opd(category: str | None) -> str | None:
    return CATEGORY_TO_OPD.get(category or "")


def get_script(opd: str | None = None) -> dict[str, Any]:
    def strip(q: dict[str, Any]) -> dict[str, Any]:
        return {k: v for k, v in q.items() if k != "red_flag_codes"}

    return {
        "consent": PROMPTS["consent"],
        "questions": [strip(q) for q in COMMON_QUESTIONS],
        "followups": {code: [strip(q) for q in qs] for code, qs in FOLLOWUPS.items() if opd in (None, code)},
        "demographics": ["patient_name", "patient_age", "phone (optional for walk-ins)"],
    }


def validate_answers(answers: dict[str, Any] | None) -> dict[str, str]:
    """Keep only valid closed codes and bounded free text."""
    clean: dict[str, str] = {}
    for key, val in (answers or {}).items():
        if not isinstance(val, (str, int, bool)):
            continue
        sval = str(val).strip()
        if isinstance(val, bool):
            sval = "yes" if val else "no"
        if key in ALL_QUESTIONS:
            codes = {o["code"] for o in ALL_QUESTIONS[key]["options"]}
            if sval.lower() in codes:
                clean[key] = sval.lower()
        elif key in FREE_TEXT_KEYS and sval:
            clean[key] = sval[:MAX_FREE_TEXT]
    return clean


def answer_red_flags(answers: dict[str, Any]) -> list[str]:
    labels = []
    for key, val in answers.items():
        q = ALL_QUESTIONS.get(key)
        if q and isinstance(val, str):
            label = q.get("red_flag_codes", {}).get(val.lower())
            if label:
                labels.append(label)
    return labels


def answers_text(answers: dict[str, Any]) -> str:
    """Human-readable English summary of closed answers (used in fallback briefs)."""
    parts = []
    for key, val in answers.items():
        q = ALL_QUESTIONS.get(key)
        if not q:
            continue
        opt = next((o for o in q["options"] if o["code"] == val), None)
        if opt:
            parts.append(f"{key}: {opt['label_en']}")
    return "; ".join(parts)


def priority_suggestion(age: int | None, answers: dict[str, Any], tokens: list[str] | None = None) -> str | None:
    if age is not None and age >= 60:
        return "SENIOR_60_PLUS"
    if answers.get("gyn_pregnant") == "yes" or (tokens and {"pregnant", "garbhvati"} & set(tokens)):
        return "PREGNANT"
    return None


def readback(transcript: str, answers: dict[str, Any], age: int | None) -> dict[str, str]:
    cat = ALL_QUESTIONS["category"]
    cat_opt = next((o for o in cat["options"] if o["code"] == answers.get("category")), None)
    dur_opt = next((o for o in ALL_QUESTIONS["duration"]["options"] if o["code"] == answers.get("duration")), None)
    bits = []
    if transcript:
        bits.append(f'Aapne kaha: "{transcript.strip()[:160]}".')
    if cat_opt:
        bits.append(f"Takleef: {cat_opt['label_hinglish']}.")
    if dur_opt:
        bits.append(f"{dur_opt['label_hinglish']}.")
    if age:
        bits.append(f"Umar {age} saal.")
    return {"text_hinglish": " ".join(bits) or "Aapki jaankari mil gayi hai."}


PROMPTS: dict[str, str] = {
    "consent": "Aapki awaaz aur jaankari sirf ilaaj ke liye rakhi jaayegi, 30 din mein delete ho jaayegi. "
               "Bina recording ke counter par bhi ja sakte hain.",
    "consent_hi": "आपकी आवाज़ और जानकारी सिर्फ इलाज के लिए रखी जाएगी, 30 दिन में डिलीट हो जाएगी।",
    "kiosk_emergency": "Yeh emergency ho sakti hai. Kripya turant Emergency Ward jaiye, yahan ke staff aapki madad karenge.",
    "kiosk_emergency_hi": "यह इमरजेंसी हो सकती है। कृपया तुरंत इमरजेंसी वार्ड जाइए, यहाँ के स्टाफ आपकी मदद करेंगे।",
    "call_opening": "Namaste, {hospital} OPD seva mein swagat hai. Agar yeh emergency hai toh kripya abhi 108 dial karein.",
    "call_emergency": "Yeh emergency ho sakti hai. Kripya phone rakh kar turant 108 dial karein ya nazdeeki Emergency jaayein.",
    "call_retry": "Maaf kijiye. Kripya beep ke baad apni takleef dobara batayein.",
    "call_escalated": "Dhanyavaad. Hamare staff aapko jaldi call back karenge. Emergency ho toh 108 dial karein.",
    # Devanagari versions for speech (Piper hi_IN and browser hi-IN voices read Devanagari, not romanised Hindi)
    "call_opening_hi": "नमस्ते, {hospital} ओ पी डी सेवा में स्वागत है। अगर यह इमरजेंसी है तो कृपया अभी 108 डायल करें।",
    "call_emergency_hi": "यह इमरजेंसी हो सकती है। कृपया फ़ोन रखकर तुरंत 108 डायल करें या नज़दीकी इमरजेंसी जाएँ।",
    "call_retry_hi": "माफ़ कीजिए। कृपया बीप के बाद अपनी तकलीफ़ दोबारा बताइए।",
    "call_escalated_hi": "धन्यवाद। हमारे स्टाफ़ आपको जल्दी कॉल बैक करेंगे। इमरजेंसी हो तो 108 डायल करें।",
    "web_108": "Emergency Detected — Dial 108 / Go to Nearest Hospital Emergency Now",
}


def call_confirm_prompt(readback_text: str) -> str:
    return (f"{readback_text} Sahi hone par 1 dabayein. Galat hone par 2 dabayein. "
            "Staff callback ke liye 0 dabayein.")


def call_confirm_prompt_hi(transcript: str, age: int | None) -> str:
    said = f"आपने कहा: {transcript}।" if transcript else "माफ़ कीजिए, आवाज़ साफ़ नहीं आई।"
    if age:
        said += f" उम्र {age} साल।"
    return f"{said} सही होने पर 1 दबाइए। गलत होने पर 2 दबाइए। स्टाफ़ कॉल बैक के लिए 0 दबाइए।"


def kiosk_done(ref_number: str) -> dict[str, str]:
    return {
        "text_hinglish": f"Aapki jankari counter par bhej di gayi hai. Counter 1 par jakar number {ref_number} batayein.",
        "text_hi": f"आपकी जानकारी काउंटर पर भेज दी गई है। काउंटर 1 पर जाकर नंबर {ref_number} बताइए।",
    }


def call_booked(ref_code: str, cutoff: str) -> str:
    num = ref_code.split("-")[-1]
    line = f"Aapka reference number {num} hai."
    return f"{line} {line} Kripya {cutoff} se pehle counter par check-in karein."


def call_booked_hi(ref_code: str, cutoff: str) -> str:
    num = ref_code.split("-")[-1]
    line = f"आपका रेफ़रेंस नंबर {num} है।"
    return f"{line} {line} कृपया {cutoff} से पहले काउंटर पर चेक-इन कीजिए।"
