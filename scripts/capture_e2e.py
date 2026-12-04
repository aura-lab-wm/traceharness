#!/usr/bin/env python3
"""End-to-end check of session capture from a terminal, offline, in a scratch HOME.

    python scripts/capture_e2e.py [--out DIR] [--port N]

Writes synthetic Claude Code and Codex sessions into the scratch HOME's usual folders, then, all as a
person would from a terminal:

  1. `capture --allow-defaults --backfill --yes`: a fresh install's first command;
  2. starts the console (`python -m traceharness`) and a watcher (`capture --watch --yes`);
  3. writes a new Claude Code session, appends to it, and lets it go quiet;
  4. reads the console API at each stage (/api/capture/status, /api/capture/runs and the captured
     dataset's run list) and checks steps, tokens and cost against numbers computed from what was
     written, never from capture's own output;
  5. stops the watcher with SIGTERM, exports the lab, imports the zip into a second lab, and compares.

Prints one JSON document of measured numbers and checks; exit 0 only when every check passes. Nothing
outside --out (a temp folder by default) is read or written: HOME, the lab and the allow-list all live
there, and the real ~/.claude, ~/.codex and ~/.traceharness are never touched.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from traceharness.core import providers as P   # noqa: E402  (the price table is data)

PRIVATE = {"x-traceharness-private": "1"}
GAP_MIN = 0.2                                  # 12 s: long enough for an append, short enough to wait out
USAGE = {"input_tokens": 10, "output_tokens": 20, "cache_read_input_tokens": 100, "cache_creation_input_tokens": 0}
CC_MODEL = "claude-opus-5"
CX_FIXTURE = os.path.join(ROOT, "tests_agentlab", "fixtures", "capture", "cx_rollout.jsonl")
# the Codex fixture, read by hand: four model calls, whole prompts 1840+2100+2400+2600, outputs 96+120+40+24
CX = {"steps": 4, "prompt": 8940, "output": 280, "model": "gpt-5.6-sol"}


def ts(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def cc_turns(sid: str, first: int, turns: int, at: datetime, prev=None) -> tuple:
    """Claude Code rows: per turn a prompt, a tool call, its result and an answer -- two model requests."""
    base = dict(isSidechain=False, sessionId=sid, cwd="/work/e2e", version="2.1.3", gitBranch="main",
                entrypoint="cli")
    rows = []
    for i in range(first, first + turns):
        u, a1, r1, a2 = f"{sid}-u{i}", f"{sid}-a{i}a", f"{sid}-r{i}", f"{sid}-a{i}b"
        rows += [
            dict(base, type="user", uuid=u, parentUuid=prev, timestamp=ts(at),
                 message={"role": "user", "content": f"{sid} step {i}: run echo {i}"}),
            dict(base, type="assistant", uuid=a1, parentUuid=u, requestId=f"{sid}-q{i}a", timestamp=ts(at),
                 message={"id": f"{sid}-m{i}a", "role": "assistant", "model": CC_MODEL, "stop_reason": "tool_use",
                          "usage": USAGE, "content": [{"type": "tool_use", "id": f"{sid}-t{i}", "name": "Bash",
                                                       "input": {"command": f"echo {i}"}}]}),
            dict(base, type="user", uuid=r1, parentUuid=a1, timestamp=ts(at),
                 message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": f"{sid}-t{i}",
                                                       "content": str(i), "is_error": False}]},
                 toolUseResult={"stdout": str(i), "stderr": "", "interrupted": False, "isImage": False}),
            dict(base, type="assistant", uuid=a2, parentUuid=r1, requestId=f"{sid}-q{i}b", timestamp=ts(at),
                 message={"id": f"{sid}-m{i}b", "role": "assistant", "model": CC_MODEL, "stop_reason": "end_turn",
                          "usage": USAGE, "content": [{"type": "text", "text": f"done {i}"}]}),
        ]
        prev = a2
    return rows, prev


def write_rows(path: str, rows: list, append: bool = False) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a" if append else "w", encoding="utf-8") as f:
        f.write("".join(json.dumps(r) + "\n" for r in rows))


def cc_expected(turns: int) -> dict:
    """What `turns` synthetic turns must capture as: priced from the table, cache reads at 0.1x."""
    pi, po = P.price_for(CC_MODEL)
    requests = 2 * turns
    per = (USAGE["input_tokens"] * pi + USAGE["output_tokens"] * po
           + USAGE["cache_read_input_tokens"] * pi * 0.10) / 1e6
    return {"steps": requests, "input_tokens": requests * USAGE["input_tokens"],
            "output_tokens": requests * USAGE["output_tokens"], "cost_usd": requests * per}


def cx_expected() -> dict:
    pi, po = P.price_for(CX["model"])
    # no cache discount is known for this provider: every prompt token at the input rate, once
    return {"steps": CX["steps"], "prompt_tokens": CX["prompt"], "output_tokens": CX["output"],
            "cost_usd": CX["prompt"] / 1e6 * pi + CX["output"] / 1e6 * po}


class Run:
    def __init__(self, out: str, port: int):
        self.out, self.port = out, port
        self.home = os.path.join(out, "home")
        self.lab_a, self.lab_b = os.path.join(out, "lab-a"), os.path.join(out, "lab-b")
        self.checks: list = []
        self.measured: dict = {}
        self.procs: list = []
        os.makedirs(self.home, exist_ok=True)

    # ------------------------------------------------------------------ plumbing
    def env(self, lab: str) -> dict:
        env = {k: v for k, v in os.environ.items()
               if not k.startswith("TRACEHARNESS_") and k not in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY",
                                                                  "OPENROUTER_API_KEY")}
        env.update(HOME=self.home, TRACEHARNESS_LAB=lab, PYTHONDONTWRITEBYTECODE="1", PYTHONUNBUFFERED="1")
        return env

    def capture(self, lab: str, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, "-m", "traceharness", "capture", *args], cwd=ROOT,
                              env=self.env(lab), capture_output=True, text=True, timeout=300,
                              stdin=subprocess.DEVNULL)

    def check(self, name: str, ok: bool, detail=None) -> bool:
        self.checks.append({"check": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
        return bool(ok)

    def get(self, path: str):
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", headers=PRIVATE)
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read().decode())

    def wait(self, what, timeout: float, step: float = 0.25):
        t0 = time.time()
        while time.time() - t0 < timeout:
            try:
                got = what()
            except Exception:
                got = None
            if got:
                return time.time() - t0, got
            time.sleep(step)
        return None, None

    def rows_by_source(self) -> dict:
        rows = self.get("/api/capture/runs?limit=25")["rows"]
        return {r["provider"].split(":", 1)[-1] + ("-live" if "live" in r.get("task_id", "") else ""): r
                for r in rows}

    # ------------------------------------------------------------------ steps
    def sessions(self) -> None:
        old = datetime.now(timezone.utc) - timedelta(hours=2)
        rows, _ = cc_turns("e2e-closed", 0, 3, old)
        write_rows(os.path.join(self.home, ".claude", "projects", "-work-e2e", "e2e-closed.jsonl"), rows)
        dest = os.path.join(self.home, ".codex", "sessions", "2026", "09", "09", "rollout-2026-09-09T12-00-00-e2e.jsonl")
        os.makedirs(os.path.dirname(dest))
        shutil.copy(CX_FIXTURE, dest)

    def backfill(self) -> None:
        t0 = time.time()
        p = self.capture(self.lab_a, "--allow-defaults", "--backfill", "--yes", "--no-archive",
                         "--gap-minutes", str(GAP_MIN))
        self.measured["backfill_s"] = round(time.time() - t0, 2)
        rep = json.loads(p.stdout) if p.stdout.strip().startswith("{") else {}
        self.measured["backfill"] = {k: rep.get(k) for k in ("files", "runs", "closed_new", "open", "errors",
                                                             "input_tokens", "output_tokens", "cost_usd")}
        self.check("backfill exits 0", p.returncode == 0, p.stderr[-400:] if p.returncode else None)
        self.check("backfill read both sources, no errors",
                   (rep.get("files"), rep.get("runs"), rep.get("errors")) == (2, 2, []), self.measured["backfill"])

    def serve(self) -> None:
        log = open(os.path.join(self.out, "server.log"), "w")
        self.procs.append(subprocess.Popen([sys.executable, "-m", "traceharness", "--no-browser", "--port",
                                            str(self.port)], cwd=ROOT, env=self.env(self.lab_a),
                                           stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL))
        took, _ = self.wait(lambda: self.get("/api/capture/status"), 90, 0.5)
        self.measured["server_up_s"] = round(took, 2) if took is not None else None
        self.check("console answers /api/capture/status", took is not None)

    def watch(self) -> subprocess.Popen:
        log = open(os.path.join(self.out, "watch.log"), "w")
        p = subprocess.Popen([sys.executable, "-m", "traceharness", "capture", "--watch", "--yes", "--interval",
                              "1", "--gap-minutes", str(GAP_MIN), "--no-archive"], cwd=ROOT,
                             env=self.env(self.lab_a), stdout=log, stderr=subprocess.STDOUT,
                             stdin=subprocess.DEVNULL)
        self.procs.append(p)
        took, _ = self.wait(lambda: self.get("/api/capture/status")["sniffer"].get("state") == "idle", 60)
        self.check("watcher comes up idle", took is not None)
        return p

    def closed_runs_are_right(self) -> None:
        rows = self.rows_by_source()
        cc, cx = rows.get("claude_code"), rows.get("codex")
        want_cc, want_cx = cc_expected(3), cx_expected()
        self.measured["closed_claude_code"] = {k: (cc or {}).get(k) for k in ("steps", "input_tokens", "output_tokens", "cost_usd")}
        self.measured["codex"] = {k: (cx or {}).get(k) for k in ("steps", "input_tokens", "output_tokens", "cost_usd",
                                                                 "cache_read_tokens", "cache_write_tokens")}
        self.check("Claude Code run: steps, tokens, cost", cc is not None and cc["steps"] == want_cc["steps"]
                   and cc["input_tokens"] == want_cc["input_tokens"] and cc["output_tokens"] == want_cc["output_tokens"]
                   and abs(cc["cost_usd"] - want_cc["cost_usd"]) < 1e-9, {"got": self.measured["closed_claude_code"], "want": want_cc})
        whole = (cx or {}).get("input_tokens", 0) + ((cx or {}).get("cache_read_tokens") or 0) + ((cx or {}).get("cache_write_tokens") or 0)
        self.check("Codex run: steps, prompt counted once, cost", cx is not None and cx["steps"] == want_cx["steps"]
                   and whole == want_cx["prompt_tokens"] and cx["output_tokens"] == want_cx["output_tokens"]
                   and abs(cx["cost_usd"] - want_cx["cost_usd"]) < 1e-9, {"got": self.measured["codex"], "want": want_cx})

    def live(self) -> None:
        path = os.path.join(self.home, ".claude", "projects", "-work-e2e", "e2e-live.jsonl")
        rows, prev = cc_turns("e2e-live", 0, 2, datetime.now(timezone.utc))
        t_write = time.time()
        write_rows(path, rows)

        def listed():
            r = self.rows_by_source().get("claude_code-live")
            return r if r and r.get("open") is True and r["steps"] == 4 else None
        took, row = self.wait(listed, 30)
        self.measured["live_listed_after_s"] = round(took, 2) if took is not None else None
        self.check("a live session is listed, marked open, within the interval", took is not None and took < 10,
                   self.measured["live_listed_after_s"])
        ds = self.get("/api/results/captured/runs")
        ds_rows = ds.get("rows", ds) if isinstance(ds, dict) else ds
        self.check("the captured dataset's run list shows it too",
                   any(r.get("run_id") == (row or {}).get("run_id") for r in ds_rows or []))

        more, _ = cc_turns("e2e-live", 2, 2, datetime.now(timezone.utc), prev)
        t_append = time.time()
        write_rows(path, more, append=True)
        want = cc_expected(4)

        def grew():
            r = self.rows_by_source().get("claude_code-live")
            return r if r and r["steps"] == want["steps"] else None
        took, row = self.wait(grew, 30)
        self.measured["growth_seen_after_s"] = round(took, 2) if took is not None else None
        self.measured["live_claude_code"] = {k: (row or {}).get(k) for k in ("steps", "input_tokens", "output_tokens", "cost_usd", "open")}
        self.check("the open run follows the append: steps, tokens, cost", row is not None and row.get("open") is True
                   and row["input_tokens"] == want["input_tokens"] and row["output_tokens"] == want["output_tokens"]
                   and abs(row["cost_usd"] - want["cost_usd"]) < 1e-9, {"got": self.measured["live_claude_code"], "want": want})

        st = self.get("/api/capture/status")
        total_in = cc_expected(3)["input_tokens"] + want["input_tokens"] + self.measured["codex"]["input_tokens"]
        self.measured["status_while_live"] = {"runs_indexed": st["runs_indexed"], "open_runs": st["open_runs"],
                                              **{k: st["totals"][k] for k in ("input_tokens", "output_tokens", "cost_usd")}}
        self.check("status totals add the three runs once", (st["runs_indexed"], st["open_runs"]) == (3, 1)
                   and st["totals"]["input_tokens"] == total_in, self.measured["status_while_live"])

        def closed():
            r = self.rows_by_source().get("claude_code-live")
            return r if r and "open" not in r else None
        took, _ = self.wait(closed, GAP_MIN * 60 + 30)
        self.measured["closed_after_last_write_s"] = round(time.time() - t_append, 2) if took is not None else None
        self.check("it closes one gap after its last write", took is not None, self.measured["closed_after_last_write_s"])
        self.measured["first_write_to_close_s"] = round(time.time() - t_write, 2)

    def stop_watch(self, p: subprocess.Popen) -> None:
        t0 = time.time()
        p.send_signal(signal.SIGTERM)
        try:
            code = p.wait(timeout=30)
        except subprocess.TimeoutExpired:
            p.kill()
            code = None
        self.measured["watch_stop_s"] = round(time.time() - t0, 2)
        self.check("the watcher stops cleanly on SIGTERM", code == 0, code)

    def exchange(self) -> None:
        zpath = os.path.join(self.out, "sessions.zip")
        p = self.capture(self.lab_a, "export", "--out", zpath)
        self.check("export exits 0", p.returncode == 0, p.stderr[-400:] if p.returncode else None)
        self.measured["export_bytes"] = os.path.getsize(zpath) if os.path.exists(zpath) else None
        p = self.capture(self.lab_b, "import", zpath)
        self.check("import exits 0", p.returncode == 0, (p.stdout + p.stderr)[-400:])
        self.measured["import"] = p.stdout.strip()
        cap_a = os.path.join(self.lab_a, "data", "runs", "captured")
        cap_b = os.path.join(self.lab_b, "data", "runs", "captured")

        def rows(cap):
            with open(os.path.join(cap, "index.jsonl"), encoding="utf-8") as f:
                return sorted((json.loads(x) for x in f if x.strip()), key=lambda r: r["run_id"])

        def ledgers(cap):
            return {n: open(os.path.join(cap, n, "ledger.jsonl"), "rb").read() for n in sorted(os.listdir(cap))
                    if os.path.isfile(os.path.join(cap, n, "ledger.jsonl"))}
        ra, rb = rows(cap_a), rows(cap_b)
        self.measured["index_rows"] = {"lab_a": len(ra), "lab_b": len(rb)}
        self.check("the second lab has the same index rows", ra == rb)
        self.check("and the same ledgers, byte for byte", ledgers(cap_a) == ledgers(cap_b))
        p = self.capture(self.lab_b, "import", zpath)
        self.check("importing the same zip again changes nothing", p.returncode == 0 and "skipped 3" in p.stdout,
                   p.stdout.strip())

    def run(self) -> int:
        try:
            self.sessions()
            self.backfill()
            self.serve()
            self.closed_runs_are_right()
            watcher = self.watch()
            self.live()
            self.stop_watch(watcher)
            self.exchange()
        except Exception as e:                      # a crash is a failed check, reported like the others
            self.check("no step raised", False, f"{type(e).__name__}: {e}")
        finally:
            for p in self.procs:
                if p.poll() is None:
                    p.terminate()
                    try:
                        p.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        p.kill()
        ok = all(c["ok"] for c in self.checks)
        print(json.dumps({"ok": ok, "passed": sum(c["ok"] for c in self.checks), "of": len(self.checks),
                          "measured": self.measured, "checks": self.checks}, indent=2, default=str))
        return 0 if ok else 1


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", default=None, help="scratch folder (default: a new temp folder, removed after)")
    ap.add_argument("--port", type=int, default=0, help="console port (default: a free one)")
    args = ap.parse_args(argv)
    out = args.out or tempfile.mkdtemp(prefix="capture-e2e-")
    os.makedirs(out, exist_ok=True)
    try:
        return Run(os.path.realpath(out), args.port or free_port()).run()
    finally:
        if not args.out:
            shutil.rmtree(out, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
