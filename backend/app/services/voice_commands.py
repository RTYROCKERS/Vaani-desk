"""Voice commands: transcript → ONE intent, deterministically (keywords / regex per language; no LLM decides).

Style of services/voice_answers.py: English, Hindi (Devanagari) and Hinglish work fully; the other ten UI
languages have their common words for the core intents. Anything unclear, or two different actions in one
sentence, or a negated action ("mat bulao", "don't call") → no action: the UI says "Sorry, I didn't understand"
and shows the example phrases (every voice action also has a button).

Replies are i18n keys + variables ({"key": "...", "vars": {...}}) so the browser speaks them in the page language.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any

from . import rules_engine as rules
from . import voice_answers

# --------------------------------------------------------------------------- tokens


_SPLIT = re.compile(r"[\s,.!?।॥;:\"“”()\[\]{}/\\|+*=<>…–—-]+")
# native digits of every Indian script (+ Urdu / Arabic-Indic) → ASCII
_DIGIT_BASES = (0x966, 0x9E6, 0xA66, 0xAE6, 0xB66, 0xBE6, 0xC66, 0xCE6, 0xD66, 0x6F0, 0x660)
_DIGITS = {base + i: ord("0") + i for base in _DIGIT_BASES for i in range(10)}


def tokens(text: str | None) -> list[str]:
    """Words of every script (rules.canonical_tokens keeps only Latin + Devanagari), plus the canonical Hinglish /
    Hindi forms of the rules engine (so 'seene' == 'seena', nukta-free Hindi)."""
    if not text:
        return []
    t = unicodedata.normalize("NFC", text).translate(_DIGITS).lower().replace("’", "'")
    raw = [w.strip("'") for w in _SPLIT.split(t) if w.strip("'")]
    raw = [w.replace("'", "") for w in raw]  # don't → dont
    out = list(dict.fromkeys(raw + rules.canonical_tokens(text)))
    return out[:200]


_DEVA_CONS = dict(zip("कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसह",
                      ["k", "kh", "g", "gh", "n", "ch", "chh", "j", "jh", "n", "t", "th", "d", "dh", "n", "t", "th",
                       "d", "dh", "n", "p", "ph", "b", "bh", "m", "y", "r", "l", "v", "sh", "sh", "s", "h"]))


def skeleton(word: str) -> str:
    """Rough consonant skeleton, the same for 'Sunita' and 'सुनीता', 'Ravi' and 'रवि' (for family-name matching)."""
    w = "".join(_DEVA_CONS.get(ch, ch) for ch in unicodedata.normalize("NFC", word.lower()).replace("़", ""))
    w = re.sub(r"[^a-z]", "", w).replace("w", "v").replace("f", "p").replace("q", "k").replace("z", "j")
    w = re.sub(r"[aeiouh]", "", w)
    return re.sub(r"(.)\1+", r"\1", w)


def name_matches(name: str, toks: set[str]) -> bool:
    skel = {skeleton(t) for t in toks if len(t) > 1}
    return any(len(sk) >= 2 and sk in skel for sk in (skeleton(w) for w in tokens(name)))


def _has(toks: set[str], words: set[str]) -> bool:
    return bool(toks & words)


def _phrase(norm: str, phrases: tuple[str, ...]) -> bool:
    return any(f" {p} " in norm for p in phrases)


# --------------------------------------------------------------------------- vocab (lower-case; any script)

YES = voice_answers._YES - {"hai", "ji"} | {
    "haan", "han", "yes", "ok", "okay", "हाँ", "हां", "हा", "जी", "ठीक", "হ্যাঁ", "হয়", "होय", "ஆம்", "சரி", "అవును",
    "సరే", "હા", "ಹೌದು", "ಸರಿ", "അതെ", "ശരി", "ਹਾਂ", "ਜੀ", "ହଁ", "ହଁ", "ہاں", "جی", "confirm", "do", "karo", "करो",
    "kar", "कर", "go"}
NO = voice_answers._NO | {"नहीं", "नही", "मत", "cancel", "রাখুন", "না", "नाही", "இல்லை", "வேண்டாம்", "కాదు", "వద్దు",
                          "ના", "ಇಲ್ಲ", "ಬೇಡ", "ഇല്ല", "വേണ്ട", "ਨਹੀਂ", "ନା", "نہیں", "رکو", "ruko", "रुको", "stop"}
NEGATION = {"dont", "mat", "मत", "never", "வேண்டாம்", "వద్దు", "ಬೇಡ", "വേണ്ട", "مت"}

NEXT = {"next", "agla", "agle", "agli", "अगला", "अगले", "अगली", "পরের", "পরবর্তী", "পৰৱৰ্তী", "पुढचा", "पुढील",
        "अடுத்த", "அடுத்து", "அடுத்த", "తదుపరి", "తర్వాతి", "આગળ", "આગલા", "આગલું", "ಮುಂದಿನ", "അടുത്ത", "ਅਗਲਾ", "ਅਗਲੇ",
        "ପରବର୍ତ୍ତୀ", "اگلا", "اگلے"}
CALL = {"call", "bulao", "bulaiye", "bulana", "बुलाओ", "बुलाइए", "बुलाएं", "ডাকুন", "ডাকো", "बोलवा", "அழை",
        "అలరు", "పిలవండి", "બોલાવો", "ಕರೆ", "ವിളി", "വിളിക്കൂ", "ਬੁਲਾਓ", "ଡାକନ୍ତୁ", "بلاؤ", "بلائیں", "patient", "मरीज"}
ABSENT = {"absent", "missing", "गैरहाजिर", "अनुपस्थित", "अनुपस्थिति", "গরহাজির", "অনুপস্থিত", "गैरहजर",
          "இல்லை", "హాజరుకాలేదు", "ગેરહાજર", "ಗೈರು", "ഹാജരില്ല", "ਗੈਰਹਾਜ਼ਰ", "ଅନୁପସ୍ଥିତ", "غیرحاضر"}
ABSENT_PHRASES = ("nahi aaya", "nahi aayi", "nahi aaye", "नहीं आया", "नहीं आई", "नहीं आए", "not here", "no show",
                  "not present", "nahi hai")
REFER = {"refer", "refer to", "bhejo", "bhejiye", "भेजो", "भेजिए", "रेफर", "রেফার", "পাঠান", "पाठवा", "அனுப்பு",
         "పంపండి", "મોકલો", "ಕಳುಹಿಸಿ", "അയയ്ക്കൂ", "ਭੇਜੋ", "ପଠାନ୍ତୁ", "بھیجو", "ریفر"}
PAUSE = {"pause", "break", "ब्रेक", "chai", "चाय", "विराम", "বিরতি", "विश्रांती", "இடைவேளை", "విరామం", "વિરામ",
         "ವಿರಾಮ", "ഇടവേള", "ਬ੍ਰੇਕ", "ବିରତି", "وقفہ", "بریک"}
RESUME = {"resume", "back", "start", "shuru", "wapas", "वापस", "शुरू", "চালু", "সুরু", "सुरू", "தொடங்கு",
          "ప్రారంభించు", "શરૂ", "ಪ್ರಾರಂಭ", "തുടങ്ങുക", "ਸ਼ੁਰੂ", "ଆରମ୍ଭ", "شروع", "واپس"}
NOTE = {"note", "likho", "likhiye", "लिखो", "लिखिए", "नोट", "prescription", "पर्चा", "লিখুন", "लिहा", "எழுது",
        "రాయండి", "લખો", "ಬರೆಯಿರಿ", "എഴുതൂ", "ਲਿਖੋ", "ଲେଖନ୍ତୁ", "لکھو", "نوٹ"}
CONFIRM = {"confirm", "pakka", "पक्का", "कन्फर्म", "token do", "issue"}
PRIORITY = {"priority", "प्राथमिकता", "प्रायोरिटी", "পূর্বাধিকার", "प्राधान्य", "முன்னுரிமை", "ప్రాధాన్యత",
            "પ્રાથમિકતા", "ಆದ್ಯತೆ", "മുൻഗണന", "ਤਰਜੀਹ", "ପ୍ରାଥମିକତା", "ترجیح"}
SENIOR = {"senior", "old", "elderly", "budhe", "buzurg", "बुजुर्ग", "बूढ़े", "बुढे", "वरिष्ठ", "বয়স্ক", "ज्येष्ठ",
          "முதியவர்", "వృద్ధులు", "વૃદ્ધ", "ಹಿರಿಯ", "പ്രായമായ", "ਬਜ਼ੁਰਗ", "ବୟସ୍କ", "بزرگ"}
PREGNANT = {"pregnant", "garbhvati", "garbhwati", "गर्भवती", "pregnancy", "গর্ভবতী", "गरोदर", "கர்ப்பிணி",
            "గర్భిణి", "ગર્ભવતી", "ಗರ್ಭಿಣಿ", "ഗർഭിണി", "ਗਰਭਵਤੀ", "ଗର୍ଭବତୀ", "حاملہ"}
SEARCH = {"search", "find", "dhundo", "dhoondo", "खोजो", "ढूंढो", "ढूँढो", "खोजें", "lookup", "খুঁজুন", "शोधा",
          "தேடு", "వెతకండి", "શોધો", "ಹುಡುಕಿ", "തിരയുക", "ਲੱਭੋ", "ଖୋଜନ୍ତୁ", "تلاش", "ڈھونڈو"}
SUPPLIED = {"supplied", "dispensed", "handed", "दे", "दिया", "diya", "de", "done", "ho", "gaya"}
SUPPLIED_PHRASES = ("mark supplied", "de diya", "दे दिया", "दे दी", "de di", "dawai de", "दवाई दे", "supplied",
                    "dispensed", "handed over")
AMBULANCE = {"ambulance", "एम्बुलेंस", "एंबुलेंस", "एम्बुलेन्स", "अॅम्ब्युलन्स", "रुग्णवाहिका", "অ্যাম্বুলেন্স",
             "এম্বুলেন্স", "ஆம்புலன்ஸ்", "అంబులెన్స్", "એમ્બ્યુલન્સ", "ಆಂಬ್ಯುಲೆನ್ಸ್", "ആംബുലൻസ്", "ਐਂਬੂਲੈਂਸ", "ଆମ୍ବୁଲାନ୍ସ",
             "ایمبولینس", "gaadi", "गाड़ी", "गाडी"}
EMERGENCY = {"emergency", "emergencies", "इमरजेंसी", "आपातकाल", "आपत्कालीन", "108", "bachao", "बचाओ", "জরুরি",
             "জৰুৰী", "ইমার্জেন্সি", "அவசரம்", "అత్యవసరం", "ઇમરજન્સી", "ತುರ್ತು", "അടിയന്തരം", "ਐਮਰਜੈਂਸੀ", "ଜରୁରୀ",
             "ایمرجنسی", "بچاؤ"} | AMBULANCE
SEND = {"send", "bhejo", "भेजो", "भेजिए", "dispatch", "assign", "पाठवा", "পাঠান", "அனுப்பு", "పంపండి", "મોકલો",
        "ಕಳುಹಿಸಿ", "അയയ്ക്കൂ", "ਭੇਜੋ", "ପଠାନ୍ତୁ", "بھیجو"}
ON_THE_WAY_PHRASES = ("on the way", "on its way", "raste me", "raste mein", "रास्ते में", "nikal gayi", "निकल गई",
                      "chal padi", "चल पड़ी", "chal padi hai", "pathe", "வழியில்", "దారిలో", "રસ્તામાં", "ದಾರಿಯಲ್ಲಿ",
                      "വഴിയിൽ", "ਰਸਤੇ ਵਿੱਚ", "ବାଟରେ", "راستے میں")
ARRIVED = {"arrived", "reached", "pahunch", "pahunchi", "पहुंच", "पहुँच", "पहुंची", "पहुँची", "पहुंच गई", "পৌঁছেছে",
           "पोहोचली", "வந்தது", "చేరింది", "પહોંચી", "ತಲುಪಿದೆ", "എത്തി", "ਪਹੁੰਚ", "ପହଞ୍ଚିଲା", "پہنچ"}
RESOLVE = {"resolve", "resolved", "close", "closed", "band", "बंद", "khatam", "खत्म", "ख़त्म", "समाप्त", "বন্ধ",
           "முடி", "ముగించు", "બંધ", "ಮುಚ್ಚಿ", "അവസാനിപ്പിക്കൂ", "ਬੰਦ", "ବନ୍ଦ", "بند"}
BOOK = {"book", "booking", "appointment", "बुक", "बुकिंग", "अपॉइंटमेंट", "dikhana", "dikhani", "dikhaana", "दिखाना",
        "दिखानी", "milna", "मिलना", "বুক", "বুকিং", "बुकिंग", "முன்பதிவு", "బుక్", "બુક", "ಬುಕ್", "ബുക്ക്", "ਬੁੱਕ",
        "ବୁକ୍", "بک", "بکنگ"}
TURN = {"turn", "token", "baari", "bari", "number", "नंबर", "बारी", "टोकन", "queue", "kitne", "कितने", "position",
        "টোকেন", "পালা", "नंबर", "டோக்கன்", "முறை", "టోకెన్", "వంతు", "ટોકન", "વારો", "ಟೋಕನ್", "ಸರದಿ", "ടോക്കൺ",
        "ഊഴം", "ਟੋਕਨ", "ਵਾਰੀ", "ଟୋକନ୍", "ପାଳି", "ٹوکن", "باری", "নম্বৰ", "পাল"}
REPEAT = {"repeat", "again", "phir", "fir", "dobara", "दोबारा", "फिर", "আবার", "আকৌ", "पुन्हा", "மீண்டும்",
          "మళ్ళీ", "ફરી", "ಮತ್ತೆ", "വീണ്ടും", "ਦੁਬਾਰਾ", "ପୁଣି", "دوبارہ", "پھر"}
WAITING = {"waiting", "kitne", "कितने", "many", "count", "मरीज", "patients", "log", "लोग", "queue", "कतार"}
AVERAGE = {"average", "avg", "ausat", "औसत"}
TIME = {"time", "samay", "समय", "kitna", "कितना", "long"}
WAIT = {"wait", "waiting", "intezaar", "intezar", "इंतजार", "इंतज़ार", "प्रतीक्षा"}

DEPT_WORDS: dict[str, set[str]] = {
    "ORTHO": {"ortho", "orthopaedics", "orthopedics", "bone", "bones", "haddi", "हड्डी", "ऑर्थो", "আর্থো", "হাড়",
              "हाड", "எலும்பு", "ఎముక", "હાડકાં", "ಮೂಳೆ", "അസ്ഥി", "ਹੱਡੀ", "ହାଡ଼", "ہڈی"},
    "ENT": {"ent", "ear", "nose", "throat", "kaan", "naak", "gala", "कान", "नाक", "गला", "कान", "কান", "कान",
            "காது", "చెవి", "કાન", "ಕಿವಿ", "ചെവി", "ਕੰਨ", "କାନ", "کان"},
    "GYN": {"gyn", "gynae", "gynaecology", "gynecology", "women", "mahila", "महिला", "स्त्री", "স্ত্রীরোগ", "स्त्रीरोग",
            "மகளிர்", "స్త్రీ", "સ્ત્રી", "ಸ್ತ್ರೀ", "സ്ത്രീ", "ਇਸਤਰੀ", "ସ୍ତ୍ରୀ", "خواتین"},
    "PAED": {"paed", "paediatrics", "pediatrics", "child", "children", "kids", "bachcha", "baccha", "bacche", "बच्चा",
             "बच्चे", "बाल", "শিশু", "बालरोग", "குழந்தை", "పిల్లల", "બાળ", "ಮಕ್ಕಳ", "കുട്ടി", "ਬੱਚਾ", "ଶିଶୁ", "بچہ", "بچے"},
    "MED": {"medicine", "general", "med", "physician", "सामान्य", "मेडिसिन", "মেডিসিন", "औषध", "பொது", "జనరల్",
            "જનરલ", "ಸಾಮಾನ್ಯ", "ജനറൽ", "ਜਨਰਲ", "ସାଧାରଣ", "جنرل"},
}

_NUMBER_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "twelve": 12, "fifteen": 15, "twenty": 20, "twentyfive": 25, "thirty": 30, "forty": 40, "fortyfive": 45,
    "sixty": 60, "das": 10, "pandrah": 15, "pandra": 15, "bees": 20, "pachees": 25, "pachis": 25, "tees": 30,
    "chalis": 40, "paintalis": 45, "dus": 10, "दस": 10, "पंद्रह": 15, "पन्द्रह": 15, "बीस": 20, "पच्चीस": 25,
    "तीस": 30, "चालीस": 40, "पैंतालीस": 45, "पांच": 5, "पाँच": 5, "paanch": 5, "panch": 5, "सात": 7, "आठ": 8,
} | {k: v for k, v in rules._NUM_WORDS.items() if isinstance(v, int)}
MINUTES = {"min", "mins", "minute", "minutes", "minat", "minit", "मिनट", "मिनिट", "मिनिटे", "মিনিট", "நிமிடம்",
           "நிமிடங்கள்", "నిమిషాలు", "నిమిషం", "મિનિટ", "ನಿಮಿಷ", "മിനിറ്റ്", "ਮਿੰਟ", "ମିନିଟ୍", "منٹ"}

# what to say when unsure, per page (English i18n keys; the browser shows / speaks them in the page language)
EXAMPLES: dict[str, list[str]] = {
    "home": ["Book for Ravi, ear pain", "Where is my turn?", "Ambulance", "Repeat"],
    "doctor": ["Call next", "Mark absent", "Refer to ortho", "Pause", "Note: paracetamol twice a day"],
    "counter": ["Confirm", "Next", "Priority senior", "Search 98765 43210"],
    "pharmacy": ["Find token 105", "Find paracetamol", "Mark supplied"],
    "emergency-board": ["Send ambulance", "On the way, 10 minutes", "Arrived", "Resolve"],
    "control": ["How many waiting in ortho?", "Average wait today", "Any emergencies?"],
    "emergency": ["Say the address where the ambulance should come", "Ambulance"],
}
EXAMPLES["admin"] = EXAMPLES["control"]
EXAMPLES["web"] = EXAMPLES["home"]

# which pages a role may command (ADMIN may command every staff page)
PAGE_ROLES: dict[str, tuple[str, ...]] = {
    "home": ("CLIENT",), "web": ("CLIENT",), "doctor": ("DOCTOR",), "counter": ("STAFF",), "pharmacy": ("STAFF",),
    "emergency-board": ("STAFF",), "control": ("ADMIN",), "admin": ("ADMIN",), "emergency": ("PUBLIC",),
}
PAGE_DESK = {"counter": "COUNTER", "pharmacy": "PHARMACY", "emergency-board": "EMERGENCY"}


@dataclass
class Result:
    intent: str
    params: dict[str, Any] = field(default_factory=dict)
    needs_confirm: bool = False
    confirm: dict[str, Any] | None = None
    speak: dict[str, Any] | None = None

    def as_dict(self) -> dict[str, Any]:
        return {"intent": self.intent, "params": self.params, "needs_confirm": self.needs_confirm,
                "confirm_text": self.confirm, "speak": self.speak}


def say(key: str, **vars: Any) -> dict[str, Any]:
    return {"key": key, "vars": vars}


def number(toks: list[str]) -> int | None:
    for t in toks:
        if t.isdigit() and 0 < int(t) <= 240:
            return int(t)
        m = re.fullmatch(r"(\d{1,3})(?:min|mins|minute|minutes|m)", t)
        if m:
            return int(m.group(1))
        if t in _NUMBER_WORDS:
            return int(_NUMBER_WORDS[t])
    return None


def department(toks: set[str]) -> str | None:
    hits = [code for code, words in DEPT_WORDS.items() if toks & words]
    return hits[0] if len(hits) == 1 else None


def yes_no(text: str | None) -> Result:
    toks = set(tokens(text))
    if toks & NO and not toks & {"haan", "yes", "हाँ", "हां"}:
        return Result("no", speak=say("Cancelled."))
    if toks & YES:
        return Result("yes")
    return Result("unknown", speak=say("Please say yes or no."))


def _negated(toks: set[str], norm: str) -> bool:
    return bool(toks & NEGATION) or " do not " in norm


# --------------------------------------------------------------------------- per page


def _common(toks: set[str], norm: str, text: str) -> list[Result]:
    found: list[Result] = []
    if toks & REPEAT and len(toks) <= 4:
        found.append(Result("repeat"))
    return found


def _client(toks: set[str], norm: str, text: str, ctx: dict[str, Any]) -> list[Result]:
    found = []
    red = rules.scan_red_flags(text)
    if toks & EMERGENCY or red.is_red_flag:
        found.append(Result("emergency", speak=say("Opening emergency help. If life is in danger, call 108.")))
        return found  # an emergency always wins: never a booking for chest pain
    if toks & TURN or _phrase(norm, ("kab aayega", "kab aaega", "कब आएगा", "कब आयेगा", "my turn", "how long")):
        found.append(Result("my_turn"))
    understood = voice_answers.understand(text)
    if toks & BOOK or understood["confident"]:
        member = None
        for m in ctx.get("family") or []:
            if name_matches(m["name"], toks - {"for", "ke", "ki", "liye", "लिए", "के", "की", "son", "beta"}) \
                    or set(tokens(m["name"])) & toks - {"for", "ke", "ki", "liye", "लिए", "के", "की"}:
                member = m
                break
        found.append(Result("book", params={"complaint": text.strip()[:500], "opd_code": understood["opd_code"],
                                            "member_id": member["id"] if member else None,
                                            "member_name": member["name"] if member else None},
                            speak=say("Opening the booking form.")))
    return found


def _doctor(toks: set[str], norm: str, text: str) -> list[Result]:
    found = []
    first = (tokens(text) or [""])[0]
    if first in NOTE or _phrase(norm, ("add note", "write down")):
        body = re.sub(r"^\s*\S+[:,]?\s*", "", text.strip(), count=1)
        return [Result("dictate", params={"text": body[:500]}, speak=say("Added to the notes."))]
    if toks & ABSENT or _phrase(norm, ABSENT_PHRASES):
        found.append(Result("mark_absent", needs_confirm=True, confirm=say("Mark this patient absent?")))
    if toks & NEXT or _phrase(norm, ("call next", "next patient", "agla patient", "अगला मरीज")):
        found.append(Result("call_next", needs_confirm=True, confirm=say("Call the next patient?")))
    if toks & REFER:
        dept = department(toks)
        if dept:
            found.append(Result("refer", params={"target_opd": dept}, needs_confirm=True,
                                confirm=say("Refer this patient to {dept}?", dept=dept)))
    if toks & PAUSE:
        found.append(Result("pause", needs_confirm=True, confirm=say("Go on break?")))
    elif toks & RESUME:
        found.append(Result("resume", needs_confirm=True, confirm=say("Back in the OPD?")))
    return found


def _counter(toks: set[str], norm: str, text: str) -> list[Result]:
    found = []
    words = tokens(text)
    if toks & SEARCH:
        q = " ".join(w for w in words if w not in SEARCH)
        digits = re.sub(r"\D", "", q)
        q = digits if len(digits) >= 10 else q
        if q:
            return [Result("search", params={"query": q[:60]}, speak=say("Searching for {q}.", q=q[:60]))]
    if toks & PRIORITY or toks & SENIOR or toks & PREGNANT:
        reason = "SENIOR_60_PLUS" if toks & SENIOR else "PREGNANT" if toks & PREGNANT else None
        if reason:
            found.append(Result("priority", params={"priority_reason": reason},
                                speak=say("Priority set: {reason}.", reason="Senior 60+" if reason == "SENIOR_60_PLUS"
                                          else "Pregnant")))
    if toks & CONFIRM or _phrase(norm, ("theek hai confirm", "token do", "token de do", "टोकन दो")):
        found.append(Result("confirm", needs_confirm=True, confirm=say("Confirm this patient and issue the token?")))
    if toks & NEXT:
        found.append(Result("next", speak=say("Next card.")))
    return found


def _pharmacy(toks: set[str], norm: str, text: str) -> list[Result]:
    words = tokens(text)
    if toks & SEARCH or toks & {"token"}:
        rest = [w for w in words if w not in SEARCH and w not in {"token", "टोकन", "number", "नंबर"}]
        n = next((int(w) for w in rest if w.isdigit()), None)
        if n:
            return [Result("find_token", params={"token_number": n}, speak=say("Looking up token {n}.", n=n))]
        q = " ".join(rest).strip()
        if q:
            return [Result("find_medicine", params={"query": q[:60]}, speak=say("Searching for {q}.", q=q[:60]))]
    if _phrase(norm, SUPPLIED_PHRASES) or toks & {"supplied", "dispensed"}:
        return [Result("mark_supplied", needs_confirm=True, confirm=say("Mark the medicines supplied?"))]
    return []


def _emergency_desk(toks: set[str], norm: str, text: str) -> list[Result]:
    found = []
    minutes = number(tokens(text)) if toks & MINUTES or any(t.isdigit() for t in toks) else None
    if _phrase(norm, ON_THE_WAY_PHRASES):
        params: dict[str, Any] = {"trip_status": "ON_THE_WAY"}
        if minutes:
            params["eta_minutes"] = minutes
        found.append(Result("on_the_way", params=params, needs_confirm=True,
                            confirm=say("Ambulance on the way, {n} minutes?", n=minutes) if minutes
                            else say("Ambulance on the way?")))
    elif toks & ARRIVED:
        found.append(Result("arrived", params={"trip_status": "ARRIVED_AT_PICKUP"}, needs_confirm=True,
                            confirm=say("Mark the ambulance arrived?")))
    elif toks & AMBULANCE and (toks & SEND or len(toks) <= 2):
        params = {"eta_minutes": minutes} if minutes else {}
        found.append(Result("assign_ambulance", params=params, needs_confirm=True, confirm=say("Send an ambulance?")))
    elif minutes and toks & MINUTES:
        found.append(Result("set_eta", params={"eta_minutes": minutes}, needs_confirm=True,
                            confirm=say("Set the arrival time to {n} minutes?", n=minutes)))
    if toks & RESOLVE:
        found.append(Result("resolve", needs_confirm=True, confirm=say("Resolve this emergency?")))
    return found


def _admin(toks: set[str], norm: str, text: str) -> list[Result]:
    found = []
    if toks & EMERGENCY:
        found.append(Result("any_emergencies"))
    elif toks & AVERAGE or (toks & TIME and toks & WAIT):
        found.append(Result("average_wait"))
    elif toks & WAITING or (toks & WAIT and toks & {"how", "many"}):
        found.append(Result("how_many_waiting", params={"opd_code": department(toks)}))
    return found


def _public_emergency(toks: set[str], norm: str, text: str) -> list[Result]:
    """/emergency (no login): anything that is not a command is the pickup address being dictated."""
    if toks & EMERGENCY and len(toks) <= 3:
        return [Result("call_108", speak=say("Calling 108 is the fastest help. Tap the red button."))]
    return [Result("dictate_address", params={"text": text.strip()[:500]}, speak=say("Address added. Check it, then tap Send ambulance."))]


def match(text: str | None, page: str, role: str | None, ctx: dict[str, Any] | None = None,
          expect: str | None = None) -> Result:
    """Transcript → one Result. role None = not logged in (only the public emergency page then)."""
    text = (text or "").strip()
    if expect == "yes_no":
        return yes_no(text)
    toks_list = tokens(text)
    toks = set(toks_list)
    norm = f" {' '.join(toks_list)} "
    if not toks:
        return unknown(page)
    if page == "emergency":
        return _public_emergency(toks, norm, text)[0]
    found = _common(toks, norm, text)
    if page in ("home", "web"):
        found += _client(toks, norm, text, ctx or {})
    elif page == "doctor":
        found += _doctor(toks, norm, text)
    elif page == "counter":
        found += _counter(toks, norm, text)
    elif page == "pharmacy":
        found += _pharmacy(toks, norm, text)
    elif page == "emergency-board":
        found += _emergency_desk(toks, norm, text)
    elif page in ("control", "admin"):
        found += _admin(toks, norm, text)
    actions = {r.intent for r in found}
    if len(actions) != 1:
        return unknown(page)  # nothing, or two different things at once → never guess
    res = found[0]
    if res.needs_confirm and _negated(toks, norm):
        return unknown(page)  # "don't call next" / "mat bulao"
    return res


def unknown(page: str) -> Result:
    return Result("unknown", params={"examples": EXAMPLES.get(page, [])},
                  speak=say("Sorry, I didn't understand. You can say:"))
