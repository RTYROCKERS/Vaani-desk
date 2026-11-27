#!/usr/bin/env python3
"""Download the pinned Whisper + Piper artefacts listed in models.lock.json and verify them.

Every file is checked against its exact size; sha256 is checked when recorded (FETCH_STRICT=1 makes a missing
sha256 an error). Computed hashes are printed so they can be pinned in models.lock.json.

Usage: python scripts/fetch_models.py --lock models.lock.json --out /models
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import urllib.request
from pathlib import Path

HF = os.environ.get("HF_ENDPOINT", "https://huggingface.co").rstrip("/")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch(repo: str, revision: str, rel: str, dest: Path, size: int, digest: str, strict: bool) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not (dest.exists() and dest.stat().st_size == size):
        url = f"{HF}/{repo}/resolve/{revision}/{rel}"
        tmp = dest.with_suffix(dest.suffix + ".part")
        with urllib.request.urlopen(url, timeout=120) as r, tmp.open("wb") as f:  # noqa: S310 (fixed https host)
            shutil.copyfileobj(r, f, 1 << 20)
        tmp.replace(dest)
    got_size = dest.stat().st_size
    if got_size != size:
        sys.exit(f"SIZE MISMATCH {repo}/{rel}: expected {size}, got {got_size}")
    got = sha256(dest)
    if digest:
        if got != digest:
            sys.exit(f"SHA256 MISMATCH {repo}/{rel}: expected {digest}, got {got}")
        print(f"ok      {repo}@{revision}/{rel} sha256={got}")
    elif strict:
        sys.exit(f"FETCH_STRICT=1 but no sha256 pinned for {repo}/{rel} (computed {got})")
    else:
        print(f"UNPINNED {repo}@{revision}/{rel} size={size} sha256={got}  <- record this in models.lock.json")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--lock", type=Path, default=Path("models.lock.json"))
    ap.add_argument("--out", type=Path, default=Path("/models"))
    a = ap.parse_args()
    lock = json.loads(a.lock.read_text())
    strict = os.environ.get("FETCH_STRICT", "0") == "1"
    w = lock["whisper"]
    for rel, meta in w["files"].items():
        fetch(w["repo"], w["revision"], rel, a.out / "whisper" / w["name"] / rel, meta["size"], meta["sha256"], strict)
    p = lock["piper"]
    for rel, meta in p["files"].items():
        fetch(p["repo"], p["revision"], rel, a.out / "piper" / Path(rel).name, meta["size"], meta["sha256"], strict)


if __name__ == "__main__":
    main()
