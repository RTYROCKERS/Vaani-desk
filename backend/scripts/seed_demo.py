#!/usr/bin/env python3
"""Reset the database and seed a realistic synthetic OPD state for demos.
Stop the server first (or use POST /api/demo/reset while it runs)."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import clock  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.hub import Hub  # noqa: E402
from app.services.demo import seed_demo  # noqa: E402


def main() -> None:
    s = get_settings()
    clock.configure(s.timezone)
    hub = Hub(s)
    hub.db.init()
    print(seed_demo(hub))


if __name__ == "__main__":
    main()
