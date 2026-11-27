"""Structured (JSON) logging. Never log PINs, OTPs, phone numbers or patient words."""
from __future__ import annotations

import json
import logging
import re
import sys
from datetime import datetime, timezone

_RESERVED = set(logging.LogRecord("", 0, "", 0, "", (), None).__dict__) | {"message", "asctime", "color_message"}


_QUERY = re.compile(r"\?[^\s\"']+")
_TRACK = re.compile(r"(/track/)[^\s\"'/?]+")


class RedactFilter(logging.Filter):
    """Last line of defence for third-party log lines (e.g. uvicorn's 'WebSocket /ws/counter?pin=…
    [accepted]'): strips query strings (staff PIN, tracker slug) and track slugs in paths."""

    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        red = _TRACK.sub(r"\1<slug>", _QUERY.sub("?<redacted>", msg))
        if red != msg:
            record.msg, record.args = red, None
        return True


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        out = {
            "ts": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        for k, v in record.__dict__.items():
            if k not in _RESERVED and not k.startswith("_"):
                out[k] = v
        if record.exc_info:
            out["exc"] = self.formatException(record.exc_info)
        return json.dumps(out, ensure_ascii=False, default=str)


def configure(level: str = "INFO", json_logs: bool = True) -> None:
    root = logging.getLogger()
    root.setLevel(level.upper())
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter() if json_logs else logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    handler.addFilter(RedactFilter())
    root.handlers = [handler]
    for name in ("uvicorn", "uvicorn.error"):
        logging.getLogger(name).handlers = []
        logging.getLogger(name).propagate = True
    logging.getLogger("uvicorn.access").disabled = True  # replaced by our request log (no query strings)
    logging.getLogger("httpx").setLevel("WARNING")
