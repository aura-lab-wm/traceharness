"""Browser-use runs started here, run by the agent's own Python (docs/BROWSER.md).

TRACEHARNESS_BROWSER_PYTHON names that Python (it has agentlab and browsergym). A run is one episodes.py process: it
works each task --runs times against a model a machine serves, writes every finished episode as AgentRewardBench files
under data/browser/<out>/import, and says so on stdout. Each finished episode is imported into data/runs/<out> (every
IMPORT_EVERY_S at most, and once at the end), so the dataset grows while the run goes on.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import shlex
import signal
import subprocess
import threading
import time

from traceharness.remote import models

PREFIX = "@@TH "
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$")
IMPORT_EVERY_S = 10
LIST_TIMEOUT_S = 180
TAIL = 30           # log lines kept to say why a run ended
NOT_SET = ("Set TRACEHARNESS_BROWSER_PYTHON to a Python that has agentlab and browsergym, then restart the console "
           "(docs/BROWSER.md).")

#: set in tests; otherwise data/browser and data/runs of this lab
BROWSER_ROOT: str | None = None
RUNS_ROOT: str | None = None

_LOCK = threading.Lock()
_ALL: dict[str, "Run"] = {}
_SETUP: dict | None = None


class Refused(Exception):
    def __init__(self, status: int, why: str):
        super().__init__(why)
        self.status = status


def _roots() -> tuple[str, str]:
    from traceharness.backend import paths
    return BROWSER_ROOT or os.path.join(paths.DATA_ROOT, "browser"), RUNS_ROOT or paths.RUNS_ROOT


def _python() -> list[str]:
    return shlex.split(os.environ.get("TRACEHARNESS_BROWSER_PYTHON", "").strip())


def _env(extra: dict | None = None) -> dict:
    # the agent's Python finds episodes.py in this checkout; it needs nothing else of TraceHarness
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    env = dict(os.environ, PYTHONPATH=os.pathsep.join(p for p in (repo, os.environ.get("PYTHONPATH", "")) if p))
    return {**env, **(extra or {})}


def _said(line: str):
    if not line.startswith(PREFIX):
        return None
    try:
        return json.loads(line[len(PREFIX):])
    except ValueError:
        return None


def setup() -> dict:
    """{ready, why, benchmarks: [{id, label, tasks, max_steps}]}, asked of the agent's Python once."""
    global _SETUP
    with _LOCK:
        if _SETUP is not None:
            return _SETUP
    py = _python()
    if not py:
        out = {"ready": False, "why": NOT_SET, "benchmarks": []}
    else:
        try:
            r = subprocess.run([*py, "-m", "traceharness.browser.episodes", "--list"], capture_output=True, text=True,
                               timeout=LIST_TIMEOUT_S, env=_env(), stdin=subprocess.DEVNULL)
            said = next((s for s in map(_said, r.stdout.splitlines()) if s and "benchmarks" in s), None)
            if said:
                out = {"ready": True, "why": None, "benchmarks": said["benchmarks"]}
            else:
                last = (r.stderr or r.stdout).strip().splitlines()[-1:] or ["no answer"]
                out = {"ready": False, "why": f"The agent's Python could not list its benchmarks: {last[0][:300]}",
                       "benchmarks": []}
        except (OSError, subprocess.TimeoutExpired) as e:
            out = {"ready": False, "why": f"The agent's Python did not start: {e}", "benchmarks": []}
    with _LOCK:
        _SETUP = out
    return out


class Run:
    def __init__(self, model: str, benchmark: str, tasks: list[str], runs: int, temperature: float, out: str,
                 at_once: int, root: str, runs_root: str):
        self.id = secrets.token_hex(6)
        self.model, self.benchmark, self.tasks, self.runs = model, benchmark, list(tasks), runs
        self.temperature, self.out, self.at_once = temperature, out, at_once
        self.root, self.runs_root = root, runs_root
        self.state, self.error = "running", None
        self.total, self.done, self.passed, self.errors = len(tasks) * runs, 0, 0, 0
        self.started = time.time()
        self.proc: subprocess.Popen | None = None
        self._stopped = False
        self._tail: list[str] = []
        self._last_import = 0.0
        self._mine = threading.Lock()

    def as_dict(self) -> dict:
        with self._mine:
            return {"id": self.id, "model": self.model, "benchmark": self.benchmark, "tasks": len(self.tasks),
                    "runs": self.runs, "temperature": self.temperature, "out": self.out, "state": self.state,
                    "error": self.error, "total": self.total, "done": self.done, "passed": self.passed,
                    "errors": self.errors, "seconds": round(time.time() - self.started)}

    def start(self, args: list[str], env: dict) -> None:
        os.makedirs(self.root, exist_ok=True)
        self.proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                     text=True, env=env, cwd=self.root, start_new_session=True)
        threading.Thread(target=self._read, daemon=True).start()

    def _import(self) -> None:
        src = os.path.join(self.root, "import")
        if not os.path.isdir(src):
            return
        from traceharness.backend.importers import import_path
        try:
            import_path(src, self.out, source="agentrewardbench", runs_root=self.runs_root)
        except Exception as e:                   # a failed import is said; the episodes stay on disk
            with self._mine:
                self.error = f"Episodes are saved in {src} but could not be imported: {e}"
        self._last_import = time.time()

    def _read(self) -> None:
        with open(os.path.join(self.root, "run.log"), "a", encoding="utf-8") as log:
            for line in self.proc.stdout:
                log.write(line)
                log.flush()
                said = _said(line.rstrip("\n"))
                if said is None:
                    self._tail = (self._tail + [line.rstrip()])[-TAIL:]
                    continue
                with self._mine:
                    if "plan" in said:
                        self.total = int(said["plan"].get("total") or self.total)
                    if "fatal" in said:
                        self.error = str(said["fatal"])
                    ep = said.get("episode")
                    if ep:
                        self.done += 1
                        self.passed += bool((ep.get("reward") or 0) >= 1)
                        self.errors += bool(ep.get("error"))
                if said.get("episode") and time.time() - self._last_import >= IMPORT_EVERY_S:
                    self._import()
        code = self.proc.wait()
        self._import()
        with self._mine:
            if self._stopped:
                self.state = "stopped"
            elif code != 0 or (self.error and not self.done):
                self.state = "failed"
                self.error = self.error or next((t for t in reversed(self._tail) if t.strip()), f"exit status {code}")
            else:
                self.state = "done"

    def stop(self) -> None:
        self._stopped = True
        if self.proc and self.proc.poll() is None:
            for sig, wait in ((signal.SIGTERM, 10), (signal.SIGKILL, None)):
                try:
                    os.killpg(self.proc.pid, sig)
                except (ProcessLookupError, PermissionError):
                    return
                if wait is None:
                    return
                try:
                    self.proc.wait(timeout=wait)
                    return
                except subprocess.TimeoutExpired:
                    continue


def start(model: str, benchmark: str, tasks: list[str], runs: int, temperature: float, out: str,
          at_once: int = 4) -> Run:
    s = setup()
    if not s["ready"]:
        raise Refused(409, s["why"])
    bench = next((b for b in s["benchmarks"] if b["id"] == benchmark), None)
    if bench is None:
        raise Refused(400, f"{benchmark} is not a benchmark the agent's Python has.")
    unknown = [t for t in tasks if t not in bench["tasks"]]
    if unknown:
        raise Refused(400, f"Not tasks of {benchmark}: {', '.join(unknown[:5])}.")
    served = models.served_model(model)
    if served is None:
        raise Refused(409, f"{model} is not served now: serve it, or Use it, on its machine's page first.")
    browser_root, runs_root = _roots()
    root = os.path.join(browser_root, out)
    if os.path.isdir(os.path.join(runs_root, out)) and not os.path.isdir(root):
        raise Refused(409, f"{out} is a dataset that browser runs did not write: pick another name.")
    with _LOCK:
        if any(r.out == out and r.state == "running" for r in _ALL.values()):
            raise Refused(409, f"Runs are already being written to {out}.")
        name = model.split("/", 1)[1]
        label = f"{name}-t{float(temperature)}"
        run = Run(model, benchmark, tasks, runs, temperature, out, at_once, root, runs_root)
        _ALL[run.id] = run
    args = [*_python(), "-m", "traceharness.browser.episodes", "--model", served["api_model"], "--label", label,
            "--benchmark", benchmark, "--tasks", ",".join(tasks), "--runs", str(runs), "--seed", "0",
            "--temperature", str(float(temperature)), "--jobs", str(at_once), "--root", root]
    extra = {"VLLM_API_URL": served["base_url"], "VLLM_API_KEY": "none"}
    if os.environ.get("TRACEHARNESS_MINIWOB_DIR"):
        extra["TRACEHARNESS_MINIWOB_DIR"] = os.environ["TRACEHARNESS_MINIWOB_DIR"]
    try:
        run.start(args, _env(extra))
    except OSError as e:
        with _LOCK:
            _ALL.pop(run.id, None)
        raise Refused(409, f"The agent's Python did not start: {e}") from e
    return run


def get(run_id: str) -> Run | None:
    with _LOCK:
        return _ALL.get(run_id)


def shown() -> list[dict]:
    with _LOCK:
        runs = list(_ALL.values())
    return [r.as_dict() for r in sorted(runs, key=lambda r: -r.started)]


def forget() -> None:
    """Stop every run and forget the setup (tests, and a console that is closing)."""
    global _SETUP
    with _LOCK:
        runs = list(_ALL.values())
        _ALL.clear()
        _SETUP = None
    for r in runs:
        r.stop()
