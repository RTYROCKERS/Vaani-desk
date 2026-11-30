"""Retention + expiry worker: 30-day audio + delivery-address purge, orphan clip cleanup, end-of-day token expiry, log pruning."""
from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from pathlib import Path

from .. import clock
from .. import state_machine as sm

log = logging.getLogger("opd.retention")


def _safe_unlink(audio_dir: Path, rel: str | None) -> bool:
    if not rel:
        return False
    p = (audio_dir / rel).resolve()
    if audio_dir.resolve() not in p.parents:
        return False
    try:
        p.unlink()
        return True
    except FileNotFoundError:
        return False


def run_once(hub) -> dict[str, int]:
    s = hub.settings
    audio_dir = s.resolved_audio_dir
    now = clock.ts()
    orphan_cut = clock.ts(clock.now() - timedelta(hours=s.orphan_audio_hours))
    out = {"audio_deleted": 0, "orphans_deleted": 0, "tokens_expired": 0, "otps_deleted": 0, "events_pruned": 0, "addresses_cleared": 0}
    with hub.tx() as conn:
        rows = conn.execute("SELECT ref, path, intake_id FROM audio_clips WHERE expires_at < ? "
                            "OR (intake_id IS NULL AND created_at < ?)", (now, orphan_cut)).fetchall()
        for r in rows:
            _safe_unlink(audio_dir, r["path"])
            conn.execute("DELETE FROM audio_clips WHERE ref=?", (r["ref"],))
            conn.execute("UPDATE intakes SET audio_path=NULL WHERE audio_path=?", (r["path"],))
            out["audio_deleted" if r["intake_id"] else "orphans_deleted"] += 1
        for r in conn.execute("SELECT id, audio_path FROM intakes WHERE audio_path IS NOT NULL AND audio_expires_at < ?",
                              (now,)).fetchall():
            _safe_unlink(audio_dir, r["audio_path"])
            conn.execute("UPDATE intakes SET audio_path=NULL WHERE id=?", (r["id"],))
            out["audio_deleted"] += 1
        cur = conn.execute(f"UPDATE tokens SET status=? WHERE status IN ({','.join('?' * len(sm.LIVE_TOKEN))}) "
                           "AND expires_at < ?", (sm.EXPIRED, *sm.LIVE_TOKEN, now))
        out["tokens_expired"] = cur.rowcount
        out["otps_deleted"] = conn.execute("DELETE FROM web_otps WHERE created_at < ?",
                                           (clock.ts(clock.now() - timedelta(days=1)),)).rowcount
        out["events_pruned"] = conn.execute("DELETE FROM system_events WHERE created_at < ?",
                                            (clock.ts(clock.now() - timedelta(days=s.retention_days)),)).rowcount
        from . import accounts  # local import: accounts imports state_machine
        out["sessions_purged"] = accounts.purge_sessions(conn)
        # home-delivery addresses are personal data: keep them only for the retention window
        out["addresses_cleared"] = conn.execute(
            "UPDATE pharmacy_orders SET delivery_address_json=NULL WHERE delivery_address_json IS NOT NULL "
            "AND updated_at < ?", (clock.ts(clock.now() - timedelta(days=s.retention_days)),)).rowcount
        known = {r["path"] for r in conn.execute("SELECT path FROM audio_clips").fetchall()}
    # stray files on disk (e.g. crash between write and insert)
    if audio_dir.exists():
        cutoff = (clock.now() - timedelta(hours=s.orphan_audio_hours)).timestamp()
        for f in audio_dir.iterdir():
            if f.is_file() and f.name not in known and f.stat().st_mtime < cutoff:
                f.unlink(missing_ok=True)
                out["orphans_deleted"] += 1
    return out


async def loop(hub) -> None:
    interval = hub.settings.retention_interval_s
    while True:
        await asyncio.sleep(interval)
        try:
            res = run_once(hub)
            if any(res.values()):
                log.info("retention run", extra={"result": res})
        except Exception:
            log.exception("retention run failed")
