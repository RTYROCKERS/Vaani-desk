#!/usr/bin/env python3
"""Local launcher: binds 0.0.0.0:8000 and prints LAN URLs (zero keys needed; DEMO_MODE defaults to true)."""
from __future__ import annotations

import os
import socket

import uvicorn


def lan_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # no packets are sent
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    ip = lan_ip()
    print(f"\n  OPD Intake & Flow Hub API\n  local:  http://127.0.0.1:{port}\n  LAN:    http://{ip}:{port}"
          f"\n  health: http://{ip}:{port}/readyz\n  docs:   http://{ip}:{port}/docs\n")
    uvicorn.run("app.main:create_app", factory=True, host="0.0.0.0", port=port, proxy_headers=True)
