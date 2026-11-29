"""Async background brief generator (Ollama via ai-gateway) with deterministic template fallback.

Never on the critical path: tokens are issued before this runs. Hard timeout (LLM_TIMEOUT_S, default 8 s)
covers queueing + generation. Output is validated against LlmBrief, then grounded against the patient's
own words (ungrounded items are dropped). Pass-2 red-flag rules then run on the LLM text."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any

from pydantic import ValidationError

from .. import state_machine as sm
from ..models import LlmBrief
from . import question_scripts as qs
from . import rules_engine as rules
from .ai_client import AIUnavailable

log = logging.getLogger("opd.llm")

PROMPT = """You are an OPD registration assistant in an Indian government hospital. You do NOT diagnose.
Extract ONLY facts explicitly stated by the patient below. Never add conditions, medicines, allergies or history
that are not mentioned. Reply with JSON only, keys:
  "chief_complaint": short English phrase (max 8 words),
  "duration": string ("" if not stated),
  "key_details": list of short strings,
  "flags": list of short strings (only safety-relevant facts the patient said).
Patient age: {age}
Closed answers: {answers}
Patient said (raw, may be Hindi / Hinglish / Devanagari): \"\"\"{raw}\"\"\"
"""

# English word (after canonicalisation) -> Hinglish canonical tokens it may be grounded by
CONCEPTS: dict[str, set[str]] = {
    "knee": {"ghutna"}, "knees": {"ghutna"}, "pain": {"dard"}, "painful": {"dard"}, "ache": {"dard"},
    "chest": {"seena", "chhati"}, "breath": {"saans"}, "breathing": {"saans"}, "breathlessness": {"saans"},
    "breathless": {"saans"}, "fever": {"bukhar"}, "cough": {"khansi"}, "stomach": {"pet"}, "abdominal": {"pet"},
    "abdomen": {"pet"}, "belly": {"pet"}, "vomiting": {"ulti"}, "diarrhoea": {"dast"}, "diarrhea": {"dast"},
    "ear": {"kaan"}, "ears": {"kaan"}, "nose": {"naak"}, "throat": {"gala"}, "back": {"kamar"}, "head": {"sar"},
    "headache": {"sar"}, "bleeding": {"khoon"}, "blood": {"khoon"}, "child": {"baccha"}, "baby": {"baccha"},
    "pregnant": {"garbhvati"}, "pregnancy": {"garbhvati", "pregnant"}, "weakness": {"kamzori"}, "weak": {"kamzori"},
    "dizziness": {"chakkar"}, "dizzy": {"chakkar"}, "swelling": {"soojan"}, "swollen": {"soojan"},
    "burning": {"jalan"}, "injury": {"chot"}, "injured": {"chot"}, "hurt": {"chot"}, "fainting": {"behosh"},
    "unconscious": {"behosh"}, "stairs": {"seedhi"}, "climbing": {"chadhne", "chadhna"}, "difficulty": {"dikkat", "taklif"},
    "trouble": {"dikkat", "taklif"}, "problem": {"dikkat", "taklif"}, "walking": {"chalne", "chal"}, "bone": {"haddi"},
    "bones": {"haddi"}, "joint": {"jodon"}, "joints": {"jodon"}, "fall": {"gir"}, "fell": {"gir"}, "leg": {"pair"},
    "legs": {"pair"}, "today": {"aaj"}, "yesterday": {"kal"}, "old": {"saal"}, "age": {"umar", "saal"},
    "ear-discharge": {"mawad"}, "discharge": {"mawad", "pani"}, "cold": {"jukam", "sardi"},
}
STOP = {"the", "a", "an", "of", "in", "on", "and", "or", "with", "for", "to", "is", "are", "has", "have", "had",
        "patient", "reports", "reported", "complains", "complaint", "since", "from", "about", "mild", "moderate",
        "severe", "some", "very", "also", "feeling", "feels", "experiencing", "while", "when", "during", "at", "by",
        "me", "hai", "ka", "ki", "ke", "se", "aur", "ho", "raha", "rahi", "not", "no", "stated", "mentioned", "per",
        "patients", "complaints", "issue", "issues", "since", "last", "past", "few", "x", "years", "saal"}


def _content(text: str) -> list[str]:
    return [t for t in rules.canonical_tokens(text) if t not in STOP and (len(t) >= 3 or t.isdigit() or t == "bp")]


def _source_set(raw: str, answers: dict[str, Any], age: int | None) -> set[str]:
    src = set(rules.canonical_tokens(" ".join([raw, answers.get("complaint", ""), qs.answers_text(answers)])))
    for tok in list(src):
        n = rules._NUM_WORDS.get(tok)
        if n:
            src.add(str(n))
    if age is not None:
        src |= {str(age), "age", "umar"}
        if age >= 60:
            src |= {"senior", "citizen", "60", "60+"}
    return src


GENERIC = {"pain", "dard", "ache", "difficulty", "trouble", "problem", "dikkat", "taklif", "feeling", "complaint",
           "discomfort", "since", "din", "hafte", "mahine"}


def is_grounded(item: str, source: set[str]) -> bool:
    """Every specific word must appear (directly or via a known Hinglish equivalent) in the patient's words.
    Generic words (pain, difficulty, days…) may be ungrounded but cannot ground an item on their own."""
    toks = _content(item)
    grounded_specific = 0
    for t in toks:
        found = bool(({t} | CONCEPTS.get(t, set())) & source)
        if t in GENERIC:
            continue
        if not found:
            return False  # includes RISKY terms: conditions, allergies, medicines the patient never mentioned
        grounded_specific += 1
    return grounded_specific > 0


def template_brief(intake: dict[str, Any]) -> dict[str, Any]:
    answers = json.loads(intake["answers_json"] or "{}")
    raw = intake["raw_transcript"] or answers.get("complaint", "")
    cat = qs.ALL_QUESTIONS["category"]
    cat_opt = next((o for o in cat["options"] if o["code"] == answers.get("category")), None)
    duration = qs.DURATION_LABELS.get(answers.get("duration", ""), "") or (rules.extract_duration(raw) or "")
    if cat_opt and cat_opt["code"] != "other":
        chief = f"{cat_opt['label_en']} complaint"
    elif raw:
        words = raw.split()
        chief = "As described: " + " ".join(words[:8]) + ("…" if len(words) > 8 else "")
    else:
        chief = "Complaint not captured — ask patient"
    details = [f"{it['label']}: {it['value']}" for it in qs.answers_items(answers) if it["key"] not in ("category", "duration")]
    age = intake["patient_age"]
    if age is not None:
        details.append(f"Age {age}")
    flags = []
    pr = qs.priority_suggestion(age, answers, (intake["normalized_text"] or "").split())
    if pr == "SENIOR_60_PLUS":
        flags.append("Senior citizen (60+)")
    elif pr == "PREGNANT":
        flags.append("Pregnant")
    if intake["needs_review"]:
        flags.append("Needs clerk review")
    return {"chief_complaint": chief[:120], "duration": duration, "key_details": details[:6], "flags": flags,
            "source": "template"}


def ground(brief: LlmBrief, intake: dict[str, Any], fallback: dict[str, Any]) -> dict[str, Any]:
    answers = json.loads(intake["answers_json"] or "{}")
    src = _source_set(intake["raw_transcript"] or "", answers, intake["patient_age"])
    return {
        "chief_complaint": brief.chief_complaint if is_grounded(brief.chief_complaint, src) else fallback["chief_complaint"],
        "duration": brief.duration if (not brief.duration or is_grounded(brief.duration, src)) else fallback["duration"],
        "key_details": [d for d in brief.key_details if is_grounded(d, src)],
        "flags": [f for f in brief.flags if is_grounded(f, src)],
        "source": "llm",
    }


def summary_text(summary: dict[str, Any]) -> str:
    return " ".join([summary.get("chief_complaint", ""), summary.get("duration", ""),
                     *summary.get("key_details", []), *summary.get("flags", [])])


class LlmWorker:
    def __init__(self, hub):
        self.hub = hub
        self.tasks: set[asyncio.Task] = set()
        self._sem = asyncio.Semaphore(1)  # CPU-only AI box: one generation at a time

    def schedule(self, intake_id: int) -> None:
        task = asyncio.get_running_loop().create_task(self.run(intake_id))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def drain(self) -> None:
        while self.tasks:
            await asyncio.gather(*list(self.tasks), return_exceptions=True)

    async def _generate(self, prompt: str) -> str:
        async with self._sem:
            return await self.hub.ai.generate(prompt, self.hub.settings.llm_timeout_s)

    async def run(self, intake_id: int) -> None:
        try:
            await self._run(intake_id)
        except Exception:
            log.exception("llm worker failed", extra={"intake_id": intake_id})

    async def _run(self, intake_id: int) -> None:
        hub = self.hub
        with hub.db.read() as conn:
            intake = sm.get_intake(conn, intake_id)
        if intake["llm_status"] != "PENDING" or intake["status"] in (sm.DISCARDED, sm.EXPIRED, sm.EMERGENCY):
            return
        t0 = time.perf_counter()
        fallback = template_brief(intake)
        summary, status, reason = fallback, "FALLBACK", "demo mode"
        if not hub.runtime.demo_mode and hub.ai.enabled:
            answers = json.loads(intake["answers_json"] or "{}")
            prompt = PROMPT.format(age=intake["patient_age"] if intake["patient_age"] is not None else "unknown",
                                   answers=qs.answers_text(answers) or "none", raw=(intake["raw_transcript"] or "")[:1500])
            try:
                text = await asyncio.wait_for(self._generate(prompt), timeout=hub.settings.llm_timeout_s)
                summary, status, reason = ground(LlmBrief.model_validate_json(text), intake, fallback), "READY", "ok"
            except (asyncio.TimeoutError, TimeoutError):
                reason = f"timeout >{hub.settings.llm_timeout_s:g}s"
            except AIUnavailable:
                reason = "AI unavailable"
            except (ValidationError, ValueError):
                reason = "invalid JSON"
        elif not hub.ai.enabled:
            reason = "AI not configured"
        latency = int((time.perf_counter() - t0) * 1000)
        llm_flags = rules.scan_red_flags(summary_text(summary)) if status == "READY" else rules.RedFlagResult()
        with hub.tx() as conn:
            res = sm.apply_llm_result(conn, intake_id, status=status, summary=summary, latency_ms=latency,
                                      llm_flags=llm_flags)
        await hub.bus.publish(
            "llm_update", intake["source"], "LLM",
            f"Brief for {intake['ref_code']} {'ready' if status == 'READY' else 'template fallback (' + reason + ')'}",
            severity="INFO" if status == "READY" else "WARN", latency_ms=latency,
            payload={"intake_id": intake_id, "ref_code": intake["ref_code"], "llm_status": status})
        if res["upgraded"]:
            await hub.bus.publish(
                "emergency_alert", intake["source"], "ALERT",
                f"Red flag '{', '.join(res['triggers'])}' caught by LLM_RULES on {intake['ref_code']} → removed from OPD queue",
                severity="EMERGENCY",
                payload={"intake_id": intake_id, "ref_code": intake["ref_code"], "red_flag_source": "LLM_RULES",
                         "triggers": res["triggers"], "removed_tokens": res["removed_tokens"]})
            for opd in {t["opd_code"] for t in res["removed_tokens"]}:
                await hub.bus.publish("queue_update", "SYSTEM", "QUEUE", f"{opd} queue changed (emergency removal)",
                                      payload={"opd_code": opd, "kind": "emergency_removed"}, persist=False)
