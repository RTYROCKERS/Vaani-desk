#!/usr/bin/env python3
"""Live production checks for the OPD hub (Session 4). Run ONLY from the dispatch-only `prod-verify` workflow
(or by the owner). Talks to the public API exactly like the GitHub Pages frontend does.

    API_URL=https://<host> VERIFY_LOGIN=A0001 VERIFY_PASSWORD=... python3 infra/verify/prod_verify.py [--reset-db]
        [--login-lockout]
    API_URL=http://localhost:8000 python3 infra/verify/prod_verify.py --local   # local stack (demo account A0001)

Staff calls use an ADMIN session (POST /api/auth/login → Bearer token); ADMIN passes every role check.
Never prints the API host, the password, the session token, track slugs or full URLs: output names endpoints by path only, so it is safe
in public Actions logs. Writes a Markdown table to $GITHUB_STEP_SUMMARY when set, and JSON to --json.

Side effects on the production DB (synthetic demo data only): one kiosk intake (TTS→STT audio), one confirmed
token that the doctor flow calls + completes, one web booking. `call-next` on that OPD completes whoever is with
the doctor and calls patients ahead of ours (bounded), so run it before a demo, or pass --reset-db (reset unseeded
first, re-seed the sample queues at the end).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import random
import sys
import time
from typing import Any

import httpx
import websockets

# Frontend (GitHub Pages) base URL of the deploying repo; the workflow derives it from the repository name.
PAGES_BASE = os.environ.get("PAGES_BASE_URL", "https://rtyrockers.github.io/Vaani-desk").rstrip("/")
PAGES_ORIGIN = "/".join(PAGES_BASE.split("/")[:3])
LOCAL_ORIGIN = "http://localhost:8080"
FOREIGN_ORIGIN = "https://evil.example"
OPD = "ORTHO"
UA = {"User-Agent": "vaani-prod-verify/1"}


class Report:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []
        self.metrics: dict[str, Any] = {}

    def add(self, name: str, ok: bool | None, detail: str = "") -> None:
        # ok=None → informational / warning (does not fail the run)
        mark = {True: "PASS", False: "FAIL", None: "WARN"}[ok]
        self.rows.append({"check": name, "result": mark, "detail": detail})
        print(f"[{mark}] {name}" + (f" — {detail}" if detail else ""), flush=True)

    def metric(self, key: str, value: Any) -> None:
        self.metrics[key] = value
        print(f"  · {key} = {value}", flush=True)

    @property
    def failed(self) -> list[str]:
        return [r["check"] for r in self.rows if r["result"] == "FAIL"]

    def markdown(self) -> str:
        out = ["## Production verification", "", "| Check | Result | Detail |", "|---|---|---|"]
        out += [f"| {r['check']} | {r['result']} | {r['detail'].replace('|', '/')} |" for r in self.rows]
        out += ["", "### Latencies / metrics", "", "| Metric | Value |", "|---|---|"]
        out += [f"| {k} | {v} |" for k, v in self.metrics.items()]
        return "\n".join(out) + "\n"


def ms(t0: float) -> int:
    return int((time.perf_counter() - t0) * 1000)


class Verifier:
    def __init__(self, api: str, login: str, password: str, args: argparse.Namespace) -> None:
        self.api = api.rstrip("/")
        self.ws = "wss://" + self.api.split("://", 1)[1] if self.api.startswith("https://") else "ws://" + self.api.split("://", 1)[1]
        self.args = args
        self.local = bool(args.local)
        self.origin = LOCAL_ORIGIN if self.local else PAGES_ORIGIN
        self.r = Report()
        self.http = httpx.Client(base_url=self.api, timeout=30, headers={**UA, "Origin": self.origin})
        r = self.http.post("/api/auth/login", json={"login": login, "password": password})
        if r.status_code != 200:
            raise SystemExit(f"admin login failed: HTTP {r.status_code} (check VERIFY_LOGIN / VERIFY_PASSWORD)")
        self.token = r.json()["token"]
        self.staff = {"Authorization": f"Bearer {self.token}"}

    # ------------------------------------------------------------------ helpers
    def check(self, name: str, fn) -> Any:
        try:
            return fn()
        except AssertionError as e:
            self.r.add(name, False, str(e)[:300])
        except Exception as e:  # network errors etc.
            self.r.add(name, False, f"{type(e).__name__}: {str(e)[:200]}")
        return None

    async def ws_open(self, role: str, token: str | None = None, origin: str | None = None):
        url = f"{self.ws}/ws/{role}" + (f"?token={token}" if token is not None else "")
        return await websockets.connect(url, origin=origin or self.origin, user_agent_header=UA["User-Agent"], open_timeout=15)

    async def ws_close_code(self, role: str, token: str | None = None, origin: str | None = None) -> int | None:
        try:
            ws = await self.ws_open(role, token, origin)
        except websockets.InvalidStatus as e:  # rejected during the handshake (HTTP 403)
            return e.response.status_code
        try:
            await asyncio.wait_for(ws.recv(), 10)
            await ws.close()
            return 0  # accepted
        except websockets.ConnectionClosed as e:
            return e.rcvd.code if e.rcvd else None

    # ------------------------------------------------------------------ 1. health / config / CORS / auth
    def basics(self) -> None:
        def healthz():
            t0 = time.perf_counter(); r = self.http.get("/healthz")
            assert r.status_code == 200, f"HTTP {r.status_code}"
            self.r.add("GET /healthz", True, f"200 in {ms(t0)} ms")
        self.check("GET /healthz", healthz)

        def readyz():
            t0 = time.perf_counter(); r = self.http.get("/readyz"); b = r.json()
            assert r.status_code == 200 and b.get("status") == "ready" and b.get("db") == "ok", b
            self.r.add("GET /readyz", True, f"status=ready db=ok ai={b.get('ai')} effective_ai={b.get('effective_ai')} "
                       f"version={b.get('version')} ({ms(t0)} ms)")
            ok_ai = b.get("effective_ai") == "live"
            self.r.add("readyz effective_ai == live", ok_ai if not self.args.allow_ai_down else (ok_ai or None),
                       str(b.get("effective_ai")))
        self.check("GET /readyz", readyz)

        def config():
            c = self.http.get("/api/config").json(); f = c["features"]
            self.features = f
            assert c["demo_mode"] is False, "demo_mode is on"
            if self.local:
                self.r.add("/api/config demo_mode=false (local full stack)", True, json.dumps(f))
            else:
                assert c["app_env"] == "production", f"app_env={c['app_env']}"
                assert f["accounts"] == "ready" and not c.get("demo_accounts"), f"accounts={f['accounts']}"
                self.r.add("/api/config app_env=production, demo_mode=false, accounts=ready (no demo logins)", True,
                           json.dumps(f))
            live = all(f[k] == "live" for k in ("stt", "tts", "llm"))
            self.r.add("features stt/tts/llm == live", live if not self.args.allow_ai_down else (live or None),
                       ", ".join(f"{k}={f[k]}" for k in ("stt", "tts", "llm")))
            self.outage_initial = c.get("outage")
        self.check("/api/config", config)

        def cors():
            r = self.http.get("/api/config")
            assert r.headers.get("access-control-allow-origin") == self.origin, f"ACAO={r.headers.get('access-control-allow-origin')}"
            p = self.http.request("OPTIONS", "/api/counter/queue", headers={
                "Origin": self.origin, "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type,authorization"})
            assert p.status_code == 200, f"preflight HTTP {p.status_code}"
            allow = p.headers.get("access-control-allow-headers", "").lower()
            assert "authorization" in allow or allow == "*", f"allow-headers={allow}"
            f = httpx.get(self.api + "/api/config", headers={**UA, "Origin": FOREIGN_ORIGIN}, timeout=15)
            assert "access-control-allow-origin" not in f.headers, "foreign origin got an ACAO header"
            self.r.add("CORS: frontend origin allowed (GET + preflight with Authorization), foreign origin not", True)
        self.check("CORS", cors)

        def auth_ok():
            r = self.http.get("/api/counter/queue", headers=self.staff)
            assert r.status_code == 200, f"admin session → {r.status_code}"
            self.r.add("Staff auth: 200 with an admin session", True)
        self.check("Staff auth (session)", auth_ok)

        def docs():
            c = httpx.get(self.api + "/docs", headers=UA, timeout=15).status_code
            assert c == 404, f"/docs → {c}"
            self.r.add("/docs disabled in production (404)", True)
        if not self.local:
            self.check("/docs disabled", docs)

    async def negative_auth(self) -> None:
        def auth():
            codes = {"no token": httpx.get(self.api + "/api/counter/queue", headers=UA, timeout=15).status_code,
                     "bogus token": httpx.get(self.api + "/api/counter/queue",
                                              headers={**UA, "Authorization": "Bearer bogus-token-0"},
                                              timeout=15).status_code}
            for p in ("/api/doctor/ORTHO/state", "/api/admin/metrics", "/api/demo/scenarios"):
                codes[p] = httpx.get(self.api + p, headers=UA, timeout=15).status_code
            bad = {k: v for k, v in codes.items() if v not in (401, 429)}
            assert not bad, f"not rejected: {bad}"
            self.r.add("Staff auth: rejected without/with a bogus token on counter/doctor/admin/demo",
                       True if all(v == 401 for v in codes.values()) else None,
                       "all 401" if all(v == 401 for v in codes.values()) else str(codes))
        self.check("Staff auth (no/bogus token)", auth)
        code = await self.ws_close_code("counter", "bogus-token-1")
        self.r.add("WSS /ws/counter with a bogus token rejected", code in (4401, 4429, 403), f"close={code}")
        code = await self.ws_close_code("counter", None)
        self.r.add("WSS /ws/counter without a token rejected", code in (4401, 4429, 403, None), f"close={code}")

    # ------------------------------------------------------------------ 2. WebSockets
    async def websockets_checks(self) -> None:
        async def hello(role, token=None):
            t0 = time.perf_counter(); ws = await self.ws_open(role, token)
            msg: dict[str, Any] = {}
            for _ in range(10):  # the server may broadcast client_presence before our hello
                msg = json.loads(await asyncio.wait_for(ws.recv(), 10))
                if msg.get("type") == "hello":
                    break
            await ws.close()
            assert msg.get("type") == "hello", msg.get("type")
            return ms(t0), msg["payload"]
        try:
            t, p = await hello("monitor", self.token)
            self.r.add("WSS /ws/monitor (Pages Origin) → hello", True, f"{t} ms, outage={p.get('outage')}")
        except Exception as e:
            self.r.add("WSS /ws/monitor (Pages Origin) → hello", False, f"{type(e).__name__}: {e}"[:200])
        try:
            t, _ = await hello("counter", self.token)
            self.r.add("WSS /ws/counter?token=<session> → hello", True, f"{t} ms")
        except Exception as e:
            self.r.add("WSS /ws/counter?token=<session> → hello", False, f"{type(e).__name__}"[:200])
        code = await self.ws_close_code("monitor", None, FOREIGN_ORIGIN)
        self.r.add("WSS /ws/monitor from a foreign Origin rejected", code in (4403, 403), f"close={code}")

    # ------------------------------------------------------------------ 3. full flow with AI round trip
    async def flow(self) -> None:
        mon = await self.ws_open("monitor", self.token)
        disp = await self.ws_open("display")
        events: list[dict[str, Any]] = []
        disp_events: list[dict[str, Any]] = []

        async def pump(ws, sink):
            try:
                async for m in ws:
                    sink.append({**json.loads(m), "_t": time.perf_counter()})
            except websockets.ConnectionClosed:
                pass
        tasks = [asyncio.create_task(pump(mon, events)), asyncio.create_task(pump(disp, disp_events))]
        try:
            await self._flow(events, disp_events)
        finally:
            for t in tasks:
                t.cancel()
            await mon.close(); await disp.close()

    async def _wait(self, sink, pred, timeout: float):
        end = time.perf_counter() + timeout
        while time.perf_counter() < end:
            for e in sink:
                if pred(e):
                    return e
            await asyncio.sleep(0.2)
        return None

    async def _flow(self, events, disp_events) -> None:
        r, http = self.r, self.http
        # TTS (Piper on the AI box, or 204 → browser fallback)
        text = "टोकन नंबर दो सौ एक, कमरा नंबर बारह। मेरे घुटने में तीन दिन से दर्द है"
        t0 = time.perf_counter(); tts = http.post("/api/tts", json={"text": text}); tts_ms = ms(t0)
        r.metric("tts_roundtrip_ms", tts_ms)
        wav = None
        if tts.status_code == 200 and tts.headers.get("content-type", "").startswith("audio/wav"):
            wav = tts.content
            r.add("POST /api/tts → WAV (Piper)", True, f"{len(wav)} bytes in {tts_ms} ms")
        elif tts.status_code == 204:
            r.add("POST /api/tts → WAV (Piper)", None if self.args.allow_ai_down else False,
                  f"204 X-TTS-Fallback={tts.headers.get('x-tts-fallback')} (browser speech fallback)")
        else:
            r.add("POST /api/tts", False, f"HTTP {tts.status_code}")

        # STT on that audio through the kiosk path (consent = true)
        audio_ref = None
        if wav:
            t0 = time.perf_counter()
            s = http.post("/api/kiosk/transcribe", files={"file": ("tts.wav", wav, "audio/wav")}, data={"consent": "true"})
            stt_ms = ms(t0)
            if s.status_code == 200:
                b = s.json(); audio_ref = b["audio_ref"]
                r.metric("stt_roundtrip_ms", stt_ms); r.metric("stt_server_latency_ms", b.get("latency_ms"))
                r.metric("stt_confidence", b.get("confidence"))
                live = bool(b.get("stt_ok")) and str(b.get("engine", "")).startswith("faster-whisper")
                r.add("POST /api/kiosk/transcribe (TTS WAV → Whisper)", True if live else (None if self.args.allow_ai_down else False),
                      f"engine={b.get('engine')} ok={b.get('stt_ok')} conf={b.get('confidence')} "
                      f"low_conf={b.get('low_confidence')} transcript_chars={len(b.get('transcript') or '')}")
                print(f"  · transcript: {b.get('transcript')!r}", flush=True)  # synthetic sentence, no PII
            else:
                r.add("POST /api/kiosk/transcribe", False, f"HTTP {s.status_code} {s.text[:150]}")

        # Kiosk submit → DRAFT on the counter
        body = {"transcript": "Mere ghutne mein teen din se dard hai, seedhi chadhne mein dikkat",
                "answers": {"category": "haddi", "duration": "2_3_days", "safety": "no", "ortho_injury": "gradual"},
                "patient_name": "Prod Verify Patient", "patient_age": 62, "consent": True}
        if audio_ref:
            body["audio_ref"] = audio_ref
        t0 = time.perf_counter(); k = http.post("/api/kiosk/submit", json=body); sub_ms = ms(t0)
        if k.status_code != 200 or k.json().get("emergency"):
            r.add("POST /api/kiosk/submit → draft", False, f"HTTP {k.status_code} {k.text[:150]}")
            return
        kb = k.json(); ref = kb["ref_code"]
        r.add("POST /api/kiosk/submit → draft", True, f"{ref} status={kb['status']} rules={kb['rules_latency_ms']} ms, "
              f"round trip {sub_ms} ms")
        r.metric("kiosk_submit_roundtrip_ms", sub_ms)
        t_submit = time.perf_counter()

        q = http.get("/api/counter/queue", headers=self.staff).json()
        card = next((c for c in q["drafts"] if c["ref_code"] == ref), None)
        if not card:
            r.add("Counter queue shows the draft", False, "not found in drafts")
            return
        r.add("Counter queue shows the draft", True, f"suggested={card['suggested_opd']} audio={card['audio_available']}")
        if card["audio_available"]:
            a = http.get(f"/api/counter/audio/{card['id']}", headers=self.staff)
            r.add("GET /api/counter/audio/{id} with a staff session (clerk playback)", a.status_code == 200,
                  f"HTTP {a.status_code} {a.headers.get('content-type')} {len(a.content)} bytes")

        # Counter confirm → token (must not wait for the LLM)
        t0 = time.perf_counter()
        c = http.post(f"/api/counter/confirm/{card['id']}", headers=self.staff, json={"final_opd": OPD})
        conf_ms = ms(t0)
        if c.status_code != 200:
            r.add("POST /api/counter/confirm → token", False, f"HTTP {c.status_code} {c.text[:150]}")
            return
        cb = c.json(); token, slug = cb["token_number"], cb["track_slug"]
        r.add("POST /api/counter/confirm → token", True, f"token {token} ({cb['opd_code']}, room {cb['room_number']}, "
              f"{cb['queue_bucket']}/{cb['priority_reason']}) issue={cb['issue_latency_ms']} ms, round trip {conf_ms} ms, "
              f"llm_status at issue={cb['llm_status']}")
        r.metric("token_issue_server_ms", cb["issue_latency_ms"])
        front = LOCAL_ORIGIN + "/track.html?s=" if self.local else PAGES_BASE + "/track.html?s="
        r.add("track_url points at the frontend tracker", cb["track_url"].startswith(front),
              "FRONTEND_BASE_URL/track.html?s=<slug>")

        # LLM brief: wait for llm_update on /ws/monitor (8 s hard timeout server-side → template fallback)
        ev = await self._wait(events, lambda e: e.get("type") == "llm_update" and (e.get("payload") or {}).get("ref_code") == ref, 20)
        if ev:
            st = ev["payload"].get("llm_status")
            r.metric("llm_brief_latency_ms (server)", ev.get("latency_ms"))
            r.metric("llm_brief_status", st)
            r.add("LLM brief via ai-gateway (llm_update on /ws/monitor)",
                  True if st == "READY" else None, f"{st} in {ev.get('latency_ms')} ms — {ev.get('message')}")
        else:
            r.add("LLM brief (llm_update on /ws/monitor)", False, "no llm_update within 20 s")

        # Tracker before the call (public, zero PII)
        t = httpx.get(f"{self.api}/api/track/{slug}", headers=UA, timeout=15)
        if t.status_code == 200:
            blob = t.text
            r.add("GET /api/track/<slug> (public, zero PII)", "Prod Verify Patient" not in blob and "ghutne" not in blob,
                  f"keys={sorted(t.json().keys())[:8]}")
        else:
            r.add("GET /api/track/<slug>", False, f"HTTP {t.status_code}")

        # Doctor: IN_OPD, call next until our token is called (completes earlier ones; bounded)
        http.post(f"/api/doctor/{OPD}/status", headers=self.staff, json={"status": "IN_OPD"})
        called, n = None, 0
        t_call = time.perf_counter()
        for n in range(1, 41):
            t_call = time.perf_counter()
            d = http.post(f"/api/doctor/{OPD}/call-next", headers=self.staff)
            if d.status_code != 200:
                r.add("POST /api/doctor/{opd}/call-next", False, f"HTTP {d.status_code} {d.text[:150]}")
                return
            called = d.json().get("called")
            if not called or called["token_number"] == token:
                break
        if not called or called["token_number"] != token:
            r.add("Doctor call-next reaches our token", False, f"after {n} calls")
            return
        r.add("Doctor call-next → our token", True, f"after {n} call(s)")
        st = http.get(f"/api/doctor/{OPD}/state", headers=self.staff).json()
        brief = (st.get("active") or {}).get("brief") or {}
        r.add("Doctor sees the 3-line brief", bool(brief.get("line1_patient_said")),
              f"llm_status={brief.get('llm_status')} line3={brief.get('line3_brief')!r}"[:200])

        ann = await self._wait(disp_events, lambda e: e.get("type") == "display_announce"
                               and (e.get("payload") or {}).get("token_number") == token, 10)
        if ann:
            r.metric("call_next_to_display_ws_ms", int((ann["_t"] - t_call) * 1000))
            p = ann["payload"]
            r.add("WSS /ws/display gets display_announce", True, f"seq={p.get('seq')} repeat={p.get('repeat')} gap_ms={p.get('gap_ms')}")
        else:
            r.add("WSS /ws/display gets display_announce", False, "not received within 10 s")
        ds = httpx.get(self.api + "/api/display/state", headers=UA, timeout=15).json()
        board = next((b for b in ds["boards"] if b["opd_code"] == OPD), {})
        r.add("GET /api/display/state now_serving = our token (numbers only)",
              board.get("now_serving") == token and "Prod Verify Patient" not in json.dumps(ds), f"now_serving={board.get('now_serving')}")
        done = http.post(f"/api/doctor/token/{called['token_id']}/complete", headers=self.staff)
        r.add("Doctor completes the token", done.status_code == 200, f"HTTP {done.status_code}")
        self.slug = slug
        r.metric("flow_total_s", round(time.perf_counter() - t_submit, 1))

    # ------------------------------------------------------------------ 4. web booking + 108 blocker
    def web(self) -> None:
        r, http = self.r, self.http
        phone = "9" + "".join(random.choice("0123456789") for _ in range(9))
        o = http.post("/api/web/otp/request", json={"phone": phone})
        if o.status_code != 200 or "demo_otp" not in o.json():
            r.add("Web OTP (demo, on screen)", False, f"HTTP {o.status_code}")
            return
        otp = o.json()["demo_otp"]
        w = http.post("/api/web/submit", json={"phone": phone, "otp": otp, "patient_name": "Prod Verify Web",
                                               "patient_age": 30, "complaint": "kaan mein dard hai do din se"})
        ok = w.status_code == 200 and w.json().get("result") == "PRE_BOOKED"
        r.add("Web booking → PRE_BOOKED with tracker link", ok,
              f"HTTP {w.status_code} opd={(w.json().get('opd') or {}).get('code') if w.status_code == 200 else '-'}")
        o2 = http.post("/api/web/otp/request", json={"phone": phone})
        e = http.post("/api/web/submit", json={"phone": phone, "otp": o2.json().get("demo_otp", "0000"),
                                               "patient_name": "Prod Verify Web", "patient_age": 58,
                                               "complaint": "Papa ko chest me bhaari pan, saans phool rahi hai"})
        r.add("Web red flag → 108_BLOCK", e.status_code == 200 and e.json().get("result") == "108_BLOCK", f"HTTP {e.status_code}")

    # ------------------------------------------------------------------ 5. simulated outage
    async def outage(self) -> None:
        r, http = self.r, self.http
        kiosk = await self.ws_open("kiosk")
        await asyncio.wait_for(kiosk.recv(), 10)  # hello
        try:
            t0 = time.perf_counter()
            on = http.post("/api/demo/outage", headers=self.staff, json={"active": True})
            assert on.status_code == 200 and on.json()["outage"] is True, on.text
            got = None
            end = time.perf_counter() + 10
            while time.perf_counter() < end and not got:
                m = json.loads(await asyncio.wait_for(kiosk.recv(), 10))
                if m.get("type") == "outage_toggle":
                    got = m
            r.add("Simulated outage: /ws/kiosk receives outage_toggle", bool(got and got["payload"]["outage"]), f"{ms(t0)} ms")
            k = http.post("/api/kiosk/submit", json={"transcript": "bukhar hai"})
            r.add("Simulated outage: intake refused 503 simulated_outage", k.status_code == 503 and
                  k.json()["error"]["code"] == "simulated_outage", f"HTTP {k.status_code}")
            b = http.post("/api/counter/backfill", headers=self.staff,
                          json={"opd_code": "ENT", "patient_name": "Prod Verify Paper", "patient_age": 40, "complaint": "kaan mein dard"})
            r.add("Simulated outage: counter paper backfill still works", b.status_code == 200 and not b.json().get("emergency"),
                  f"HTTP {b.status_code}")
        except Exception as e:
            r.add("Simulated outage", False, f"{type(e).__name__}: {e}"[:200])
        finally:
            off = http.post("/api/demo/outage", headers=self.staff, json={"active": False})
            r.add("Simulated outage cleared", off.status_code == 200 and off.json()["outage"] is False, f"HTTP {off.status_code}")
            await kiosk.close()

    # ------------------------------------------------------------------ 6. login brute-force limit (last!)
    def login_lockout(self) -> None:
        codes = []
        probe = f"Z{random.randint(1000, 9999)}"  # a code no account has: never locks a real account
        for _ in range(11):
            codes.append(httpx.post(self.api + "/api/auth/login", headers=UA, timeout=15,
                                    json={"login": probe, "password": "wrong-password"}).status_code)
        self.r.add("Login brute-force limit: 429 after 10 wrong logins (per IP + login)", codes[-1] == 429,
                   f"codes={codes[:3]}…{codes[-2:]}")

    async def run(self) -> int:
        self.features = {}
        if self.args.reset_db:
            rr = self.http.post("/api/demo/reset?seed=false", headers=self.staff)
            self.r.add("Reset demo DB (unseeded) before the flow", rr.status_code == 200, f"HTTP {rr.status_code}")
        self.basics()
        await self.websockets_checks()
        for name, step in (("flow", self.flow), ("outage", self.outage)):
            try:
                await step()
            except Exception as e:
                self.r.add(f"{name} step", False, f"{type(e).__name__}: {e}"[:200])
        try:
            self.web()
        except Exception as e:
            self.r.add("web step", False, f"{type(e).__name__}: {e}"[:200])
        if self.args.reset_db:
            rr = self.http.post("/api/demo/reset?seed=true", headers=self.staff)
            self.r.add("Re-seed demo DB after the flow", rr.status_code == 200, f"HTTP {rr.status_code}")
        if not self.local:
            await self.negative_auth()
        if self.args.login_lockout:
            self.login_lockout()
        self.http.post("/api/auth/logout", headers=self.staff)
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
                f.write(self.r.markdown())
        if self.args.json:
            with open(self.args.json, "w", encoding="utf-8") as f:
                json.dump({"checks": self.r.rows, "metrics": self.r.metrics}, f, indent=2)
        if self.args.slug_out and getattr(self, "slug", None):
            with open(self.args.slug_out, "w", encoding="utf-8") as f:
                f.write(self.slug)
        print(f"\n{len(self.r.rows)} checks, {len(self.r.failed)} failed" + (f": {self.r.failed}" if self.r.failed else ""))
        return 1 if self.r.failed else 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--reset-db", action="store_true", help="reset the demo DB (unseeded) first, re-seed at the end")
    ap.add_argument("--login-lockout", action="store_true", help="also prove the 10-wrong-logins → 429 limit")
    ap.add_argument("--allow-ai-down", action="store_true", help="AI box stopped: fallbacks are warnings, not failures")
    ap.add_argument("--local", action="store_true", help="full local stack (docker-compose.ai.yml): demo accounts, localhost origin")
    ap.add_argument("--json", help="write results as JSON here")
    ap.add_argument("--slug-out", help="write the test token's track slug here (for the browser E2E; never printed)")
    args = ap.parse_args()
    api = os.environ.get("API_URL", "")
    login = os.environ.get("VERIFY_LOGIN", "A0001")
    password = os.environ.get("VERIFY_PASSWORD", "demo1234" if args.local else "")
    if not api or not password:
        print("API_URL and VERIFY_PASSWORD (admin password; VERIFY_LOGIN defaults to A0001) must be set", file=sys.stderr)
        return 2
    return asyncio.run(Verifier(api, login, password, args).run())


if __name__ == "__main__":
    sys.exit(main())
