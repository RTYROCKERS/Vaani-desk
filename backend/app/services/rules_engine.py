"""Deterministic text normaliser, red-flag detector and 5-OPD router.

Safety invariant: red-flag rules run on the RAW patient text first (and on any
LLM output later). Rules are proximity matches over canonical tokens so that
Hinglish spelling variants, Devanagari and mixed-script input all hit the same
rule. The rule list must be reviewed and signed off by a named hospital doctor.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from itertools import product
from typing import Any

from . import question_scripts

# --------------------------------------------------------------------------- normalisation

_DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")
_NUKTA = "़"
_KEEP = re.compile(r"[^a-z0-9ऀ-ॣ०-ॿ]+")  # drops danda (0964/0965) and punctuation
_APOSTROPHES = re.compile(r"['’`]")
MAX_TOKENS = 600

# Devanagari word -> canonical romanised token
DEVANAGARI_WORDS: dict[str, str] = {
    "सीने": "seena", "सीना": "seena", "सीनें": "seena", "छाती": "chhati", "में": "me", "मे": "me", "मैं": "me",
    "दर्द": "dard", "सांस": "saans", "श्वास": "saans", "स्वास": "saans", "फूल": "phool", "फूलना": "phool",
    "फूलती": "phool", "फूले": "phool", "लेने": "lene", "लेना": "lene", "दिक्कत": "dikkat", "तकलीफ": "taklif",
    "परेशानी": "dikkat", "भारी": "bhaari", "भारीपन": "bhaari", "जकडन": "jakdan", "दबाव": "dabav",
    "बेहोश": "behosh", "बेहोशी": "behosh", "लकवा": "lakwa", "चेहरा": "chehra", "चेहरे": "chehra", "टेढा": "tedha",
    "टेढी": "tedha", "मुंह": "muh", "मुह": "muh", "बोल": "bol", "नहीं": "nahi", "नही": "nahi",
    "पा": "pa", "पाते": "pa", "पाती": "pa", "पाता": "pa", "दौरा": "daura", "दौरे": "daura", "गिर": "gir",
    "गिरे": "gir", "गिरा": "gir", "गिरी": "gir", "गए": "gaye", "गये": "gaye", "गया": "gaya", "गयी": "gayi", "गई": "gayi",
    "खून": "khoon", "रक्त": "khoon", "बह": "beh", "बहना": "beh", "बहुत": "bahut", "ज्यादा": "zyada", "रहा": "raha",
    "रही": "rahi", "रहे": "rahe", "रुक": "ruk", "रुकता": "ruk", "रुकती": "ruk", "रुका": "ruk", "सिर": "sar", "सर": "sar",
    "चोट": "chot", "गर्भवती": "garbhvati", "गर्भ": "garbhvati", "तेज": "tez", "पेट": "pet", "बच्चा": "baccha",
    "बच्चे": "baccha", "बच्ची": "baccha", "बच्चों": "baccha", "बेटा": "beta", "बेटी": "beti", "नीला": "neela",
    "नीले": "neela", "पड": "pad", "पडा": "pada", "पडे": "pade", "पडी": "padi", "चमकी": "chamki", "जहर": "zeher",
    "सांप": "saap", "काटा": "kaata", "काट": "kaata", "डसा": "dasa", "दिल": "dil", "घुटना": "ghutna", "घुटने": "ghutna",
    "घुटनों": "ghutna", "घुटन": "ghut", "घुट": "ghut", "दम": "dum", "हड्डी": "haddi", "कमर": "kamar", "कान": "kaan",
    "नाक": "naak", "गला": "gala", "गले": "gala", "बुखार": "bukhar", "ज्वर": "bukhar", "खांसी": "khansi",
    "उल्टी": "ulti", "दस्त": "dast", "चक्कर": "chakkar", "कमजोरी": "kamzori", "महिला": "mahila", "माहवारी": "mahavari",
    "पीरियड": "periods", "पीरियड्स": "periods", "डिलीवरी": "delivery", "प्रसव": "delivery", "टीका": "teeka",
    "टीके": "teeka", "शुगर": "sugar", "बीपी": "bp", "आवाज": "aawaz", "बैठ": "baith", "बैठी": "baith", "सुनाई": "sunai",
    "कम": "kam", "मोच": "moch", "पैर": "pair", "जोडों": "jodon", "जोड": "jodon", "तीन": "teen", "दो": "do", "एक": "ek",
    "चार": "chaar", "पांच": "paanch", "दिन": "din", "दिनों": "din", "से": "se", "हफ्ते": "hafte", "हफ्ता": "hafte",
    "महीने": "mahine", "महीना": "mahine", "साल": "saal", "वर्ष": "saal", "उम्र": "umar", "उमर": "umar",
    "सूजन": "soojan", "जलन": "jalan", "एक्सीडेंट": "accident", "दुर्घटना": "accident", "मिर्गी": "mirgi",
    "आज": "aaj", "कल": "kal", "और": "aur", "है": "hai", "हैं": "hai", "हो": "ho", "का": "ka", "की": "ki", "के": "ke",
    "सुस्त": "sust", "जल": "jal", "जला": "jal", "जली": "jal", "आत्महत्या": "khudkushi", "खुदकुशी": "khudkushi",
    "गर्दन": "gardan", "कंधा": "kandha", "कंधे": "kandha", "गठिया": "gathiya", "जुकाम": "jukam", "सर्दी": "sardi",
    "टॉन्सिल": "tonsils", "बच्चेदानी": "garbhashay", "शिशु": "shishu", "नवजात": "navjat", "स्त्री": "stri", "रोग": "rog",
    "सीढी": "seedhi", "सीढियां": "seedhi", "चढने": "chadhne", "चढना": "chadhne", "चलने": "chalne", "सफेद": "safed", "पानी": "pani", "मवाद": "mawad", "अटक": "atak", "रुकना": "ruk", "आ": "aa",
}

# romanised spelling variant -> canonical token
_VARIANT_GROUPS: dict[str, tuple[str, ...]] = {
    "me": ("mein", "mai", "main", "mei", "mien", "mey", "men"),
    "seena": ("seene", "sine", "sina", "seeney", "sene", "seenay", "seene", "sinay", "seenaa"),
    "chhati": ("chhaati", "chaati", "chati", "chhatee", "chhatti", "chaati", "chhaatee"),
    "saans": ("sans", "saas", "sas", "shwas", "swas", "shvas", "swaas", "shwaas", "saansh", "sanse", "saanse", "saans"),
    "dard": ("dardh", "durd", "darad", "dardd", "dared"),
    "phool": ("phul", "fool", "ful", "phoolna", "phoolti", "phulna", "phulti", "phool", "phoolne", "phoolta", "phulta", "foolna", "fulna"),
    "bhaari": ("bhari", "bhaaripan", "bharipan", "bhaaree", "bharee", "bhaaripann", "bharipann"),
    "khoon": ("khun", "khoon", "khoun", "kun", "khooon"),
    "behosh": ("behos", "behoshi", "beosh", "behoshh", "behosi", "behosh"),
    "lakwa": ("lakva", "laqwa", "lakua", "lakwaa"),
    "daura": ("dora", "daure", "dauraa", "dauda"),
    "ghutna": ("ghutne", "ghutno", "ghootna", "ghutney", "ghutnon", "ghootne", "gutna", "gutne"),
    "ghut": ("ghutan", "ghutn", "ghuttan"),
    "haddi": ("hadi", "haddiyon", "haddiyan", "hadiyon", "hadd"),
    "kaan": ("kan", "kaano", "kanon", "kaanon"),
    "naak": ("nak", "naakh"),
    "gala": ("gale", "galaa", "galey"),
    "baccha": ("bachcha", "bacha", "bachha", "bacche", "bachche", "bachhe", "bachchi", "bacchi", "bachi", "bachhi",
               "bachon", "bacchon", "bachchon", "bache", "bachchaa"),
    "bukhar": ("bukhaar", "bhukhar", "bukar", "bukhhar", "bukhaar"),
    "khansi": ("khaansi", "khasi", "khaasi", "khansee"),
    "garbhvati": ("garbhwati", "garbhavati", "garbvati", "garbhawati"),
    "pregnant": ("pregnent", "pragnent", "preganant", "pregnet", "pragnant", "prengnant"),
    "chot": ("chhot", "chott", "chotein", "chote"),
    "sar": ("sir", "sarr", "sirr"),
    "tedha": ("terha", "tedhi", "terhi", "teda", "tedhaa"),
    "ulti": ("ulty", "ultee", "ultiyan", "ultiyaan"),
    "neela": ("nila", "neela", "neelaa", "nilaa"),
    "tez": ("tej", "tezi", "teji", "tezz"),
    "nahi": ("nahin", "nai", "nhi", "nahee", "nahiin", "nahii", "nahi"),
    "ruk": ("rukh", "ruka", "rukta", "rukti", "rukna", "rukte"),
    "beh": ("bah", "behna", "bahna", "beh", "behta", "bahta", "behti", "bahti"),
    "pa": ("paa", "paate", "paati", "paata", "pate"),
    "bol": ("bolna", "bolne", "boll"),
    "dum": ("dam",),
    "dikkat": ("dikat", "diqqat", "dikkath", "dikkt", "dikkate", "pareshani"),
    "taklif": ("takleef", "takalif", "taklef", "taqleef", "takleef"),
    "jakdan": ("jakadan", "jakad", "jakdann", "jakran"),
    "gir": ("gire", "gira", "giri", "girr"),
    "zeher": ("zahar", "jahar", "zehar", "jeher", "zaher"),
    "saap": ("sanp", "saanp", "saamp"),
    "kaata": ("kata", "kaat", "kaatna", "kaati", "kati"),
    "dasa": ("dasaa", "dasna"),
    "zyada": ("jyada", "jada", "zada", "jyaada", "zyaada", "jiyada"),
    "bahut": ("bohot", "bahot", "bohat", "bhaut", "bahoot", "bhot"),
    "pet": ("paet", "pait", "pett"),
    "kamar": ("kamr", "kamar"),
    "chakkar": ("chakar", "chakker"),
    "kamzori": ("kamjori", "kamzoree", "kamjoree", "kamzor", "kamjor"),
    "mahavari": ("mahwari", "mahawari", "maahvari", "mahvaari"),
    "periods": ("period", "pireds", "piriyad"),
    "teeka": ("tika", "teeke", "tike", "teekakaran", "tikakaran"),
    "aawaz": ("awaz", "awaaz", "aavaz", "aawaaz", "avaz"),
    "baith": ("baithi", "baitha", "beth", "baithe"),
    "sunai": ("sunaai", "sunayi", "sunaee"),
    "moch": ("moach", "mooch"),
    "jodon": ("jodo", "joron", "jodd", "jod"),
    "saal": ("sal", "years", "year", "yrs", "yr", "varsh", "baras", "barsh", "saalki"),
    "umar": ("umr", "umra", "umer", "umar"),
    "din": ("dino", "dinon", "days", "day"),
    "hafte": ("hafta", "haftey", "weeks", "week"),
    "mahine": ("mahina", "mahino", "months", "month"),
    "chehra": ("chehre", "chera", "chehara"),
    "muh": ("munh", "mooh", "mu", "moonh"),
    "accident": ("aksident", "accidant", "ekcident", "accedent", "durghatna"),
    "mirgi": ("mirgee",),
    "dil": ("dill",),
    "chamki": ("chamkee", "chamaki"),
    "pad": ("padh", "par"),
    "pada": ("padha", "para"),
    "khudkushi": ("khudkhushi", "aatmahatya", "atmahatya"),
    "sust": ("susti", "sustt"),
    "jal": ("jala", "jali", "jalaa"),
    "jukam": ("zukam", "jukaam", "zukaam"),
    "soojan": ("sujan", "soojhan", "sujhan"),
    "atak": ("atakna", "atka", "atki"),
    "gaye": ("gae", "gayee"),
    "gayi": ("gai", "gyi"),
    "gaya": ("gya",),
    "lene": ("lena", "leney", "lete"),
    "fever": ("feaver", "fevar"),
    "seedhi": ("sidhi", "seedi", "seedhiyan", "sidhiyan", "seedhiya", "sidi"),
    "chadhne": ("chadhna", "chadne", "chadhte", "chadna", "chadhte"),
    "vomiting": ("vomit", "vomitting", "vommiting"),
}
ROMAN_VARIANTS: dict[str, str] = {v: canon for canon, vs in _VARIANT_GROUPS.items() for v in vs}


def _normalise_devanagari(text: str) -> str:
    text = text.replace(_NUKTA, "").replace("ँ", "ं")  # nukta off, chandrabindu -> anusvara
    return text.replace("‌", "").replace("‍", "")


def canonical_tokens(text: str | None) -> list[str]:
    if not text:
        return []
    t = unicodedata.normalize("NFKC", text).lower().translate(_DEVANAGARI_DIGITS)
    t = _normalise_devanagari(t)
    t = _APOSTROPHES.sub("", t)
    t = _KEEP.sub(" ", t)
    # split digits glued to words ("3din" -> "3 din")
    t = re.sub(r"(\d)([a-zऀ-ॿ])", r"\1 \2", t)
    t = re.sub(r"([a-zऀ-ॿ])(\d)", r"\1 \2", t)
    out: list[str] = []
    for tok in t.split()[:MAX_TOKENS]:
        tok = DEVANAGARI_WORDS.get(tok, tok)
        tok = ROMAN_VARIANTS.get(tok, tok)
        # merge bigrams that would otherwise look like bleeding ("blood pressure" is not bleeding)
        if out and out[-1] == "blood" and tok in _BLOOD_MERGE:
            out[-1] = _BLOOD_MERGE[tok]
            continue
        out.append(tok)
    return out


_BLOOD_MERGE = {"pressure": "bp", "sugar": "sugar", "test": "bloodtest", "report": "bloodtest", "group": "bloodgroup"}


def normalize_text(text: str | None) -> str:
    """Lower-cased, punctuation-free, transliteration-normalised text (stored as intakes.normalized_text)."""
    return " ".join(canonical_tokens(text))


# --------------------------------------------------------------------------- proximity patterns


@dataclass(frozen=True)
class Pattern:
    groups: tuple[frozenset[str], ...]
    window: int = 4  # max index distance between first and last matched token
    boost: int = 0   # extra routing weight for strongly specific keywords

    @property
    def weight(self) -> int:
        return len(self.groups) + self.boost


def P(*groups: str | tuple[str, ...] | set[str], window: int = 4, boost: int = 0) -> Pattern:
    gs = []
    for g in groups:
        if isinstance(g, str):
            g = tuple(g.split("|"))
        gs.append(frozenset(g))
    return Pattern(tuple(gs), window, boost)


def match_pattern(tokens: list[str], pat: Pattern) -> tuple[int, int] | None:
    """Return (start, end) span of the tightest match, or None."""
    positions = []
    for g in pat.groups:
        idx = [i for i, t in enumerate(tokens) if t in g]
        if not idx:
            return None
        positions.append(idx[:25])
    best: tuple[int, int] | None = None
    for combo in product(*positions):
        if len(set(combo)) != len(combo):
            continue
        lo, hi = min(combo), max(combo)
        if hi - lo <= pat.window and (best is None or hi - lo < best[1] - best[0]):
            best = (lo, hi)
    return best


# --------------------------------------------------------------------------- red flags


@dataclass(frozen=True)
class RedFlagRule:
    id: str
    label: str
    patterns: tuple[Pattern, ...]


RED_FLAG_RULES: tuple[RedFlagRule, ...] = (
    RedFlagRule("CHEST_PAIN", "Chest pain / pressure", (
        P("seena|chhati|chest", "dard|pain|bhaari|jakdan|dabav|pressure|heaviness|heavy|tightness|tight|ache|bhaar"),
        P("heart", "attack|pain", window=2),
        P("dil", "dard|daura|attack|pain", window=3),
        P("angina"),
    )),
    RedFlagRule("BREATHING", "Breathing difficulty", (
        P("saans", "phool|ghut|dikkat|taklif|nahi|ruk|tez|problem|kam|atak|difficulty|tang|ukhad"),
        P("dum", "ghut", window=2),
        P("breathless|breathlessness|suffocation|suffocating|choking|wheezing"),
        P("breathing|breathe|breath", "difficulty|problem|trouble|cant|cannot|unable|hard|short|shortness", window=3),
    )),
    RedFlagRule("STROKE_NEURO", "Unconscious / stroke / seizure", (
        P("behosh"),
        P("faint|fainted|fainting|unconscious|unresponsive|collapsed|collapse"),
        P("lakwa|paralysis|paralysed|paralyzed|stroke"),
        P("chehra|muh|face", "tedha|droop|drooping|tilted", window=3),
        P("bol|speak|baat", "nahi|cant|cannot|unable", "pa|paa|raha|rahe|rahi|sakte|sakta|sakti", window=3),
        P("daura|seizure|seizures|fits|convulsion|convulsions|mirgi"),
        P("gir", "gaye|gaya|gayi|pade|pada|padi", window=2),
    )),
    RedFlagRule("BLEEDING_TRAUMA", "Severe bleeding / trauma", (
        P("bahut|zyada|tez|heavy|severe|lagatar", "khoon|bleeding|blood", window=3),
        P("khoon|bleeding|blood", "nahi", "ruk", window=4),
        P("khoon|blood", "beh", window=3),
        P("khoon|blood", "ulti|vomiting|vomit", window=3),
        P("accident"),
        P("sar|head", "chot|injury|fatna|phata|phat", window=3),
        P("haemorrhage|hemorrhage"),
    )),
    RedFlagRule("PREGNANCY_EMERGENCY", "Pregnancy emergency", (
        P("pregnant|garbhvati|pregnancy", "khoon|bleeding|blood|spotting", window=6),
        P("pregnant|garbhvati|pregnancy", "tez|severe|bahut", "dard|pain", window=6),
        P("pregnant|garbhvati|pregnancy", "behosh|daura|fits|seizure", window=6),
    )),
    RedFlagRule("PAEDIATRIC_EMERGENCY", "Paediatric emergency", (
        P("neela|blue", "pad|pada|pade|padi|ho|gaya|gayi|hona", window=2),
        P("chamki"),
        P("baccha|baby|child|infant|shishu|navjat", "sust|limp|lethargic|unresponsive", window=4),
    )),
    RedFlagRule("POISON_BITE_BURN", "Poisoning / snake bite / burns / self-harm", (
        P("zeher|poison|poisoning|pesticide|keetnashak"),
        P("saap|snake", "kaata|dasa|bite|bit|bitten", window=3),
        P("khudkushi|suicide|overdose"),
        P("jal", "gaya|gayi|gaye", window=2),
        P("burn|burns|burnt"),
    )),
)


@dataclass
class RedFlagResult:
    is_red_flag: bool = False
    triggers: list[str] = field(default_factory=list)   # matched phrases (canonical text spans)
    rule_ids: list[str] = field(default_factory=list)

    def merge(self, other: RedFlagResult) -> RedFlagResult:
        trig = list(dict.fromkeys(self.triggers + other.triggers))
        rules = list(dict.fromkeys(self.rule_ids + other.rule_ids))
        return RedFlagResult(bool(trig), trig, rules)


def scan_red_flags(text: str | None) -> RedFlagResult:
    tokens = canonical_tokens(text)
    res = RedFlagResult()
    if not tokens:
        return res
    for rule in RED_FLAG_RULES:
        for pat in rule.patterns:
            span = match_pattern(tokens, pat)
            if span:
                phrase = " ".join(tokens[span[0]: span[1] + 1])
                if phrase not in res.triggers:
                    res.triggers.append(phrase)
                if rule.id not in res.rule_ids:
                    res.rule_ids.append(rule.id)
    res.is_red_flag = bool(res.triggers)
    return res


def detect_red_flags(raw_transcript: str | None, normalized_text: str | None = None,
                     answers: dict[str, Any] | None = None) -> RedFlagResult:
    """Pass 1: raw text, its normalised form, free-text answers and closed safety answers. Flag if ANY matches."""
    res = scan_red_flags(raw_transcript)
    if normalized_text:
        res = res.merge(scan_red_flags(normalized_text))
    if answers:
        free = " ".join(str(v) for k, v in answers.items() if isinstance(v, str) and k not in question_scripts.CLOSED_KEYS)
        if free:
            res = res.merge(scan_red_flags(free))
        for label in question_scripts.answer_red_flags(answers):
            if label not in res.triggers:
                res.triggers.append(label)
            if "SAFETY_SCREEN" not in res.rule_ids:
                res.rule_ids.append("SAFETY_SCREEN")
        res.is_red_flag = bool(res.triggers)
    return res


def red_flag_source(raw: RedFlagResult, llm: RedFlagResult | None) -> str | None:
    if raw.is_red_flag and llm is not None and llm.is_red_flag:
        return "BOTH"
    if raw.is_red_flag:
        return "RAW_RULES"
    if llm is not None and llm.is_red_flag:
        return "LLM_RULES"
    return None


# --------------------------------------------------------------------------- OPD router

OPD_PATTERNS: dict[str, tuple[Pattern, ...]] = {
    "PAED": (
        P("baccha|child|children|kid|kids|shishu|navjat|infant|baby"),
        P("teeka|vaccination|vaccine|immunisation|immunization", boost=1),
    ),
    "GYN": (
        P("pregnant|garbhvati|pregnancy|mahavari|periods|menses|delivery|gynae|gynaecology|garbhashay|uterus", boost=2),
        P("stri|mahila", "rog", window=2),
        P("pet", "dard|pain", "mahila|aurat|lady|female", window=4),
        P("safed", "pani|discharge", window=2),
        P("white", "discharge", window=2),
    ),
    "ORTHO": (
        P("ghutna|knee|knees|haddi|bone|fracture|moch|sprain|gathiya|arthritis|kandha|shoulder"),
        P("kamar|back|gardan|neck", "dard|pain", window=3),
        P("jodon|joint|joints", "dard|pain|soojan|swelling", window=3),
        P("chot|injury", "pair|haath|leg|arm|hand", window=3),
    ),
    "ENT": (
        P("kaan|ear|ears|naak|nose|gala|throat|sinus|tonsils|tonsil|behra|nakseer"),
        P("aawaz|voice", "baith|kharab|hoarse", window=3),
        P("sunai|hearing", "kam|nahi|loss|problem", window=3),
    ),
    "MED": (
        P("bukhar|fever|khansi|cough|ulti|vomiting|dast|diarrhoea|diarrhea|bp|sugar|diabetes|kamzori|weakness|"
          "headache|chakkar|dizziness|jukam|sardi|cold|acidity|gas|typhoid|malaria|dengue|peeliya|jaundice"),
        P("pet|stomach|abdomen", "dard|pain|kharab", window=3),
        P("sar", "dard|pain", window=3),
        P("loose", "motion|motions", window=2),
        P("blood", "pressure", window=2),
    ),
}
OPD_PRIORITY = ("PAED", "GYN", "ORTHO", "ENT", "MED")  # deterministic tie order (ties still -> MED + review)
CATEGORY_BOOST = 2


@dataclass
class RouteResult:
    opd: str
    scores: dict[str, int]
    needs_review: bool
    matched: dict[str, list[str]]
    reason: str


def route_opd(text: str | None, category: str | None = None, age: int | None = None) -> RouteResult:
    tokens = canonical_tokens(text)
    scores = {code: 0 for code in OPD_PRIORITY}
    matched: dict[str, list[str]] = {code: [] for code in OPD_PRIORITY}
    for code, pats in OPD_PATTERNS.items():
        for pat in pats:
            span = match_pattern(tokens, pat)
            if span:
                scores[code] += pat.weight
                matched[code].append(" ".join(tokens[span[0]: span[1] + 1]))
    # "Kuch aur / something else" is not a vote for any department.
    cat_opd = None if category == "other" else question_scripts.category_to_opd(category)

    if age is not None and 0 <= age <= 14:
        if cat_opd:
            scores[cat_opd] += CATEGORY_BOOST
            matched[cat_opd].append(f"category:{category}")
        return RouteResult("PAED", scores, False, matched, "age<=14")

    ranked = sorted(OPD_PRIORITY, key=lambda c: (-scores[c], OPD_PRIORITY.index(c)))
    top, second = ranked[0], ranked[1]
    words_decide = scores[top] > 0 and scores[top] != scores[second]
    if cat_opd:
        if words_decide and cat_opd != top:
            # The patient's own words win over a tapped button; the clerk reviews the disagreement.
            matched[cat_opd].append(f"category:{category} (overruled by spoken words)")
            return RouteResult(top, scores, True, matched, f"spoken {top} vs tapped {cat_opd} -> {top}, review")
        scores[cat_opd] += CATEGORY_BOOST
        matched[cat_opd].append(f"category:{category}")
        ranked = sorted(OPD_PRIORITY, key=lambda c: (-scores[c], OPD_PRIORITY.index(c)))
        top, second = ranked[0], ranked[1]
    if scores[top] == 0:
        return RouteResult("MED", scores, True, matched, "no keywords -> MED default")
    if scores[top] == scores[second]:
        return RouteResult("MED", scores, True, matched, f"conflict {top}/{second} -> MED")
    return RouteResult(top, scores, False, matched, "keyword score")


# --------------------------------------------------------------------------- small extractors

_NUM_WORDS = {"ek": 1, "do": 2, "teen": 3, "chaar": 4, "char": 4, "paanch": 5, "panch": 5, "chhah": 6, "saat": 7,
              "aath": 8, "nau": 9, "das": 10, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5}
_UNITS = {"din": "din", "hafte": "hafte", "mahine": "mahine", "saal": "saal"}


def _num(tok: str) -> int | None:
    if tok.isdigit():
        return int(tok)
    return _NUM_WORDS.get(tok)


def extract_age(text: str | None) -> int | None:
    """'62 saal', 'umar 62', 'age 62 years'. '3 saal se' is a duration, not an age."""
    toks = canonical_tokens(text)
    for i, t in enumerate(toks):
        if not t.isdigit():
            continue
        n = int(t)
        if not 0 < n < 120:
            continue
        prev = toks[max(0, i - 2): i]
        nxt = toks[i + 1] if i + 1 < len(toks) else ""
        after = toks[i + 2] if i + 2 < len(toks) else ""
        if "umar" in prev or "age" in prev:
            return n
        if nxt == "saal" and after != "se":
            return n
    return None


def extract_duration(text: str | None) -> str | None:
    """'teen din se', '2 hafte', 'aaj se'. Returns a short canonical phrase."""
    toks = canonical_tokens(text)
    for i in range(len(toks) - 1):
        n, unit = _num(toks[i]), _UNITS.get(toks[i + 1])
        if not (n and unit):
            continue
        after = toks[i + 2] if i + 2 < len(toks) else ""
        if unit == "saal" and after != "se":
            continue  # "62 saal" is an age
        return f"{n} {unit}"
    for i in range(len(toks) - 1):
        if toks[i] in {"aaj", "kal"} and toks[i + 1] == "se":
            return f"{toks[i]} se"
    return None
