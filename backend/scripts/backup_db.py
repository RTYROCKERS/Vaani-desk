#!/usr/bin/env python3
"""Safe online SQLite backup (works while the server is running, WAL-consistent).

Usage: python scripts/backup_db.py [--db data/hospital.db] [--out data/backups] [--keep 14]
"""
from __future__ import annotations

import argparse
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.config import get_settings  # noqa: E402


def backup(db: Path, out_dir: Path, keep: int) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    dest = out_dir / f"hospital-{datetime.now().strftime('%Y%m%d-%H%M%S')}.db"
    src = sqlite3.connect(db)
    dst = sqlite3.connect(dest)
    try:
        src.backup(dst)
        ok = dst.execute("PRAGMA integrity_check").fetchone()[0]
        if ok != "ok":
            raise RuntimeError(f"integrity check failed: {ok}")
    finally:
        dst.close()
        src.close()
    backups = sorted(out_dir.glob("hospital-*.db"))
    for old in backups[:-keep] if keep > 0 else []:
        old.unlink()
    return dest


def main() -> None:
    s = get_settings()
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--db", type=Path, default=s.resolved_db_path)
    ap.add_argument("--out", type=Path, default=s.data_dir / "backups")
    ap.add_argument("--keep", type=int, default=14)
    a = ap.parse_args()
    if not a.db.exists():
        sys.exit(f"database not found: {a.db}")
    print(backup(a.db, a.out, a.keep))


if __name__ == "__main__":
    main()
