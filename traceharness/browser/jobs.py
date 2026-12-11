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
KEEP_EVERY_S = 120     # between copies to the machine while a run goes on; one more when it ends
LIST_TIMEOUT_S = 180
TAIL = 30           # log lines kept to say why a run ended
STEP_KEYS = ("n", "action", "think", "url", "error", "input_tokens", "output_tokens")
MAX_STEPS = 500     # steps kept per episode, and
MAX_LINE = 65536    # characters of one protocol line: more is the child misbehaving
MAX_RUNS = 20       # ended runs remembered
STOP_WAIT_S = 10
GOING = ("running", "saving")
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
    """The object a protocol line carries, else None."""
    if not line.startswith(PREFIX):
        return None
    try:
        said = json.loads(line[len(PREFIX):])
    except ValueError:
        return None
    return said if isinstance(said, dict) else None


def _int(v, otherwise: int = 0) -> int:
    return v if isinstance(v, int) and not isinstance(v, bool) else otherwise


def _did_not_start(e: BaseException) -> str:
    """What the page says; the system's own words stay in the console's log, under the id."""
    from traceharness.backend.confine import log_error
    return (f"The agent's Python did not start (error id {log_error('starting the browser agent', e)} in the "
            "console's log): check TRACEHARNESS_BROWSER_PYTHON.")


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
            out = {"ready": False, "why": _did_not_start(e), "benchmarks": []}
    with _LOCK:
        _SETUP = out
    return out


class Run:
    def __init__(self, model: str, benchmark: str, tasks: list[str], runs: int, temperature: float, out: str,
                 at_once: int, root: str, runs_root: str, keep_on: tuple[str, str] | None = None):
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
        self._mine = threading.Lock()
        self._tasks = set(tasks)
        self._ended = threading.Event()          # the child's output is read to its end
        self._outcome = "failed"                 # how the run ended; the state once the last save is done
        self.import_error: str | None = None
        # every episode that started, by "run/task": how it stands and the steps said so far
        self.episodes: dict[str, dict] = {}
        # (machine, lab folder there): where a copy is kept, and what the last copy said
        self.keep_on, self.kept = keep_on, None

    def as_dict(self) -> dict:
        with self._mine:
            return {"id": self.id, "model": self.model, "benchmark": self.benchmark, "tasks": len(self.tasks),
                    "runs": self.runs, "temperature": self.temperature, "out": self.out, "state": self.state,
                    "error": self.error, "import_error": self.import_error, "total": self.total, "done": self.done,
                    "passed": self.passed,
                    "errors": self.errors, "seconds": round(time.time() - self.started),
                    "episodes": self._rows(), "kept": dict(self.kept) if self.kept else None,
                    "keep_on": {"host": self.keep_on[0], "folder": self.keep_on[1]} if self.keep_on else None}

    def _rows(self) -> list[dict]:
        """One row per episode: those running now first, then the finished ones, newest first."""
        eps = list(self.episodes.values())
        order = [e for e in eps if e["state"] == "running"] + [e for e in reversed(eps) if e["state"] != "running"]
        return [{"run": e["run"], "task": e["task"], "state": e["state"], "steps": max(len(e["steps"]), e["n_steps"]),
                 "last": next((s["action"] for s in reversed(e["steps"]) if s.get("action")), None)} for e in order]

    def _episode(self, run, task) -> dict:
        key = f"{run}/{task}"
        if key not in self.episodes:
            self.episodes[key] = {"run": run, "task": task, "state": "running", "reward": None, "error": None,
                                  "steps": [], "n_steps": 0}
        return self.episodes[key]

    def episode(self, run: int, task: str) -> dict | None:
        with self._mine:
            e = self.episodes.get(f"{run}/{task}")
            return None if e is None else {**e, "steps": [dict(s) for s in e["steps"]]}

    def screen(self, run: int, task: str, step: int) -> str | None:
        """The screenshot the agent saw at that step, if this run has that episode and the file is there."""
        with self._mine:
            if task not in self._tasks or f"{run}/{task}" not in self.episodes:
                return None
        path = os.path.join(self.root, "raw", f"run{int(run)}", task, f"screenshot_step_{int(step)}.png")
        return path if os.path.isfile(path) else None

    def start(self, args: list[str], env: dict) -> None:
        os.makedirs(self.root, exist_ok=True)
        # the child's output is its protocol lines mixed with logs and page text: read as UTF-8, never refused
        self.proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                     text=True, encoding="utf-8", errors="replace", env=env, cwd=self.root,
                                     start_new_session=True)
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=self._save, daemon=True).start()
        if self._stopped:              # stopped between being listed and being started
            self.stop()

    def _import(self) -> None:
        src = os.path.join(self.root, "import")
        if not os.path.isdir(src):
            return
        from traceharness.backend.importers import import_path
        try:
            import_path(src, self.out, source="agentrewardbench", runs_root=self.runs_root)
            said = None
        except Exception as e:                   # a failed import is said; the episodes stay on disk
            said = f"Episodes are saved in {src} but could not be imported: {e}"
        with self._mine:
            self.import_error = said

    def _keep(self) -> None:
        if not self.keep_on:
            return
        from . import keep
        try:
            said = keep.keep(os.path.join(self.root, "import"), self.keep_on[0], self.keep_on[1], self.out,
                             ssh=os.environ.get("TRACEHARNESS_SSH", "ssh"))
        except Exception as e:                   # the copy is an extra: its failure is said, the run goes on
            said = {"host": self.keep_on[0], "path": None, "imported": False,
                    "error": f"The copy to {self.keep_on[0]} failed: {e}"}
        with self._mine:
            self.kept = said

    def _save(self) -> None:
        """Import what finished, and copy it to the machine, apart from reading the child: a slow copy must not
        stop the child's output from being read. One last time when the child has ended, then the run's end state."""
        last_import = last_keep = time.time()
        seen = 0
        while not self._ended.wait(1.0):
            with self._mine:
                done = self.done
            now = time.time()
            if done > seen and now - last_import >= IMPORT_EVERY_S:
                self._import()
                seen, last_import = done, time.time()
            if done and now - last_keep >= KEEP_EVERY_S:
                self._keep()
                last_keep = time.time()
        try:
            self._import()
            self._keep()
        finally:
            with self._mine:
                self.state = self._outcome

    def _line(self, said: dict) -> None:
        """One protocol line, already known to be an object. Values are the child's: nothing is taken on trust."""
        plan, fatal = said.get("plan"), said.get("fatal")
        if isinstance(plan, dict) and _int(plan.get("total")):
            self.total = _int(plan["total"])
        if fatal:
            self.error = str(fatal)[:2000]
        for kind in ("start", "step", "episode"):
            it = said.get(kind)
            if not isinstance(it, dict) or not self._ours(it.get("run"), it.get("task")):
                continue
            e = self._episode(it["run"], it["task"])
            if kind == "step":
                n = _int(it.get("n"), -1)
                if 0 <= n < MAX_STEPS and not any(x["n"] == n for x in e["steps"]):
                    e["steps"].append({**{k: it.get(k) for k in STEP_KEYS}, "n": n})
            elif kind == "episode" and e["state"] == "running":
                reward = it.get("reward") if isinstance(it.get("reward"), (int, float)) else None
                passed = reward is not None and reward >= 1
                self.done += 1
                self.passed += passed
                self.errors += bool(it.get("error"))
                e.update(state="error" if it.get("error") else "pass" if passed else "fail", reward=reward,
                         error=str(it["error"])[:2000] if it.get("error") else None, n_steps=_int(it.get("steps")))

    def _ours(self, run, task) -> bool:
        return isinstance(task, str) and task in self._tasks and isinstance(run, int) and not isinstance(run, bool) \
            and 1 <= run <= self.runs

    def _read(self) -> None:
        code = None
        try:
            with open(os.path.join(self.root, "run.log"), "a", encoding="utf-8", errors="replace") as log:
                for line in self.proc.stdout:
                    try:
                        log.write(line)
                        log.flush()
                        said = _said(line.rstrip("\n")) if len(line) <= MAX_LINE else None
                        if said is None:
                            self._tail = (self._tail + [line.rstrip()[:500]])[-TAIL:]
                            continue
                        with self._mine:
                            self._line(said)
                    except Exception as e:       # one line that cannot be used never ends the reading
                        self._tail = (self._tail + [f"unreadable line: {type(e).__name__}"])[-TAIL:]
            code = self.proc.wait()
        except Exception as e:
            self._tail = (self._tail + [f"reading the run stopped: {e}"])[-TAIL:]
        finally:
            with self._mine:
                for e in self.episodes.values():       # what was still going when the run ended did not finish
                    if e["state"] == "running":
                        e["state"] = "stopped"
                finished = code == 0 and self.done >= self.total
                if finished or (code == 0 and not self._stopped and not (self.error and not self.done)):
                    self._outcome = "done"
                elif self._stopped:
                    self._outcome = "stopped"
                else:
                    self._outcome = "failed"
                    self.error = self.error or next((t for t in reversed(self._tail) if t.strip()), f"exit status {code}")
                self.state = "saving"
            self._ended.set()

    def stop(self) -> None:
        self._stopped = True
        proc = self.proc
        if proc is None or proc.poll() is not None:
            return
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(proc.pid, sig)
            except (ProcessLookupError, PermissionError):
                return
            if sig == signal.SIGTERM:
                try:
                    proc.wait(timeout=STOP_WAIT_S)
                except subprocess.TimeoutExpired:
                    pass
        # the leader can be gone while a browser or a pool worker of its group ignores SIGTERM: the group is always
        # killed once the wait is over


def start(model: str, benchmark: str, tasks: list[str], runs: int, temperature: float, out: str,
          at_once: int = 4, keep_on: tuple[str, str] | None = None) -> Run:
    s = setup()
    if not s["ready"]:
        raise Refused(409, s["why"])
    bench = next((b for b in s["benchmarks"] if b["id"] == benchmark), None)
    if bench is None:
        raise Refused(400, f"{benchmark} is not a benchmark the agent's Python has.")
    tasks = list(dict.fromkeys(tasks))           # a task named twice would run twice in one folder
    unknown = [t for t in tasks if t not in bench["tasks"]]
    if unknown:
        raise Refused(400, f"Not tasks of {benchmark}: {', '.join(unknown[:5])}.")
    served = models.served_model(model)
    if served is None:
        raise Refused(409, f"{model} is not served now: serve it, or Use it, on its machine's page first.")
    from traceharness.backend.confine import resolve_under
    browser_root, runs_root = _roots()
    try:                                         # the one place a name from a request becomes a path
        root, dataset = resolve_under(browser_root, out), resolve_under(runs_root, out)
    except ValueError:
        raise Refused(400, "That name cannot be a dataset's.") from None
    if os.path.isdir(dataset) and not os.path.isdir(root):
        raise Refused(409, f"{out} is a dataset that browser runs did not write: pick another name.")
    with _LOCK:
        if any(r.out == out and r.state in GOING for r in _ALL.values()):
            raise Refused(409, f"Runs are already being written to {out}.")
        ended = sorted((r for r in _ALL.values() if r.state not in GOING), key=lambda r: r.started)
        for old in ended[:max(0, len(ended) - MAX_RUNS + 1)]:
            _ALL.pop(old.id, None)
        name = model.split("/", 1)[1]
        label = f"{name}-t{float(temperature)}"
        run = Run(model, benchmark, tasks, runs, temperature, out, at_once, root, runs_root, keep_on)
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
        raise Refused(409, _did_not_start(e)) from e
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
