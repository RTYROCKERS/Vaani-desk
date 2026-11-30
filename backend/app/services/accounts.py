"""Accounts: users with role-based codes (C/D/S/A0001), scrypt passwords, opaque session tokens, household family.

Only stdlib crypto: hashlib.scrypt with a per-user random salt, constant-time comparison, and session tokens that
are 32 random bytes handed to the browser while only their SHA-256 is stored."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import sqlite3
from datetime import timedelta
from typing import Any

from .. import clock
from .. import state_machine as sm
from ..state_machine import DomainError

log = logging.getLogger("opd.accounts")

ROLES = ("CLIENT", "DOCTOR", "STAFF", "ADMIN")
PREFIX = {"CLIENT": "C", "DOCTOR": "D", "STAFF": "S", "ADMIN": "A"}
DESKS = ("COUNTER", "PHARMACY", "EMERGENCY")
MIN_PASSWORD = {"CLIENT": 6, "DOCTOR": 8, "STAFF": 8, "ADMIN": 8}
MAX_PASSWORD = 128
LOCK_AFTER_FAILURES = 5
LOCK_MINUTES = 15
MAX_FAMILY = 10
DEMO_PASSWORD = "demo1234"

# (code, role, name, phone, opd_code, desks, on_call)
DEMO_ACCOUNTS: tuple[tuple[str, str, str, str | None, str | None, list[str], int], ...] = (
    ("A0001", "ADMIN", "Hospital Admin", None, None, [], 0),
    ("D0001", "DOCTOR", "Dr. Sharma", None, "MED", [], 0),
    ("D0002", "DOCTOR", "Dr. Rao", None, "ORTHO", [], 1),
    ("S0001", "STAFF", "Counter Staff", None, None, ["COUNTER"], 0),
    ("S0002", "STAFF", "Pharmacist", None, None, ["PHARMACY"], 0),
    ("S0003", "STAFF", "Emergency Desk", None, None, ["EMERGENCY"], 0),
    ("C0001", "CLIENT", "Demo Patient", "9876500001", None, [], 0),
)
DEMO_HINT = {"A0001": "Admin", "D0001": "Doctor · MED", "D0002": "Doctor · ORTHO · on call",
             "S0001": "Counter", "S0002": "Pharmacy", "S0003": "Emergency desk", "C0001": "Patient"}


# --------------------------------------------------------------------------- passwords


def hash_password(password: str, n: int = 2 ** 14) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode(), salt=salt, n=n, r=8, p=1, maxmem=64 * 1024 * 1024, dklen=32)
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    return f"scrypt${n}$8$1${b64(salt)}${b64(dk)}"


def verify_password(password: str, stored: str | None) -> bool:
    try:
        algo, n, r, p, salt_b64, dk_b64 = (stored or "").split("$")
        if algo != "scrypt":
            return False
        expected = base64.b64decode(dk_b64)
        dk = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt_b64), n=int(n), r=int(r), p=int(p),
                            maxmem=64 * 1024 * 1024, dklen=len(expected))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(dk, expected)


def check_password_policy(role: str, password: str) -> None:
    if not isinstance(password, str) or len(password) < MIN_PASSWORD[role]:
        raise DomainError("weak_password", f"Password must be at least {MIN_PASSWORD[role]} characters", 422)
    if len(password) > MAX_PASSWORD:
        raise DomainError("weak_password", "Password is too long", 422)


# --------------------------------------------------------------------------- users


def public_user(u: dict[str, Any]) -> dict[str, Any]:
    """What the browser may see about an account (never the password hash or lockout counters)."""
    return {"id": u["id"], "user_code": u["user_code"], "role": u["role"], "name": u["name"],
            "phone": u["phone"], "opd_code": u["opd_code"], "desks": _desks(u.get("desks")),
            "room_number": u.get("room_number"), "duty_status": u.get("duty_status", "IN_OPD"),
            "on_call": bool(u["on_call"]), "active": bool(u["active"]), "is_bot": bool(u.get("is_bot")),
            "created_at": u["created_at"],
            "last_login_at": u["last_login_at"]}


def _desks(raw: Any) -> list[str]:
    if isinstance(raw, list):
        return raw
    try:
        v = json.loads(raw or "[]")
    except ValueError:
        return []
    return [d for d in v if d in DESKS] if isinstance(v, list) else []


def get_user(conn: sqlite3.Connection, user_id: int) -> dict[str, Any]:
    u = sm.row(conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone())
    if not u:
        raise DomainError("user_not_found", "User not found", 404)
    return u


def get_user_by_code(conn: sqlite3.Connection, code: str) -> dict[str, Any]:
    u = sm.row(conn.execute("SELECT * FROM users WHERE user_code=?", (code.strip().upper(),)).fetchone())
    if not u:
        raise DomainError("user_not_found", "User not found", 404)
    return u


def next_code(conn: sqlite3.Connection, role: str) -> str:
    """Next C/D/S/A number for the role. Must run inside the same write transaction as the INSERT."""
    prefix = PREFIX[role]
    n = conn.execute("SELECT MAX(CAST(substr(user_code, 2) AS INTEGER)) FROM users WHERE role=?",
                     (role,)).fetchone()[0] or 0
    return f"{prefix}{n + 1:04d}"


def _clean_desks(role: str, desks: list[str] | None) -> list[str]:
    if role != "STAFF":
        return []
    out = list(dict.fromkeys(d for d in (desks or []) if d in DESKS))
    if not out:
        raise DomainError("desk_required", "Choose at least one desk for staff (counter, pharmacy or emergency)", 422)
    return out


def _clean_opd(conn: sqlite3.Connection, role: str, opd_code: str | None) -> str | None:
    if role != "DOCTOR":
        return None
    if not opd_code:
        raise DomainError("department_required", "Choose the doctor's department", 422)
    sm.get_opd(conn, opd_code)
    return opd_code


def create_user(conn: sqlite3.Connection, *, role: str, name: str, password: str, phone: str | None = None,
                opd_code: str | None = None, desks: list[str] | None = None, on_call: bool = False,
                room_number: str | None = None, duty_status: str = "IN_OPD",
                code: str | None = None, scrypt_n: int = 2 ** 14, check_policy: bool = True) -> dict[str, Any]:
    if role not in ROLES:
        raise DomainError("invalid_role", "Unknown role", 422)
    if check_policy:
        check_password_policy(role, password)
    name = (name or "").strip()
    if not name:
        raise DomainError("name_required", "Enter a name", 422)
    phone = sm.normalize_phone(phone, required=role == "CLIENT")
    if role == "CLIENT" and conn.execute("SELECT 1 FROM users WHERE role='CLIENT' AND phone=?", (phone,)).fetchone():
        raise DomainError("phone_registered", "This phone number already has an account. Log in instead.", 409)
    desks_v = _clean_desks(role, desks)
    opd = _clean_opd(conn, role, opd_code)
    room = (room_number or (sm.get_opd(conn, opd)["room_number"] if opd else None)) if role == "DOCTOR" else None
    if role == "DOCTOR" and conn.execute(
            "SELECT 1 FROM users WHERE role='DOCTOR' AND active=1 AND opd_code=? AND room_number=?",
            (opd, room)).fetchone():
        raise DomainError("room_in_use", "Another active doctor in this department already uses that room", 409)
    code = code or next_code(conn, role)
    cur = conn.execute(
        "INSERT INTO users(user_code, role, name, phone, password_hash, opd_code, desks, on_call, room_number, duty_status, created_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (code, role, name[:80], phone, hash_password(password, scrypt_n), opd, json.dumps(desks_v),
         int(bool(on_call) and role == "DOCTOR"), room, duty_status if role == "DOCTOR" else "IN_OPD", clock.ts()))
    return get_user(conn, cur.lastrowid)


def update_user(conn: sqlite3.Connection, user: dict[str, Any], changes: dict[str, Any],
                scrypt_n: int = 2 ** 14) -> dict[str, Any]:
    role = user["role"]
    sets: dict[str, Any] = {}
    if changes.get("name") is not None:
        if not changes["name"].strip():
            raise DomainError("name_required", "Enter a name", 422)
        sets["name"] = changes["name"].strip()[:80]
    if "phone" in changes and changes["phone"] is not None:
        phone = sm.normalize_phone(changes["phone"], required=role == "CLIENT")
        if role == "CLIENT" and conn.execute("SELECT 1 FROM users WHERE role='CLIENT' AND phone=? AND id!=?",
                                             (phone, user["id"])).fetchone():
            raise DomainError("phone_registered", "Another patient account already uses this phone number", 409)
        sets["phone"] = phone
    if changes.get("opd_code") is not None:
        sets["opd_code"] = _clean_opd(conn, role, changes["opd_code"])
    target_opd = sets.get("opd_code", user.get("opd_code"))
    if role == "DOCTOR" and "room_number" in changes:
        room = (changes["room_number"] or sm.get_opd(conn, target_opd)["room_number"]).strip()
        sets["room_number"] = room
    elif role == "DOCTOR" and "opd_code" in sets and not user.get("room_number"):
        sets["room_number"] = sm.get_opd(conn, target_opd)["room_number"]
    if role == "DOCTOR" and ("opd_code" in sets or "room_number" in sets or changes.get("active") is True):
        room = sets.get("room_number", user.get("room_number"))
        if conn.execute("SELECT 1 FROM users WHERE role='DOCTOR' AND active=1 AND opd_code=? AND room_number=? AND id!=?",
                        (target_opd, room, user["id"])).fetchone():
            raise DomainError("room_in_use", "Another active doctor in this department already uses that room", 409)
    if role == "DOCTOR" and changes.get("duty_status") is not None:
        sets["duty_status"] = changes["duty_status"]
    if changes.get("desks") is not None:
        sets["desks"] = json.dumps(_clean_desks(role, changes["desks"]))
    if changes.get("on_call") is not None:
        sets["on_call"] = int(bool(changes["on_call"]) and role == "DOCTOR")
    revoke = False
    if changes.get("active") is not None:
        sets["active"] = int(bool(changes["active"]))
        revoke = not changes["active"]
    if changes.get("password"):
        check_password_policy(role, changes["password"])
        sets["password_hash"] = hash_password(changes["password"], scrypt_n)
        sets["failed_logins"], sets["locked_until"] = 0, None
        revoke = True
    if sets:
        conn.execute(f"UPDATE users SET {', '.join(f'{k}=?' for k in sets)} WHERE id=?", (*sets.values(), user["id"]))
    if revoke:
        revoke_sessions(conn, user["id"])
    return get_user(conn, user["id"])


def list_users(conn: sqlite3.Connection, role: str | None = None) -> list[dict[str, Any]]:
    sql, args = "SELECT * FROM users", []
    if role:
        sql += " WHERE role=?"
        args.append(role)
    sql += " ORDER BY role, user_code"
    return [public_user(dict(r)) for r in conn.execute(sql, args).fetchall()]


# --------------------------------------------------------------------------- login


def find_login_candidates(conn: sqlite3.Connection, login: str) -> list[dict[str, Any]]:
    login = (login or "").strip()
    if len(login) >= 2 and login[0].upper() in PREFIX.values() and login[1:].isdigit():
        r = conn.execute("SELECT * FROM users WHERE user_code=?", (login.upper(),)).fetchone()
        return [dict(r)] if r else []
    try:
        phone = sm.normalize_phone(login, required=True)
    except DomainError:
        return []
    # the patient account first: a doctor who is also a patient logs in to staff screens with their D-code
    return [dict(r) for r in conn.execute(
        "SELECT * FROM users WHERE phone=? ORDER BY CASE role WHEN 'CLIENT' THEN 0 ELSE 1 END, id", (phone,))]


def _locked(u: dict[str, Any]) -> bool:
    return bool(u.get("locked_until")) and u["locked_until"] > clock.ts()


def authenticate(conn: sqlite3.Connection, login: str, password: str,
                 dummy_n: int = 2 ** 14) -> tuple[dict[str, Any] | None, DomainError | None]:
    """Password login → (user, None) or (None, error). Returns instead of raising so the caller can COMMIT the
    failure counter: 5 wrong passwords lock the account for 15 minutes (persisted in SQLite)."""
    users = [u for u in find_login_candidates(conn, login) if u["active"]]
    if not users:
        verify_password(password, hash_password("x", dummy_n))  # similar work either way
        return None, DomainError("invalid_login", "Wrong ID / phone or password", 401)
    if all(_locked(u) for u in users):
        return None, DomainError("account_locked", f"Too many wrong passwords. Try again in {LOCK_MINUTES} minutes "
                                 "or reset your password.", 423)
    for u in users:
        if not _locked(u) and verify_password(password, u["password_hash"]):
            conn.execute("UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=?", (u["id"],))
            return get_user(conn, u["id"]), None
    for u in users:
        if _locked(u):
            continue
        fails = u["failed_logins"] + 1
        if fails >= LOCK_AFTER_FAILURES:
            conn.execute("UPDATE users SET failed_logins=0, locked_until=? WHERE id=?",
                         (clock.ts(clock.now() + timedelta(minutes=LOCK_MINUTES)), u["id"]))
        else:
            conn.execute("UPDATE users SET failed_logins=? WHERE id=?", (fails, u["id"]))
    return None, DomainError("invalid_login", "Wrong ID / phone or password", 401)


# --------------------------------------------------------------------------- sessions


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def session_ttl(settings: Any, role: str) -> timedelta:
    if role == "CLIENT":
        return timedelta(days=settings.session_days_client)
    return timedelta(hours=settings.session_hours_staff)


def create_session(conn: sqlite3.Connection, settings: Any, user: dict[str, Any]) -> str:
    token = secrets.token_urlsafe(32)
    now = clock.now()
    conn.execute("INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)",
                 (_token_hash(token), user["id"], clock.ts(now), clock.ts(now + session_ttl(settings, user["role"]))))
    conn.execute("UPDATE users SET last_login_at=? WHERE id=?", (clock.ts(now), user["id"]))
    return token


def user_for_token(conn: sqlite3.Connection, token: str | None) -> dict[str, Any] | None:
    if not token or len(token) > 200:
        return None
    r = conn.execute(
        "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.token_hash=? AND s.revoked=0 AND s.expires_at > ? AND u.active=1",
        (_token_hash(token), clock.ts())).fetchone()
    return dict(r) if r else None


def revoke_token(conn: sqlite3.Connection, token: str) -> None:
    conn.execute("UPDATE sessions SET revoked=1 WHERE token_hash=?", (_token_hash(token),))


def revoke_sessions(conn: sqlite3.Connection, user_id: int, except_token: str | None = None) -> None:
    if except_token:
        conn.execute("UPDATE sessions SET revoked=1 WHERE user_id=? AND token_hash!=?",
                     (user_id, _token_hash(except_token)))
    else:
        conn.execute("UPDATE sessions SET revoked=1 WHERE user_id=?", (user_id,))


def purge_sessions(conn: sqlite3.Connection) -> int:
    """Retention: drop expired / revoked sessions older than a day."""
    cutoff = clock.ts(clock.now() - timedelta(days=1))
    return conn.execute("DELETE FROM sessions WHERE expires_at < ? OR (revoked=1 AND created_at < ?)",
                        (clock.ts(), cutoff)).rowcount


# --------------------------------------------------------------------------- family


def family(conn: sqlite3.Connection, user_id: int) -> list[dict[str, Any]]:
    return [dict(r) for r in conn.execute(
        "SELECT id, name, age, gender FROM user_family WHERE user_id=? ORDER BY id", (user_id,))]


def add_family(conn: sqlite3.Connection, user_id: int, name: str, age: int | None, gender: str | None) -> dict[str, Any]:
    if conn.execute("SELECT COUNT(*) FROM user_family WHERE user_id=?", (user_id,)).fetchone()[0] >= MAX_FAMILY:
        raise DomainError("family_full", f"A household can list up to {MAX_FAMILY} people", 409)
    cur = conn.execute("INSERT INTO user_family(user_id, name, age, gender, created_at) VALUES (?,?,?,?,?)",
                       (user_id, name.strip()[:80], age, gender, clock.ts()))
    return dict(conn.execute("SELECT id, name, age, gender FROM user_family WHERE id=?", (cur.lastrowid,)).fetchone())


def remove_family(conn: sqlite3.Connection, user_id: int, member_id: int) -> None:
    if conn.execute("DELETE FROM user_family WHERE id=? AND user_id=?", (member_id, user_id)).rowcount != 1:
        raise DomainError("not_found", "Family member not found", 404)


# --------------------------------------------------------------------------- visits (household bookings)


def visits(conn: sqlite3.Connection, user_id: int, limit: int = 20) -> list[dict[str, Any]]:
    """The household's bookings: reference, department, date, stage and tracker link. No medical history."""
    out = []
    for i in conn.execute("SELECT * FROM intakes WHERE user_id=? ORDER BY id DESC LIMIT ?", (user_id, limit)):
        tok = conn.execute("SELECT * FROM tokens WHERE intake_id=? ORDER BY id DESC LIMIT 1", (i["id"],)).fetchone()
        opd_code = (tok["opd_code"] if tok else None) or i["final_opd"] or i["suggested_opd"]
        stage = tok["status"] if tok else i["status"]
        out.append({"ref_code": i["ref_code"], "patient_name": i["patient_name"], "opd_code": opd_code,
                    "service_date": i["service_date"], "stage": stage,
                    "token_number": tok["token_number"] if tok else None,
                    "track_slug": (tok["track_slug"] if tok else None) or i["track_slug"]})
    return out


# --------------------------------------------------------------------------- bootstrap


def bootstrap(conn: sqlite3.Connection, settings: Any) -> dict[str, Any]:
    """First admin from ADMIN_INITIAL_PASSWORD; demo accounts only outside production (DEMO_MODE / development)."""
    created: list[str] = []
    has_admin = conn.execute("SELECT 1 FROM users WHERE role='ADMIN' AND active=1").fetchone()
    if not has_admin and settings.admin_initial_password:
        create_user(conn, role="ADMIN", name="Administrator", password=settings.admin_initial_password,
                    phone=settings.admin_initial_phone or None, code="A0001" if not conn.execute(
                        "SELECT 1 FROM users WHERE user_code='A0001'").fetchone() else None,
                    scrypt_n=settings.password_scrypt_n)
        created.append("A0001")
    if settings.demo_accounts_enabled:
        for code, role, name, phone, opd, desks, on_call in DEMO_ACCOUNTS:
            if conn.execute("SELECT 1 FROM users WHERE user_code=?", (code,)).fetchone():
                continue
            if phone and conn.execute("SELECT 1 FROM users WHERE role='CLIENT' AND phone=?", (phone,)).fetchone():
                continue
            create_user(conn, role=role, name=name, password=DEMO_PASSWORD, phone=phone, opd_code=opd, desks=desks,
                        on_call=bool(on_call), code=code, scrypt_n=settings.password_scrypt_n, check_policy=False)
            created.append(code)
    return {"created": created}


def demo_accounts_hint(settings: Any) -> list[dict[str, str]] | None:
    if not settings.demo_accounts_enabled:
        return None
    return [{"code": c, "label": DEMO_HINT[c], "password": DEMO_PASSWORD} for c, *_ in DEMO_ACCOUNTS]
