"""SQLite (WAL) connection helper, schema migration and OPD seed data."""
from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

PRAGMAS = (
    "PRAGMA journal_mode = WAL;",
    "PRAGMA synchronous = NORMAL;",
    "PRAGMA foreign_keys = ON;",
    "PRAGMA busy_timeout = 5000;",
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS opd_config (
    code                TEXT PRIMARY KEY,
    name_en             TEXT NOT NULL,
    name_hi             TEXT NOT NULL,
    room_number         TEXT NOT NULL,
    wayfinding_hi       TEXT NOT NULL,
    line_color          TEXT NOT NULL DEFAULT '',
    walkin_ratio        INTEGER NOT NULL DEFAULT 2,
    booked_ratio        INTEGER NOT NULL DEFAULT 1,
    is_open             INTEGER NOT NULL DEFAULT 1,
    doctor_status       TEXT NOT NULL DEFAULT 'IN_OPD',
    next_token_seq      INTEGER NOT NULL DEFAULT 101,
    token_seq_base      INTEGER NOT NULL DEFAULT 101,
    -- interleaving state (persisted so restarts keep fairness)
    last_was_priority   INTEGER NOT NULL DEFAULT 0,
    cycle_pos           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS patients (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    phone               TEXT,
    name                TEXT NOT NULL,
    age                 INTEGER,
    gender              TEXT,
    abha_id             TEXT,
    created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_patients_phone ON patients(phone);

CREATE TABLE IF NOT EXISTS intakes (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    ref_code            TEXT UNIQUE,
    source              TEXT NOT NULL,
    status              TEXT NOT NULL,
    patient_id          INTEGER REFERENCES patients(id),
    phone               TEXT,
    patient_name        TEXT,
    patient_age         INTEGER,
    gender              TEXT,
    raw_transcript      TEXT NOT NULL,
    normalized_text     TEXT NOT NULL,
    answers_json        TEXT NOT NULL DEFAULT '{}',
    stt_confidence      REAL,
    stt_latency_ms      INTEGER,
    audio_path          TEXT,
    audio_expires_at    TEXT,
    is_red_flag         INTEGER NOT NULL DEFAULT 0,
    red_flag_source     TEXT,
    red_flag_triggers   TEXT DEFAULT '[]',
    emergency_acked_at  TEXT,
    suggested_opd       TEXT REFERENCES opd_config(code),
    final_opd           TEXT REFERENCES opd_config(code),
    opd_overridden      INTEGER NOT NULL DEFAULT 0,
    needs_review        INTEGER NOT NULL DEFAULT 0,
    llm_status          TEXT NOT NULL DEFAULT 'PENDING',
    llm_summary_json    TEXT,
    llm_latency_ms      INTEGER,
    retry_count         INTEGER NOT NULL DEFAULT 0,
    consent_given       INTEGER NOT NULL DEFAULT 1,
    duplicate_warning   INTEGER NOT NULL DEFAULT 0,
    clerk_note          TEXT,
    session_secret      TEXT,
    track_slug          TEXT UNIQUE,
    service_date        TEXT NOT NULL,
    created_at          TEXT NOT NULL,
    confirmed_at        TEXT,
    checkin_cutoff_at   TEXT,
    user_id             INTEGER              -- CLIENT account that booked it (household), if logged in
);
CREATE INDEX IF NOT EXISTS idx_intakes_status ON intakes(status);
CREATE INDEX IF NOT EXISTS idx_intakes_phone_day ON intakes(phone, service_date);

CREATE TABLE IF NOT EXISTS tokens (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    token_number        INTEGER NOT NULL,
    track_slug          TEXT UNIQUE NOT NULL,
    intake_id           INTEGER NOT NULL REFERENCES intakes(id),
    patient_id          INTEGER REFERENCES patients(id),
    opd_code            TEXT NOT NULL REFERENCES opd_config(code),
    room_number         TEXT NOT NULL,
    queue_bucket        TEXT NOT NULL DEFAULT 'WALKIN',
    priority_reason     TEXT,
    queue_position      REAL NOT NULL,
    status              TEXT NOT NULL DEFAULT 'WAITING',
    recall_count        INTEGER NOT NULL DEFAULT 0,
    referral_depth      INTEGER NOT NULL DEFAULT 0,
    parent_token_id     INTEGER REFERENCES tokens(id),
    referral_note       TEXT,
    doctor_user_id     INTEGER REFERENCES users(id),
    doctor_name        TEXT,
    next_stop_markers   TEXT NOT NULL DEFAULT '[]',
    is_next_day_priority INTEGER NOT NULL DEFAULT 0,
    service_date        TEXT NOT NULL,
    checked_in_at       TEXT NOT NULL,
    called_at           TEXT,
    completed_at        TEXT,
    expires_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tokens_opd_status ON tokens(opd_code, status);
CREATE INDEX IF NOT EXISTS idx_tokens_parent ON tokens(parent_token_id);

CREATE TABLE IF NOT EXISTS pharmacy_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_id INTEGER NOT NULL UNIQUE REFERENCES tokens(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'PENDING',
    fulfilment TEXT NOT NULL DEFAULT 'COUNTER_PICKUP',
    delivery_address_json TEXT,
    delivery_charge REAL NOT NULL DEFAULT 0,
    subtotal REAL NOT NULL DEFAULT 0,
    tax REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 0,
    grand_total REAL NOT NULL DEFAULT 0,
    payment_status TEXT NOT NULL DEFAULT 'PENDING',
    payment_mode TEXT,
    doctor_name TEXT NOT NULL DEFAULT '',
    supplied_at TEXT,
    supplied_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pharmacy_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES pharmacy_orders(id) ON DELETE CASCADE,
    medicine_name TEXT NOT NULL,
    dosage TEXT NOT NULL DEFAULT '',
    frequency TEXT NOT NULL DEFAULT '',
    duration TEXT NOT NULL DEFAULT '',
    prescribed_quantity INTEGER NOT NULL DEFAULT 1,
    dispensed_quantity INTEGER NOT NULL DEFAULT 0,
    doctor_notes TEXT NOT NULL DEFAULT '',
    availability TEXT NOT NULL DEFAULT 'AVAILABLE',
    substitution_note TEXT NOT NULL DEFAULT '',
    unit_price REAL NOT NULL DEFAULT 0,
    tax_rate REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_items_order ON pharmacy_items(order_id);

-- ------------------------------------------------------------------ emergency ambulance (ported from f-santosh)
CREATE TABLE IF NOT EXISTS emergency_ambulances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    unit_code TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'AVAILABLE',
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS emergency_rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL UNIQUE,
    room_type TEXT NOT NULL DEFAULT 'WARD',
    status TEXT NOT NULL DEFAULT 'AVAILABLE',
    updated_at TEXT NOT NULL
);
-- on-call doctors are users (role DOCTOR, on_call=1); their AVAILABLE/ASSIGNED state is users.emergency_status
CREATE TABLE IF NOT EXISTS emergency_cases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    case_ref TEXT NOT NULL UNIQUE,
    public_slug TEXT NOT NULL UNIQUE,
    token_id INTEGER REFERENCES tokens(id) ON DELETE SET NULL,
    intake_id INTEGER REFERENCES intakes(id) ON DELETE SET NULL,
    user_id INTEGER,
    patient_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    pickup_address TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    acknowledged_at TEXT,
    ambulance_id INTEGER REFERENCES emergency_ambulances(id) ON DELETE SET NULL,
    trip_status TEXT,
    eta_minutes INTEGER,
    trip_updated_at TEXT,
    room_id INTEGER REFERENCES emergency_rooms(id) ON DELETE SET NULL,
    doctor_user_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_emergency_cases_status ON emergency_cases(status, created_at);
CREATE INDEX IF NOT EXISTS idx_emergency_ambulances_status ON emergency_ambulances(status, id);
CREATE INDEX IF NOT EXISTS idx_emergency_rooms_status ON emergency_rooms(status, id);

CREATE TABLE IF NOT EXISTS web_otps (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    phone               TEXT NOT NULL,
    otp_hash            TEXT NOT NULL,
    verified            INTEGER NOT NULL DEFAULT 0,
    attempts            INTEGER NOT NULL DEFAULT 0,
    expires_at          TEXT NOT NULL,
    created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_otps_phone ON web_otps(phone);

CREATE TABLE IF NOT EXISTS audio_clips (
    ref                 TEXT PRIMARY KEY,
    path                TEXT NOT NULL,
    transcript          TEXT,
    confidence          REAL,
    latency_ms          INTEGER,
    size_bytes          INTEGER NOT NULL DEFAULT 0,
    intake_id           INTEGER REFERENCES intakes(id),
    created_at          TEXT NOT NULL,
    expires_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_events (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    channel             TEXT NOT NULL,
    stage               TEXT NOT NULL,
    severity            TEXT NOT NULL DEFAULT 'INFO',
    message             TEXT NOT NULL,
    latency_ms          INTEGER,
    meta_json           TEXT DEFAULT '{}',
    created_at          TEXT NOT NULL
);

-- ------------------------------------------------------------------ accounts
CREATE TABLE IF NOT EXISTS users (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    user_code           TEXT NOT NULL UNIQUE,
    role                TEXT NOT NULL CHECK (role IN ('CLIENT','DOCTOR','STAFF','ADMIN')),
    name                TEXT NOT NULL,
    phone               TEXT,
    password_hash       TEXT NOT NULL,
    opd_code            TEXT REFERENCES opd_config(code),
    desks               TEXT NOT NULL DEFAULT '[]',
    on_call             INTEGER NOT NULL DEFAULT 0,
    room_number         TEXT,
    duty_status         TEXT NOT NULL DEFAULT 'IN_OPD',
    last_assigned_at    TEXT,
    emergency_status    TEXT NOT NULL DEFAULT 'AVAILABLE',
    active              INTEGER NOT NULL DEFAULT 1,
    failed_logins       INTEGER NOT NULL DEFAULT 0,
    locked_until        TEXT,
    created_at          TEXT NOT NULL,
    last_login_at       TEXT
);
-- one CLIENT account per phone (= one household); staff may share a phone with their own patient account
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_client_phone ON users(phone) WHERE role = 'CLIENT';
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);

CREATE TABLE IF NOT EXISTS user_family (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name                TEXT NOT NULL,
    age                 INTEGER,
    gender              TEXT,
    created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_family_user ON user_family(user_id);

CREATE TABLE IF NOT EXISTS sessions (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash          TEXT NOT NULL UNIQUE,
    user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at          TEXT NOT NULL,
    expires_at          TEXT NOT NULL,
    revoked             INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS meta (
    key                 TEXT PRIMARY KEY,
    value               TEXT NOT NULL
);
"""

# code, name_en, name_hi, room, wayfinding_hi, line colour, token base
OPD_SEED = [
    ("MED", "General Medicine", "सामान्य चिकित्सा", "11", "नीली लाइन पकड़कर जाएं · Follow the Blue Line", "blue", 101),
    ("ORTHO", "Orthopaedics", "हड्डी रोग", "12", "हरी लाइन पकड़कर जाएं · Follow the Green Line", "green", 201),
    ("ENT", "ENT", "कान, नाक, गला", "14", "पीली लाइन पकड़कर जाएं · Follow the Yellow Line", "yellow", 301),
    ("GYN", "Gynaecology", "स्त्री रोग", "15", "गुलाबी लाइन पकड़कर जाएं · Follow the Pink Line", "pink", 401),
    ("PAED", "Paediatrics", "बाल रोग", "16", "नारंगी लाइन पकड़कर जाएं · Follow the Orange Line", "orange", 501),
]
OPD_CODES = tuple(o[0] for o in OPD_SEED)

# Accounts survive a demo reset (otherwise the admin pressing "reset" would be signed out and lose staff logins).
ACCOUNT_TABLES = ("sessions", "user_family", "users")
ALL_TABLES = ("system_events", "audio_clips", "web_otps", "emergency_cases", "emergency_rooms",
              "emergency_ambulances", "pharmacy_items", "pharmacy_orders", "tokens", "intakes",
              "patients", *ACCOUNT_TABLES, "opd_config", "meta")

# Columns added after the first release: CREATE TABLE IF NOT EXISTS does not add them to an existing database.
COLUMN_MIGRATIONS: dict[str, dict[str, str]] = {
    "intakes": {"user_id": "INTEGER", "is_bot": "INTEGER NOT NULL DEFAULT 0"},
    "users": {"room_number": "TEXT", "duty_status": "TEXT NOT NULL DEFAULT 'IN_OPD'", "last_assigned_at": "TEXT",
              "is_bot": "INTEGER NOT NULL DEFAULT 0"},
    "tokens": {"doctor_user_id": "INTEGER REFERENCES users(id)", "doctor_name": "TEXT",
               "is_bot": "INTEGER NOT NULL DEFAULT 0"},
    # is_bot = synthetic demo traffic (services/traffic.py): never mixed into real patients' turn order
    "emergency_cases": {"is_bot": "INTEGER NOT NULL DEFAULT 0"},
}


class Database:
    """Opens short-lived connections; writes are serialised with a process-wide lock."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self.write_lock = threading.RLock()

    def connect(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.path, timeout=5.0, isolation_level=None, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        for p in PRAGMAS:
            conn.execute(p)
        return conn

    @contextmanager
    def read(self) -> Iterator[sqlite3.Connection]:
        conn = self.connect()
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        """Serialised write transaction (BEGIN IMMEDIATE ... COMMIT / ROLLBACK)."""
        with self.write_lock:
            conn = self.connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                yield conn
                conn.execute("COMMIT")
            except BaseException:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

    def init(self) -> None:
        with self.write_lock:
            conn = self.connect()
            try:
                conn.executescript(SCHEMA)
                migrate_columns(conn)
                seed_opds(conn)
            finally:
                conn.close()

    def reset(self, keep_accounts: bool = True) -> None:
        with self.write_lock:
            conn = self.connect()
            try:
                conn.execute("PRAGMA foreign_keys = OFF;")
                for t in ALL_TABLES:
                    if keep_accounts and t in (*ACCOUNT_TABLES, "opd_config"):
                        continue
                    conn.execute(f"DROP TABLE IF EXISTS {t}")
                if keep_accounts:  # OPD rows are re-seeded fresh, but users.opd_code points at them
                    conn.execute("DELETE FROM opd_config")
                conn.execute("PRAGMA foreign_keys = ON;")
                conn.executescript(SCHEMA)
                migrate_columns(conn)
                seed_opds(conn)
                if keep_accounts:  # emergency cases were wiped: every on-call doctor is free again
                    conn.execute("UPDATE users SET emergency_status='AVAILABLE'")
            finally:
                conn.close()

    def journal_mode(self) -> str:
        with self.read() as conn:
            return conn.execute("PRAGMA journal_mode").fetchone()[0]


def migrate_columns(conn: sqlite3.Connection) -> None:
    for table, cols in COLUMN_MIGRATIONS.items():
        have = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        for col, ddl in cols.items():
            if col not in have:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")
    # Give legacy doctors a usable cabin and separate duplicate legacy rooms deterministically.
    for opd in conn.execute("SELECT code, room_number FROM opd_config ORDER BY code").fetchall():
        doctors = conn.execute("SELECT id, room_number FROM users WHERE role='DOCTOR' AND opd_code=? ORDER BY id",
                               (opd["code"],)).fetchall()
        used: set[str] = set()
        for doctor in doctors:
            room = doctor["room_number"] or opd["room_number"]
            if room in used:
                suffix = 2
                while f"{room}-{suffix}" in used:
                    suffix += 1
                room = f"{room}-{suffix}"
            used.add(room)
            if doctor["room_number"] != room:
                conn.execute("UPDATE users SET room_number=? WHERE id=?", (room, doctor["id"]))


def seed_opds(conn: sqlite3.Connection) -> None:
    for code, en, hi, room, way, color, base in OPD_SEED:
        conn.execute(
            """INSERT OR IGNORE INTO opd_config
               (code, name_en, name_hi, room_number, wayfinding_hi, line_color, next_token_seq, token_seq_base)
               VALUES (?,?,?,?,?,?,?,?)""",
            (code, en, hi, room, way, color, base, base),
        )


def get_meta(conn: sqlite3.Connection, key: str, default: str | None = None) -> str | None:
    row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row["value"] if row else default


def set_meta(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute("INSERT INTO meta(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))
