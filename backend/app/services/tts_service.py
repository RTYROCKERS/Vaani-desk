"""Text-to-speech (Piper on the AI box) + Hindi announcement text for the lobby display.

When TTS is unavailable or DEMO_MODE is on, the API returns 204 and the browser speaks the
text itself with the Web Speech API (hi-IN), so announcements always work."""
from __future__ import annotations

from collections import OrderedDict

from .ai_client import AIUnavailable

_ONES = ("", "ek", "do", "teen", "chaar", "paanch", "chhah", "saat", "aath", "nau")
_1_99 = (
    "", "ek", "do", "teen", "chaar", "paanch", "chhah", "saat", "aath", "nau", "das",
    "gyaarah", "baarah", "terah", "chaudah", "pandrah", "solah", "satrah", "athaarah", "unnees", "bees",
    "ikkees", "baaees", "teyees", "chaubees", "pachchees", "chhabbees", "sattaees", "atthaees", "untees", "tees",
    "ikattees", "battees", "taintees", "chauntees", "paintees", "chhattees", "saintees", "adtees", "untaalees", "chaalees",
    "iktaalees", "bayaalees", "taintaalees", "chavaalees", "paintaalees", "chhiyaalees", "saintaalees", "adtaalees",
    "unchaas", "pachaas",
    "ikyaavan", "baavan", "tirpan", "chauvan", "pachpan", "chhappan", "sattaavan", "atthaavan", "unsath", "saath",
    "iksath", "baasath", "tirsath", "chausath", "painsath", "chhiyaasath", "sadsath", "adsath", "unhattar", "sattar",
    "ikhattar", "bahattar", "tihattar", "chauhattar", "pachhattar", "chhihattar", "satattar", "athattar", "unaasi", "assi",
    "ikyaasi", "bayaasi", "tiraasi", "chauraasi", "pachaasi", "chhiyaasi", "sataasi", "athaasi", "navaasi", "nabbe",
    "ikyaanve", "baanve", "tiraanve", "chauraanve", "pachaanve", "chhiyaanve", "sattaanve", "atthaanve", "ninyaanve",
)
assert len(_1_99) == 100


def hindi_number_words(n: int) -> str:
    """Romanised Hindi number words for 0..99999 (e.g. 107 -> 'ek sau saat')."""
    if n == 0:
        return "shoonya"
    parts = []
    if n >= 1000:
        parts.append(f"{hindi_number_words(n // 1000)} hazaar")
        n %= 1000
    if n >= 100:
        parts.append(f"{_ONES[n // 100]} sau")
        n %= 100
    if n:
        parts.append(_1_99[n])
    return " ".join(parts)


def announcement(token_number: int, room: str) -> dict[str, str]:
    room_words = hindi_number_words(int(room)) if str(room).isdigit() else str(room)
    line_hinglish = f"Token {hindi_number_words(token_number)}, kamra {room_words}."
    line_hi = f"टोकन नंबर {token_number}, कमरा नंबर {room}।"
    return {
        "text_hinglish": f"{line_hinglish} {line_hinglish}",
        "text_hi": f"{line_hi} {line_hi}",
        "line_hi": line_hi,
        "line_hinglish": line_hinglish,
    }


class TtsCache:
    def __init__(self, size: int = 64):
        self.size = size
        self._d: OrderedDict[str, bytes] = OrderedDict()

    def get(self, key: str) -> bytes | None:
        v = self._d.get(key)
        if v is not None:
            self._d.move_to_end(key)
        return v

    def put(self, key: str, val: bytes) -> None:
        self._d[key] = val
        self._d.move_to_end(key)
        while len(self._d) > self.size:
            self._d.popitem(last=False)


async def synthesize(hub, text: str) -> bytes | None:
    """WAV bytes from Piper, or None => client must use browser hi-IN speech."""
    if hub.runtime.demo_mode or not hub.ai.enabled:
        return None
    cached = hub.tts_cache.get(text)
    if cached:
        return cached
    try:
        audio = await hub.ai.tts(text, hub.settings.tts_timeout_s)
    except AIUnavailable:
        return None
    if not audio:
        return None
    hub.tts_cache.put(text, audio)
    return audio
