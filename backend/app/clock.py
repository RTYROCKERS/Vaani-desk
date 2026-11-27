"""Single source of 'now' (hospital local time). Tests can freeze/advance it."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

_tz = ZoneInfo("Asia/Kolkata")
_fixed: datetime | None = None

FMT = "%Y-%m-%d %H:%M:%S"


def configure(tz_name: str) -> None:
    global _tz
    _tz = ZoneInfo(tz_name)


def set_fixed(dt: datetime | None) -> None:
    """Freeze the clock (naive datetimes are interpreted as hospital local time)."""
    global _fixed
    if dt is not None and dt.tzinfo is None:
        dt = dt.replace(tzinfo=_tz)
    _fixed = dt


def advance(**kwargs: float) -> None:
    global _fixed
    _fixed = (_fixed or now()) + timedelta(**kwargs)


def now() -> datetime:
    return _fixed if _fixed is not None else datetime.now(_tz)


def today() -> date:
    return now().date()


def ts(dt: datetime | None = None) -> str:
    """Local timestamp string as stored in SQLite."""
    return (dt or now()).strftime(FMT)


def parse(s: str) -> datetime:
    return datetime.strptime(s, FMT).replace(tzinfo=_tz)


def day_end(d: date | None = None, hhmm: str = "23:59") -> datetime:
    h, m = (int(x) for x in hhmm.split(":"))
    return datetime.combine(d or today(), time(h, m, 59), tzinfo=_tz)
