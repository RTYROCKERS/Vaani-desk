"""Logs never carry the WS staff PIN (?pin=) or tracker slugs — including uvicorn's own WebSocket lines."""
import logging

from app.logging_setup import RedactFilter


def _rec(msg, *args):
    return logging.LogRecord("uvicorn.error", logging.INFO, __file__, 1, msg, args, None)


def test_uvicorn_websocket_line_is_redacted():
    r = _rec('%s - "WebSocket %s" [accepted]', ("172.30.10.2", 0), "/ws/counter?pin=8642")
    assert RedactFilter().filter(r)
    out = r.getMessage()
    assert "8642" not in out and "/ws/counter?<redacted>" in out


def test_track_slug_and_query_redacted():
    r = _rec("GET /api/track/AbCdEf123?s=AbCdEf123 done")
    RedactFilter().filter(r)
    assert "AbCdEf123" not in r.getMessage() and "/api/track/<slug>" in r.getMessage()


def test_plain_messages_untouched():
    r = _rec("startup %s", "ok")
    RedactFilter().filter(r)
    assert r.getMessage() == "startup ok" and r.args == ("ok",)
