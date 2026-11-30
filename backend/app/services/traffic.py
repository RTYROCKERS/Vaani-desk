"""Demo traffic: bot doctors, counter clerks, pharmacists and patients that keep the live site busy for a demo
(job scheduling across cabins, queues, prescriptions, ambulances), while real users are never slowed down.

Fairness rules (enforced in state_machine / emergency, not only here):
* Bot patients go only to bot doctors; a real patient prefers a human doctor on duty, else a bot doctor.
* Real patients are always called before bot patients, so "N ahead" counts real people only.
* While traffic runs, the bot counter confirms a real walk-in / booking nobody has handled within
  REAL_COUNTER_GRACE_S, and bot doctors serve real patients first and quickly.
* Bots never touch real emergency cases and always leave an ambulance and a room free.
* Bot patients have no phone number, so no SMS is ever sent for them.

Everything bot-made has is_bot=1 and "Remove demo data" deletes it. Admin-only; state lives in meta so the
traffic resumes after a restart / redeploy."""
from __future__ import annotations

import asyncio
import json
import logging
import random
import secrets
from types import SimpleNamespace
from typing import Any

from .. import clock
from .. import state_machine as sm
from ..database import get_meta, set_meta
from . import accounts, emergency, llm_worker

log = logging.getLogger("opd.traffic")

TICK_S = 3.0
REAL_COUNTER_GRACE_S = 45        # a real intake nobody confirmed by then is confirmed by the bot clerk
REAL_CONSULT_S = 40              # bot doctors see a real patient quickly
BOT_WAITING_PER_DOCTOR = 4       # cap on waiting bot patients per bot doctor (keeps the site fast)
BOT_AT_COUNTER_MAX = 6           # cap on bot intakes waiting at the counter
BOT_EMERGENCIES_MAX = 2
ANNOUNCE_EVERY_S = 25            # bot calls make the display chime at most this often

DOCTORS = {  # 3 bot doctors (cabins) per OPD
    "MED": ["Dr. Kavita Rao", "Dr. Arvind Mishra", "Dr. Farah Siddiqui"],
    "ORTHO": ["Dr. Rajesh Nair", "Dr. Pooja Bhatt", "Dr. Harpreet Gill"],
    "ENT": ["Dr. Sanjay Kulkarni", "Dr. Meera Iyer", "Dr. Imran Khan"],
    "GYN": ["Dr. Anjali Deshpande", "Dr. Sushma Reddy", "Dr. Nandini Das"],
    "PAED": ["Dr. Vikram Sethi", "Dr. Lata Menon", "Dr. Abhishek Jain"],
}
STAFF = [("Ritu Sharma", ["COUNTER"]), ("Deepak Yadav", ["COUNTER"]), ("Sapna Verma", ["COUNTER"]),
         ("Manoj Tiwari", ["PHARMACY"]), ("Kiran Patel", ["PHARMACY"]), ("Ajay Chauhan", ["EMERGENCY"])]

FIRST = {"F": ["Sunita", "Geeta", "Anita", "Kamla", "Pushpa", "Rekha", "Savitri", "Nirmala", "Usha", "Seema",
               "Shabana", "Lakshmi", "Pooja", "Neha", "Farida", "Meena", "Radha", "Sarita"],
         "M": ["Ramesh", "Mohan", "Suresh", "Rakesh", "Vijay", "Santosh", "Ashok", "Dinesh", "Mahesh", "Rajkumar",
               "Imran", "Gurpreet", "Arjun", "Ravi", "Sanjay", "Salim", "Prakash", "Om Prakash"]}
LAST = ["Devi", "Kumar", "Singh", "Yadav", "Verma", "Gupta", "Prasad", "Patel", "Khan", "Sharma", "Mishra", "Das"]
COMPLAINTS = {  # (text, answers, age range) — all routine, none trip the red-flag rules
    "MED": [("दो दिन से बुखार और बदन दर्द है", {"category": "bukhar", "duration": "2_3_days", "safety": "no"}, (18, 70)),
            ("खांसी और हल्का बुखार है", {"category": "bukhar", "duration": "today", "safety": "no"}, (18, 60)),
            ("पेट में दर्द और उल्टी 2 दिन से है", {"category": "pet", "duration": "2_3_days"}, (20, 65)),
            ("शुगर बढ़ी हुई है, कमज़ोरी लगती है", {"category": "bukhar", "duration": "week_plus", "safety": "no"}, (45, 80))],
    "ORTHO": [("घुटने में दर्द है, सीढ़ी चढ़ने में दिक्कत होती है", {"category": "haddi", "duration": "week_plus", "safety": "no"}, (40, 80)),
              ("कमर में दर्द 5 दिन से है", {"category": "haddi", "duration": "week_plus", "safety": "no"}, (25, 65)),
              ("कंधे में दर्द है, हाथ ऊपर नहीं उठता", {"category": "haddi", "duration": "2_3_days", "safety": "no"}, (30, 70))],
    "ENT": [("कान में दर्द और सुनाई कम देता है", {"category": "ent", "duration": "2_3_days", "safety": "no"}, (10, 70)),
            ("गले में खराश और निगलने में दर्द है", {"category": "ent", "duration": "today", "safety": "no"}, (12, 60)),
            ("नाक बंद है और छींक आती है", {"category": "ent", "duration": "week_plus", "safety": "no"}, (15, 55))],
    "GYN": [("माहवारी में बहुत दर्द हो रहा है", {"category": "mahila", "duration": "2_3_days"}, (18, 40)),
            ("सफ़ेद पानी की शिकायत है", {"category": "mahila", "duration": "week_plus"}, (20, 45))],
    "PAED": [("बच्चे को बुखार और खांसी है", {"category": "baccha", "duration": "2_3_days", "safety": "no"}, (1, 10)),
             ("बच्चे के पेट में दर्द है, खाना नहीं खा रहा", {"category": "baccha", "duration": "today", "safety": "no"}, (2, 12))],
}
MEDICINES = [("Paracetamol 500 mg", "1 tablet", "Three times a day", "3 days", 9, 2.0),
             ("Cetirizine 10 mg", "1 tablet", "At night", "5 days", 5, 3.0),
             ("ORS sachet", "1 sachet", "After each loose stool", "2 days", 4, 20.0),
             ("Pantoprazole 40 mg", "1 tablet", "Before breakfast", "7 days", 7, 6.0),
             ("Diclofenac gel", "Apply thin layer", "Twice a day", "7 days", 1, 85.0),
             ("Amoxicillin 500 mg", "1 capsule", "Three times a day", "5 days", 15, 4.5)]
ADDRESSES = ["14 Civil Lines, near Hanuman Mandir", "Gali No. 3, Mutthiganj, behind the post office",
             "B-27 Rajrooppur, opposite the school", "Shop 6, Katra market, first floor",
             "House 112, Naini, near the railway crossing", "Teliyarganj, lane beside the petrol pump",
             "Flat 3B, Ashok Nagar, Block C", "Jhusi, near the old water tank", "Kareli, opposite Masjid",
             "Phaphamau, behind the bus stand"]
EMERGENCY_GAP_S = 90             # at least this long between two bot ambulance calls


# --------------------------------------------------------------------------- helpers


def _age_s(ts: str | None) -> float:
    if not ts:
        return 0.0
    try:
        return (clock.now() - clock.parse(ts)).total_seconds()
    except ValueError:
        return 0.0


def _spread(key: int, lo: float, hi: float) -> float:
    """Deterministic per-record duration (no memory needed across ticks or restarts)."""
    return lo + (hi - lo) * ((key * 2654435761) % 1000) / 1000.0


def running(conn) -> bool:
    return get_meta(conn, "demo_traffic") == "on"


def status(conn) -> dict[str, Any]:
    def n(sql: str, *a: Any) -> int:
        return int(conn.execute(sql, a).fetchone()[0])
    today = clock.today().isoformat()
    return {
        "running": running(conn),
        "bot_doctors": n("SELECT COUNT(*) FROM users WHERE is_bot=1 AND role='DOCTOR'"),
        "bot_staff": n("SELECT COUNT(*) FROM users WHERE is_bot=1 AND role='STAFF'"),
        "bot_patients_today": n("SELECT COUNT(*) FROM intakes WHERE is_bot=1 AND service_date=?", today),
        "bot_waiting": n("SELECT COUNT(*) FROM tokens WHERE is_bot=1 AND status='WAITING' AND service_date=?", today),
        "real_waiting": n("SELECT COUNT(*) FROM tokens WHERE is_bot=0 AND status='WAITING' AND service_date=?", today),
    }


# --------------------------------------------------------------------------- roster


def ensure_roster(conn, scrypt_n: int) -> None:
    """Bot doctors (own cabins), counter / pharmacy / emergency staff and demo ambulances + rooms. Random passwords:
    nobody can log in as a bot."""
    if not conn.execute("SELECT 1 FROM users WHERE is_bot=1 LIMIT 1").fetchone():
        for opd in sm.list_opds(conn):
            for i, name in enumerate(DOCTORS.get(opd["code"], [])):
                room = f"{opd['room_number']}-{'ABC'[i]}"
                u = accounts.create_user(conn, role="DOCTOR", name=name, password=secrets.token_urlsafe(24),
                                         opd_code=opd["code"], room_number=room, on_call=i == 0, scrypt_n=scrypt_n,
                                         check_policy=False)
                conn.execute("UPDATE users SET is_bot=1 WHERE id=?", (u["id"],))
        for name, desks in STAFF:
            u = accounts.create_user(conn, role="STAFF", name=name, password=secrets.token_urlsafe(24), desks=desks,
                                     scrypt_n=scrypt_n, check_policy=False)
            conn.execute("UPDATE users SET is_bot=1 WHERE id=?", (u["id"],))
    conn.execute("UPDATE users SET active=1, duty_status='IN_OPD' WHERE is_bot=1")
    if get_meta(conn, "demo_traffic_resources") is None:  # remember what we added, to remove it again
        before = {r[0] for r in conn.execute("SELECT 'a'||id FROM emergency_ambulances UNION "
                                             "SELECT 'r'||id FROM emergency_rooms")}
        emergency.seed_demo_resources(conn)
        after = {r[0] for r in conn.execute("SELECT 'a'||id FROM emergency_ambulances UNION "
                                            "SELECT 'r'||id FROM emergency_rooms")}
        set_meta(conn, "demo_traffic_resources", json.dumps(sorted(after - before)))


# --------------------------------------------------------------------------- one tick


def _new_bot_intake(conn, settings, opd: str) -> dict[str, Any] | None:
    text, answers, (lo, hi) = random.choice(COMPLAINTS[opd])
    source = random.choices(["KIOSK", "WEB", "PHONE"], weights=[6, 3, 1])[0]
    age = random.randint(lo, hi)
    gender = "F" if opd == "GYN" else random.choice(["F", "M"])
    name = (f"Baby of {random.choice(FIRST['F'])}" if opd == "PAED"
            else f"{random.choice(FIRST[gender])} {random.choice(LAST)}")
    intake = sm.create_intake(conn, settings, source=source, raw_transcript=text, answers=answers, name=name, age=age,
                              gender=gender, phone=None, stt_confidence=0.9 if source == "KIOSK" else None,
                              llm_status="FALLBACK")
    conn.execute("UPDATE intakes SET is_bot=1, llm_summary_json=? WHERE id=?",
                 (json.dumps(llm_worker.template_brief(sm.get_intake(conn, intake["id"]))), intake["id"]))
    if intake["status"] == sm.EMERGENCY:  # never let a bot ring the real casualty alarm
        conn.execute("DELETE FROM intakes WHERE id=?", (intake["id"],))
        return None
    if source == "PHONE":
        sm.set_prebooked(conn, settings, intake["id"])
    return intake


def _dispense_bot_order(conn, order_id: int) -> None:
    items = conn.execute("SELECT id, prescribed_quantity, medicine_name FROM pharmacy_items WHERE order_id=?",
                         (order_id,)).fetchall()
    subtotal = 0.0
    for it in items:
        price = next((m[5] for m in MEDICINES if m[0] == it["medicine_name"]), 5.0)
        subtotal += price * it["prescribed_quantity"]
        conn.execute("UPDATE pharmacy_items SET availability='AVAILABLE', dispensed_quantity=prescribed_quantity, "
                     "unit_price=? WHERE id=?", (price, it["id"]))
    who = conn.execute("SELECT user_code||' '||name FROM users WHERE is_bot=1 AND desks LIKE '%PHARMACY%' "
                       "ORDER BY RANDOM() LIMIT 1").fetchone()
    now = clock.ts()
    conn.execute("UPDATE pharmacy_orders SET status='SUPPLIED', subtotal=?, grand_total=?, payment_status='PAID', "
                 "payment_mode='CASH', supplied_at=?, supplied_by=?, updated_at=? WHERE id=?",
                 (subtotal, subtotal, now, who[0] if who else "Pharmacy", now, order_id))


def _emergency_step(conn, case: dict[str, Any]) -> str | None:
    """Move one bot case one step forward; returns what happened (or None)."""
    cid = case["id"]
    free_amb = conn.execute("SELECT COUNT(*) FROM emergency_ambulances WHERE status='AVAILABLE'").fetchone()[0]
    free_rooms = conn.execute("SELECT COUNT(*) FROM emergency_rooms WHERE status='AVAILABLE'").fetchone()[0]
    if not case["acknowledged_at"]:
        emergency.acknowledge(conn, cid)
        return "acknowledged by the desk"
    if not case["ambulance_id"]:
        if free_amb >= 2:  # always leave one for a real call
            emergency.assign_ambulance(conn, cid, None, random.choice([8, 10, 12, 15]))
            return "ambulance dispatched"
        return None
    trip = case["trip_status"] or "DISPATCHED"
    if trip == "DISPATCHED":
        emergency.set_trip(conn, cid, "ON_THE_WAY")
        return "ambulance on the way"
    if not case["room_id"] and free_rooms >= 2:
        emergency.assign_room(conn, cid, None, "PREPARING")
        return "room reserved"
    if not case["doctor_user_id"]:
        doc = conn.execute("SELECT id FROM users WHERE is_bot=1 AND role='DOCTOR' AND on_call=1 AND active=1 "
                           "AND emergency_status='AVAILABLE' ORDER BY RANDOM() LIMIT 1").fetchone()
        if doc:
            emergency.assign_doctor(conn, cid, doc["id"])
            return "on-call doctor assigned"
    nxt = {"ON_THE_WAY": "ARRIVED_AT_PICKUP", "ARRIVED_AT_PICKUP": "TRANSPORTING", "TRANSPORTING": "AT_HOSPITAL"}
    if trip in nxt:
        emergency.set_trip(conn, cid, nxt[trip])
        return "ambulance " + nxt[trip].replace("_", " ").lower()
    emergency.resolve_case(conn, cid)
    return "resolved"


def tick(hub) -> dict[str, Any]:
    """One simulation step (sync, one transaction). Returns what the async loop should announce."""
    s = hub.settings
    out: dict[str, Any] = {"opds": set(), "called": [], "real_to_confirm": [], "emergency": [], "counter": False}
    with hub.tx() as conn:
        if not running(conn):
            return out
        today = clock.today().isoformat()
        # 1. counter: bots confirm bot intakes after a short "verification" pause, at most 3 per tick
        pending = conn.execute(
            "SELECT id, created_at, suggested_opd FROM intakes WHERE is_bot=1 AND status IN ('DRAFT','PRE_BOOKED',"
            "'ESCALATED') AND service_date=? ORDER BY id LIMIT 3", (today,)).fetchall()
        for r in pending:
            if _age_s(r["created_at"]) < _spread(r["id"], 6, 20):
                continue
            try:
                tok = sm.confirm_intake(conn, s, r["id"], final_opd=r["suggested_opd"] or "MED")
                out["opds"].add(tok["opd_code"])
                out["counter"] = True
            except sm.DomainError:
                conn.execute("UPDATE intakes SET status='DISCARDED' WHERE id=?", (r["id"],))
        # real intakes nobody handled: confirmed after the grace period (outside this tx, with SMS)
        out["real_to_confirm"] = [r["id"] for r in conn.execute(
            "SELECT id, created_at FROM intakes WHERE is_bot=0 AND status IN ('DRAFT','PRE_BOOKED','ESCALATED') "
            "AND service_date=? ORDER BY id LIMIT 5", (today,)).fetchall()
            if _age_s(r["created_at"]) >= REAL_COUNTER_GRACE_S]

        # 2. bot doctors: finish the current patient, then call the next (real patients first)
        doctors = conn.execute("SELECT id, name, opd_code FROM users WHERE is_bot=1 AND role='DOCTOR' AND active=1 "
                               "AND duty_status='IN_OPD'").fetchall()
        for d in doctors:
            cur = sm.active_token(conn, d["opd_code"], d["id"])
            if cur:
                limit = REAL_CONSULT_S if not cur["is_bot"] else _spread(cur["id"], 30, 75)
                if _age_s(cur["called_at"]) < limit:
                    continue
                if cur["is_bot"] and cur["id"] % 2 == 0:  # about half get a prescription for the pharmacy
                    meds = random.sample(MEDICINES, k=random.randint(1, 3))
                    items = [SimpleNamespace(medicine_name=m[0], dosage=m[1], frequency=m[2], duration=m[3],
                                             quantity=m[4], doctor_notes="") for m in meds]
                    from . import pharmacy  # local: pharmacy imports fastapi bits
                    pharmacy.save_prescription(conn, cur["id"], d["name"], items)
                sm.complete(conn, cur["id"])
            res = sm.call_next(conn, d["opd_code"], d["id"])
            out["opds"].add(d["opd_code"])
            if res["called"]:
                out["called"].append(res["called"])

        # 3. arrivals: keep every department busy, within caps
        at_counter = conn.execute("SELECT COUNT(*) FROM intakes WHERE is_bot=1 AND status IN ('DRAFT','PRE_BOOKED',"
                                  "'ESCALATED') AND service_date=?", (today,)).fetchone()[0]
        for opd in sm.list_opds(conn):
            code = opd["code"]
            if code not in COMPLAINTS or not opd["is_open"] or at_counter >= BOT_AT_COUNTER_MAX:
                continue
            n_docs = conn.execute("SELECT COUNT(*) FROM users WHERE is_bot=1 AND role='DOCTOR' AND active=1 "
                                  "AND opd_code=?", (code,)).fetchone()[0]
            waiting = conn.execute("SELECT COUNT(*) FROM tokens WHERE is_bot=1 AND status='WAITING' AND opd_code=? "
                                   "AND service_date=?", (code, today)).fetchone()[0]
            if n_docs and waiting < n_docs * BOT_WAITING_PER_DOCTOR and random.random() < 0.45:
                if _new_bot_intake(conn, s, code):
                    at_counter += 1
                    out["counter"] = True

        # 4. pharmacy: bot pharmacists dispense bot prescriptions
        for o in conn.execute("SELECT o.id, o.created_at FROM pharmacy_orders o JOIN tokens t ON t.id=o.token_id "
                              "WHERE t.is_bot=1 AND o.status='PENDING' ORDER BY o.id LIMIT 3").fetchall():
            if _age_s(o["created_at"]) >= _spread(o["id"], 15, 40):
                _dispense_bot_order(conn, o["id"])

        # 5. emergency desk: an occasional bot ambulance case, moved along step by step
        active = [c for c in emergency.list_active(conn) if c.get("is_bot")]
        for c in active:
            if _age_s(c["updated_at"]) >= _spread(c["id"], 10, 20):
                what = _emergency_step(conn, c)
                if what:
                    out["emergency"].append((emergency._case(conn, c["id"]), what))
        free_amb = conn.execute("SELECT COUNT(*) FROM emergency_ambulances WHERE status='AVAILABLE'").fetchone()[0]
        last = conn.execute("SELECT MAX(created_at) FROM emergency_cases WHERE is_bot=1").fetchone()[0]
        if (len(active) < BOT_EMERGENCIES_MAX and free_amb >= 2 and random.random() < 0.04
                and (last is None or _age_s(last) >= EMERGENCY_GAP_S)):
            gender = random.choice(["F", "M"])
            case = emergency.create_case(conn, name=f"{random.choice(FIRST[gender])} {random.choice(LAST)}",
                                         phone="9000000000", address=random.choice(ADDRESSES), token_slug=None)
            conn.execute("UPDATE emergency_cases SET is_bot=1 WHERE id=?", (case["id"],))
            out["emergency"].append((emergency._case(conn, case["id"]), "new ambulance request"))
    return out


# --------------------------------------------------------------------------- async loop + controls


async def _publish(hub, out: dict[str, Any], state: dict[str, float]) -> None:
    from .. import flows  # local: flows imports hub
    from ..routers.emergency_api import changed
    for opd in sorted(out["opds"]):
        await flows._queue_changed(hub, opd, "demo_traffic")
    if out["counter"]:
        await flows._queue_changed(hub, None, "demo_traffic")
    for t in out["called"]:
        loop_t = asyncio.get_running_loop().time()
        if t["is_bot"] and loop_t - state.get("announced", 0.0) < ANNOUNCE_EVERY_S:
            continue
        state["announced"] = loop_t
        ann = hub.next_announcement({"opd_code": t["opd_code"], "token_number": t["token_number"],
                                     "room_number": t["room_number"], "repeat": 1, "gap_ms": 4000, "chime": True,
                                     **flows.tts_service.announcement(t["token_number"], t["room_number"])})
        await hub.bus.publish("display_announce", "DOCTOR", "DISPLAY",
                              f"[/doctor] {t['opd_code']} → Token {t['token_number']} → Room {t['room_number']}",
                              payload=ann, persist=False)
    for case, what in out["emergency"]:
        await changed(hub, case, what)
    for intake_id in out["real_to_confirm"]:  # a real patient nobody at the counter handled
        try:
            with hub.tx() as conn:
                intake = sm.get_intake(conn, intake_id)
            if intake["status"] not in sm.CONFIRMABLE or intake["is_bot"]:
                continue
            await flows.counter_confirm(hub, intake_id, SimpleNamespace(
                final_opd=intake["suggested_opd"] or "MED", priority_reason=None, clerk_note="Demo counter (auto)",
                patient_name=None, patient_age=None, gender=None, patient_id=None))
        except sm.DomainError as exc:
            log.info("demo counter could not confirm a real intake", extra={"intake_id": intake_id, "error": exc.code})


async def loop(hub) -> None:
    state: dict[str, float] = {}
    log.info("demo traffic started")
    while True:
        try:
            out = await asyncio.to_thread(tick, hub)
            await _publish(hub, out, state)
            with hub.db.read() as conn:
                if not running(conn):
                    break
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - the demo must never take the site down
            log.exception("demo traffic tick failed")
        await asyncio.sleep(TICK_S)
    log.info("demo traffic stopped")


def ensure_task(hub) -> None:
    task = getattr(hub, "traffic_task", None)
    if task is None or task.done():
        hub.traffic_task = asyncio.get_running_loop().create_task(loop(hub))


def _warm_up(conn, settings) -> None:
    """Busy from the first second: each bot doctor gets one patient in the cabin and two waiting, plus a few
    patients at the counter. Skipped if bot patients already exist today."""
    today = clock.today().isoformat()
    if conn.execute("SELECT 1 FROM tokens WHERE is_bot=1 AND service_date=? LIMIT 1", (today,)).fetchone():
        return
    doctors = conn.execute("SELECT id, opd_code FROM users WHERE is_bot=1 AND role='DOCTOR' AND active=1").fetchall()
    for _ in range(3):
        for opd in sorted({d["opd_code"] for d in doctors}):
            for _ in range(sum(1 for d in doctors if d["opd_code"] == opd)):
                intake = _new_bot_intake(conn, settings, opd)
                if intake:
                    sm.confirm_intake(conn, settings, intake["id"], final_opd=opd)
    for d in doctors:
        sm.call_next(conn, d["opd_code"], d["id"])
    for opd in random.sample(sorted(COMPLAINTS), k=4):
        _new_bot_intake(conn, settings, opd)


def start(hub) -> dict[str, Any]:
    with hub.tx() as conn:
        ensure_roster(conn, hub.settings.password_scrypt_n)
        set_meta(conn, "demo_traffic", "on")
        _warm_up(conn, hub.settings)
        out = status(conn)
    ensure_task(hub)
    return out


def _release_real_tokens(conn) -> None:
    """Real patients waiting for a bot doctor are moved to a human doctor (or the department queue)."""
    rows = conn.execute("SELECT t.id, t.opd_code FROM tokens t JOIN users u ON u.id=t.doctor_user_id "
                        "WHERE u.is_bot=1 AND t.is_bot=0 AND t.status IN ('WAITING','CALLING')").fetchall()
    for r in rows:
        doc_id, doc_name, room = sm._select_doctor(conn, r["opd_code"], strict=False)
        conn.execute("UPDATE tokens SET status='WAITING', doctor_user_id=?, doctor_name=?, room_number=? WHERE id=?",
                     (doc_id, doc_name, room, r["id"]))


def stop(hub) -> dict[str, Any]:
    with hub.tx() as conn:
        set_meta(conn, "demo_traffic", "off")
        _release_real_tokens(conn)
        return status(conn)


def clear(hub) -> dict[str, Any]:
    """Stop and delete everything bot-made (patients, tokens, prescriptions, cases, accounts, demo units)."""
    with hub.tx() as conn:
        set_meta(conn, "demo_traffic", "off")
        _release_real_tokens(conn)
        for c in conn.execute("SELECT id FROM emergency_cases WHERE is_bot=1 AND status='ACTIVE'").fetchall():
            emergency.resolve_case(conn, c["id"])
        bot_tokens = "SELECT id FROM tokens WHERE is_bot=1"
        conn.execute(f"DELETE FROM pharmacy_items WHERE order_id IN (SELECT id FROM pharmacy_orders WHERE token_id IN "
                     f"({bot_tokens}))")
        conn.execute(f"DELETE FROM pharmacy_orders WHERE token_id IN ({bot_tokens})")
        conn.execute("DELETE FROM emergency_cases WHERE is_bot=1")
        conn.execute("DELETE FROM tokens WHERE is_bot=1")
        pids = [r[0] for r in conn.execute("SELECT DISTINCT patient_id FROM intakes WHERE is_bot=1 AND patient_id "
                                           "IS NOT NULL").fetchall()]
        conn.execute("DELETE FROM intakes WHERE is_bot=1")
        for pid in pids:  # a patient row only bots used
            if not conn.execute("SELECT 1 FROM intakes WHERE patient_id=? LIMIT 1", (pid,)).fetchone():
                conn.execute("DELETE FROM patients WHERE id=?", (pid,))
        bots = "SELECT id FROM users WHERE is_bot=1"
        conn.execute(f"UPDATE tokens SET doctor_user_id=NULL WHERE doctor_user_id IN ({bots})")
        conn.execute(f"UPDATE emergency_cases SET doctor_user_id=NULL WHERE doctor_user_id IN ({bots})")
        conn.execute(f"DELETE FROM sessions WHERE user_id IN ({bots})")
        conn.execute("DELETE FROM users WHERE is_bot=1")
        for key in json.loads(get_meta(conn, "demo_traffic_resources") or "[]"):
            table = "emergency_ambulances" if key[0] == "a" else "emergency_rooms"
            ref = "ambulance_id" if key[0] == "a" else "room_id"
            if not conn.execute(f"SELECT 1 FROM emergency_cases WHERE {ref}=? LIMIT 1", (int(key[1:]),)).fetchone():
                conn.execute(f"DELETE FROM {table} WHERE id=? AND status='AVAILABLE'", (int(key[1:]),))
        conn.execute("DELETE FROM meta WHERE key='demo_traffic_resources'")
        return status(conn)
