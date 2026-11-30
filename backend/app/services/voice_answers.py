"""Voice-first kiosk: turn what the patient SAID into the closed-question answers, deterministically.

No LLM is involved. Everything runs on the same canonical tokens as the red-flag rules (rules_engine), so
Hindi in Devanagari, Hinglish and English all match. When nothing matches we return None and the kiosk simply
asks again / shows the big buttons — we never guess a yes/no.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Any

from . import question_scripts as qs
from . import rules_engine as rules

# canonical tokens (after rules_engine.canonical_tokens) for yes / no / don't know
_YES = {"haan", "han", "ha", "haa", "hanji", "hnji", "ji", "jee", "yes", "yeah", "yep", "sahi", "theek", "thik",
        "bilkul", "zaroor", "jarur", "hai", "हां", "हा", "जी", "सही", "ठीक", "बिलकुल", "बिल्कुल", "जरूर", "जरुर",
        "correct", "right", "ok", "okay"}
_NO = {"nahi", "na", "naa", "no", "nope", "mat", "galat", "ना", "नो", "गलत", "wrong", "not"}
_UNSURE_PAIRS = ({"pata", "पता", "maloom", "malum", "मालूम", "malumat"}, {"nahi"})
_UNSURE_WORDS = {"unsure", "shayad", "शायद", "dontknow"}

# yes/no style questions whose YES is the dangerous answer: a bare "hai" must not count as yes there
_DANGER_QUESTIONS = {"safety", "gyn_danger", "paed_danger"}

_INJURY = {"chot", "injury", "gir", "gire", "gira", "giri", "accident", "moch", "sprain", "fracture", "takkar",
           "टक्कर", "lagi", "लगी", "laga", "लगा", "maar", "मार"}
_GRADUAL = {"dheere", "dhire", "dhere", "धीरे", "gradual", "gradually", "slowly", "apneaap", "aapse", "khud"}

_DURATION_LONG = {"hafte", "mahine", "saal", "bahut", "kaafi", "kafi", "काफी", "lamba", "lambe", "purana", "पुराना"}


def _yes_no(tokens: list[str], question_id: str = "") -> str | None:
    toks = set(tokens)
    if toks & _NO:
        return "no"
    yes = toks & _YES
    if question_id in _DANGER_QUESTIONS:
        yes -= {"hai"}
    return "yes" if yes else None


def _unsure(tokens: list[str]) -> bool:
    toks = set(tokens)
    return bool((toks & _UNSURE_PAIRS[0] and toks & _UNSURE_PAIRS[1]) or toks & _UNSURE_WORDS)


def category_from_text(text: str | None) -> str | None:
    """Spoken complaint → kiosk category code, only when the router is confident."""
    tokens = rules.canonical_tokens(text)
    if not tokens:
        return None
    toks = set(tokens)
    if toks & {"kuch", "other"} and toks & {"aur", "else"}:
        return "other"
    route = rules.route_opd(text)
    if route.scores.get("PAED", 0) > 0 and route.scores["PAED"] >= max(route.scores.values()):
        return "baccha"  # "bacche ko bukhar hai" is about a child first (ties PAED/MED otherwise)
    if route.needs_review:
        return None
    if route.opd == "PAED":
        return "baccha"
    if route.opd == "GYN":
        return "mahila"
    if route.opd == "ORTHO":
        return "haddi"
    if route.opd == "ENT":
        return "ent"
    if toks & {"chhati", "seena", "chest"}:
        return "chhati"
    if toks & {"pet", "stomach", "abdomen"}:
        return "pet"
    return "bukhar"  # MED: fever / weakness / general medicine


def duration_code_from_text(text: str | None) -> str | None:
    """'aaj se' → today, 'teen din se' → 2_3_days, 'ek hafte se zyada' / '2 mahine' → week_plus."""
    tokens = rules.canonical_tokens(text)
    if not tokens:
        return None
    phrase = rules.extract_duration(text)
    if phrase:
        n_str, _, unit = phrase.partition(" ")
        if n_str == "aaj":
            return "today"
        if n_str == "kal":
            return "2_3_days"
        n = int(n_str)
        if unit == "din":
            return "today" if n == 0 else ("2_3_days" if n < 7 else "week_plus")
        return "week_plus"  # hafte / mahine / saal
    toks = set(tokens)
    if "aaj" in toks or "today" in toks or "abhi" in toks:
        return "today"
    if toks & {"hafte", "mahine", "saal"} or (toks & _DURATION_LONG and toks & {"din", "samay", "time", "se"}):
        return "week_plus"
    if "kal" in toks or "yesterday" in toks or toks & {"din"}:
        return "2_3_days"
    return None


def match_answer(question_id: str, text: str | None) -> str | None:
    """Spoken answer → option code of that closed question, or None when unclear."""
    q = qs.ALL_QUESTIONS.get(question_id)
    if not q or not text:
        return None
    tokens = rules.canonical_tokens(text)
    if not tokens:
        return None
    codes = {o["code"] for o in q["options"]}
    if question_id == "category":
        return category_from_text(text)
    if question_id == "duration":
        return duration_code_from_text(text)
    if question_id == "ortho_injury":
        toks = set(tokens)
        if toks & _GRADUAL:
            return "gradual"
        if toks & _INJURY:
            return "injury"
        yn = _yes_no(tokens)
        return {"yes": "injury", "no": "gradual"}.get(yn or "")
    if "unsure" in codes and _unsure(tokens):
        return "unsure"
    if codes >= {"yes", "no"}:
        return _yes_no(tokens, question_id)
    return None


_NAME_FILLERS = {
    "mera", "meri", "mere", "naam", "nam", "name", "hai", "hain", "he", "h", "umar", "age", "saal", "years", "year",
    "aur", "and", "ki", "ka", "ke", "my", "is", "i", "am", "main", "me", "hoon", "hu", "hun", "patient", "mareez",
    "mariz", "ji", "se", "the", "of", "its", "it", "uska", "uski", "unka", "unki", "beta", "beti", "baccha", "papa",
    "mummy", "maa", "pita", "pati", "patni", "hamara", "hamari", "humara", "yeh", "ye", "woh", "wo", "old",
    "मेरा", "मेरी", "मेरे", "नाम", "उम्र", "उमर", "और", "मैं", "हूं", "हूँ", "मरीज", "मरीज़", "यह", "ये", "वो", "हमारा", "हमारी",
    "उसका", "उसकी", "है", "हैं", "साल", "वर्ष", "की", "का", "के", "जी", "से",
} | set(rules._NUM_WORDS)
_WORD = re.compile(r"[A-Za-zऀ-ॣॱ-ॿ]+(?:[.'][A-Za-z]+)?")


def extract_age_loose(text: str | None) -> int | None:
    """rules.extract_age, plus a lone number ('62') said in answer to 'how old?'."""
    age = rules.extract_age(text)
    if age is not None:
        return age
    nums = [int(t) for t in rules.canonical_tokens(text) if t.isdigit()]
    if len(nums) == 1 and 0 < nums[0] < 120:
        return nums[0]
    return None


def extract_name(text: str | None, max_words: int = 4) -> str | None:
    """'Mera naam Sunita Devi hai, umar 45' → 'Sunita Devi'. Best effort; the patient can correct it."""
    if not text:
        return None
    t = unicodedata.normalize("NFKC", text)
    words: list[str] = []
    for w in _WORD.findall(t):
        canon = rules.canonical_tokens(w)
        low = w.lower()
        if low in _NAME_FILLERS or (canon and canon[0] in _NAME_FILLERS):
            if words:  # filler after the name ends it ("Sunita hai aur ...")
                break
            continue
        words.append(w if not w.isascii() else w[:1].upper() + w[1:].lower())
        if len(words) >= max_words:
            break
    name = " ".join(words).strip()
    return name[:80] or None


def understand(text: str | None) -> dict[str, Any]:
    """Everything the kiosk can pre-fill from the first spoken complaint."""
    route = rules.route_opd(text, None, rules.extract_age(text))
    return {
        "opd_code": None if route.needs_review else route.opd,
        "confident": not route.needs_review,
        "category": category_from_text(text),
        "duration": duration_code_from_text(text),
        "age": rules.extract_age(text),
    }
