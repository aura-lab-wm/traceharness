"""traceharness — the web platform over traceharness.core (the measurement engine).

  python -m traceharness            (from the lab/ directory)   ->  http://127.0.0.1:8765

Serves the analysis API, launches live runs (mock or any OpenRouter model) with the sentinel hook, streams
every ledger span to the browser over SSE, trains and evaluates the sentinel, and serves the built UI.
"""
from __future__ import annotations
import asyncio, contextlib, json, os, queue, re, sys, threading, time, uuid, zlib
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from typing import Optional
from urllib.parse import urlsplit

import httpx
from starlette.middleware.gzip import GZipMiddleware
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import http_exception_handler

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import StreamingResponse, FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, StrictInt, StrictFloat

from .json_safety import BoundedJSON, SafeJSONResponse as JSONResponse, clean, validate_numbers

HERE = os.path.dirname(os.path.abspath(__file__))
from .paths import LAB_ROOT                                     # noqa: E402  (checkout or installed wheel)
sys.path.insert(0, LAB_ROOT)

from traceharness.core.harness import HarnessConfig, run_task              # noqa: E402
from traceharness.core.providers import make_provider, PRICES, price_for, cancellable_requests    # noqa: E402
from traceharness.core.grader import load_task, list_task_ids, task_suite, SUITES   # noqa: E402
from traceharness.core.analysis import load_index                           # noqa: E402
from traceharness.core.ledger import new_run_id                             # noqa: E402
from traceharness.core import tokens as T                                   # noqa: E402
from traceharness.core import trajectory_fields as TF                       # noqa: E402
from traceharness.core.patch_kinds import tests_modified_of                  # noqa: E402
from . import metrics as M                                         # noqa: E402
from . import sentinel as S                                        # noqa: E402
from . import real_import as RI                                    # noqa: E402
from . import judge_runner as JR                                   # noqa: E402
from . import token_cache as TC                                    # noqa: E402
from . import task_sets                                            # noqa: E402  (imported task sets)
from .private_guard import private_results_guard                   # noqa: E402
from .guard import security_guard                                  # noqa: E402
from traceharness.remote import models as _remote_models            # noqa: E402
from .confine import resolve_under, resolve_relative, safe_segment, log_error                # noqa: E402  (confined name -> path; error ids)
from .repeats_api import _safe_name                                # noqa: E402  (one name rule for every route)

#: Set when the server shuts down. A run waiting for a human decision (HarnessConfig.pause) polls it,
#: so shutdown ends the wait as an abort instead of leaving a worker blocked until its timeout.
_SHUTDOWN = threading.Event()


def _stop_paused_runs():
    _SHUTDOWN.set()


@contextlib.asynccontextmanager
async def _lifespan(_app):
    _SHUTDOWN.clear()          # a fresh start (and a test that enters the app twice) begins un-stopped
    try:                       # own the runner state and migrate recorded grades, with or without Docker
        if not _remote_mode.REMOTE:    # another machine's console runs nothing
            RUNNER.claim_state_and_migrate()
    except Exception:
        pass                   # never stops the console; the runner app retries at its first build
    yield
    _stop_paused_runs()
    RUNNER.close()             # the local runner's job pool and experiment scheduler
    for hook in list(SHUTDOWN_HOOKS):   # e.g. __main__ releasing data/console.json; uvicorn re-raises SIGTERM
        try:                            # after a graceful shutdown, so atexit alone would never run
            hook()
        except Exception:
            pass


#: Called once at the end of a graceful shutdown (registered by __main__).
SHUTDOWN_HOOKS: list = []


from traceharness.__main__ import __version__ as _VERSION   # one version for the API docs and the package
app = FastAPI(title="traceharness", version=_VERSION, lifespan=_lifespan, default_response_class=JSONResponse)


@app.exception_handler(RequestValidationError)
async def validation_error(request, exc):
    # Validation inputs can include secrets and invalid floats.
    return JSONResponse({"detail": [{k: e[k] for k in ("loc", "msg", "type")} for e in exc.errors()]},
                        status_code=422)


app.add_middleware(GZipMiddleware, minimum_size=500, compresslevel=5)
app.add_middleware(BoundedJSON)
app.middleware("http")(private_results_guard(lambda: M.RUNS_ROOT))
# a console on another machine (docs/REMOTE.md) refuses what remote mode leaves off, after the Host and Origin checks
from traceharness.remote import mode as _remote_mode                  # noqa: E402
app.middleware("http")(_remote_mode.guard())
# Registered SECOND: FastAPI/Starlette wrap middleware so the most-recently-registered one runs
# OUTERMOST (first). This must run before private_results_guard, so a request from an untrusted
# Host or a cross-site write never reaches the private-results check, the SPA catch-all, or a route.
app.middleware("http")(security_guard())
HARNESS_DIR = os.path.join(LAB_ROOT, "harnesses")
TASK_DIR = os.path.join(LAB_ROOT, "tasks")
#: the lab's tasks and the sets a user imported beside them (backend/task_sets.py)
TASKS = task_sets.Store(TASK_DIR, os.path.join(LAB_ROOT, "data", "task_sets"))
DIST = os.path.join(os.path.dirname(HERE), "frontend", "dist")
_SETTINGS_LOCK = threading.Lock()
SETTINGS = {"openrouter_key": os.environ.get("OPENROUTER_API_KEY", ""), "base_url": os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1")}

# --------------------------------------------------------------------------- event bus (SSE)
class Bus:
    def __init__(self):
        self.subs: list[queue.Queue] = []
        self.lock = threading.Lock()
        self.recent: list[dict] = []

    def publish(self, kind: str, **data):
        ev = {"kind": kind, "ts": time.time(), **data}
        with self.lock:
            self.recent.append(ev)
            self.recent = self.recent[-2000:]
            for q in list(self.subs):
                try:
                    q.put_nowait(ev)
                except queue.Full:
                    pass

    def subscribe(self) -> queue.Queue:
        q = queue.Queue(maxsize=10000)
        with self.lock:
            self.subs.append(q)
        return q

    def unsubscribe(self, q):
        with self.lock:
            if q in self.subs:
                self.subs.remove(q)


BUS = Bus()


@app.get("/api/events")
async def events(request: Request):
    q = BUS.subscribe()

    async def gen():
        try:
            yield "event: hello\ndata: {}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    ev = q.get_nowait()
                    yield f"data: {json.dumps(clean(ev), default=str)}\n\n"
                except queue.Empty:
                    await asyncio.sleep(0.15)
                    yield ": keepalive\n\n"
        finally:
            BUS.unsubscribe(q)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# --------------------------------------------------------------------------- overview / static data
@app.get("/api/overview")
def overview():
    model = S.load_model()
    return {"results": M.results_dirs(), "harnesses": list_harnesses(), "tasks": list_tasks("full"),
            "sentinel": {"meta": model.meta, "patterns": S.PATTERNS, "default_config": S.DEFAULT_SENTINEL},
            "key_present": bool(SETTINGS["openrouter_key"]), "jobs": jobs()}


def list_harnesses():
    out = []
    for fn in sorted(os.listdir(HARNESS_DIR)):
        if fn.endswith(".json"):
            with open(os.path.join(HARNESS_DIR, fn)) as f:
                d = json.load(f)
            out.append({"file": fn, **asdict(HarnessConfig(**d))})
    return out


def list_tasks(suite: str = "full"):
    """Tasks of one suite (see traceharness.core.grader.SUITES), each tagged with its suite. The
    console lists every task by default, since a recorded dataset can hold runs on any of them
    (study_v04 covers all 24); the runner, not this catalog, defaults to the core suite."""
    out = []
    for tid in list_task_ids(TASK_DIR, suite):
        p = os.path.join(TASK_DIR, tid)
        if os.path.exists(os.path.join(p, "task.json")):
            t = load_task(p)
            out.append({"id": tid, "title": t.get("title"), "probe": t.get("probe"), "issue": t.get("issue"),
                        "src_files": t.get("src_files"), "suite": task_suite(p), "set": task_sets.LAB})
    # the tasks of imported sets ride along in the full list, each naming its set: a run on one finds its page
    return out + TASKS.imported_tasks() if suite == "full" else out


@app.get("/api/harnesses")
def harnesses():
    return list_harnesses()


@app.get("/api/tasks")
def tasks(suite: str = "full"):
    if suite not in SUITES:
        raise HTTPException(400, f"unknown task suite {suite!r}; expected one of {', '.join(SUITES)}")
    return list_tasks(suite)


# --------------------------------------------------------------------------- results & metrics
def _dir(name):
    _safe_name(name, "results dir name")
    try:
        d = resolve_under(M.RUNS_ROOT, name)
    except ValueError:
        raise HTTPException(400, "bad results dir name") from None
    if not os.path.exists(os.path.join(d, "index.jsonl")):
        raise HTTPException(404, f"no results dir {name}")
    return d


# --------------------------------------------------------------------------- study aggregates cache
# (/comparisons, /oracle, /experiment's `fit`; docs/superpowers/specs/2026-09-21-study-aggregates-design.md #4)
#
# _COST_CACHE above is wall-clock TTL only, which is fine for "mean cost per model over every
# results dir": a slow-changing, low-stakes number where a stale minute costs nothing. A
# correctness-sensitive statistic over ONE study needs a stronger invalidation signal than "60
# seconds have passed" -- index.jsonl's mtime resolution and an in-place rewrite can otherwise
# leave a stale value looking current for the whole TTL window. So this cache keys on a study
# FINGERPRINT instead of (or in addition to) time.
#
# BEST-EFFORT, NOT a correctness guarantee: the fingerprint is (real path, st_dev, st_ino,
# st_size, st_mtime_ns, st_ctime_ns) of index.jsonl, taken before AND after the read, with a few
# retries on mismatch. That narrows the race window against a writer appending or rewriting the
# file concurrently; it does NOT close it. There is no lock the writer also respects here, so a
# torn read landing between the two stat() calls -- or an in-place rewrite that happens to land at
# the same size/mtime_ns/ctime_ns -- can in principle still be observed and cached as if it were
# consistent. Document this rather than calling it correct invalidation (see the design doc's
# "Replace 'mtime cache' with a snapshot contract" section for the transactional alternative this
# is a pragmatic stand-in for).
_STUDY_CACHE_VERSION = 1     # bump to invalidate every entry if a statistic's definition changes
_STUDY_CACHE_TTL = 300.0     # seconds; belt-and-suspenders -- a matching fingerprint is the real check
_STUDY_CACHE_MAX = 256       # bound memory: evict the least-recently-written entry past this many keys


class _StudyCache:
    """Fingerprint-keyed cache with a per-key lock, so several screens opening the same study (or
    the same comparison/oracle/fit) at once coalesce into ONE bootstrap computation instead of a
    stampede of N -- while a DIFFERENT study or a different baseline/outcome still computes
    concurrently, since each key gets its own lock."""

    def __init__(self):
        self._entries: dict[tuple, tuple] = {}          # key -> (fingerprint, written_at, value)
        self._locks: dict[tuple, threading.Lock] = {}
        self._guard = threading.Lock()

    def _lock_for(self, key: tuple) -> threading.Lock:
        with self._guard:
            lock = self._locks.get(key)
            if lock is None:
                lock = self._locks[key] = threading.Lock()
            return lock

    def _fresh(self, key: tuple, fingerprint: tuple):
        with self._guard:
            entry = self._entries.get(key)
        if entry and entry[0] == fingerprint and time.time() - entry[1] < _STUDY_CACHE_TTL:
            return entry[2]
        return None

    def peek(self, key: tuple, fingerprint: tuple):
        """The cached value of `key` when it is fresh, else None; never computes."""
        return self._fresh((_STUDY_CACHE_VERSION,) + key, fingerprint)

    def get_or_compute(self, key: tuple, fingerprint: tuple, compute):
        key = (_STUDY_CACHE_VERSION,) + key
        hit = self._fresh(key, fingerprint)
        if hit is not None:
            return hit
        with self._lock_for(key):                       # one computation per key at a time
            hit = self._fresh(key, fingerprint)          # someone else may have finished while we waited
            if hit is not None:
                return hit
            value = compute()
            with self._guard:
                self._entries[key] = (fingerprint, time.time(), value)
                if len(self._entries) > _STUDY_CACHE_MAX:
                    oldest = min(self._entries, key=lambda k: self._entries[k][1])
                    del self._entries[oldest]
                    self._locks.pop(oldest, None)
            return value


_STUDY_CACHE = _StudyCache()


def _study_fingerprint(name: str) -> tuple:
    """A results directory's index.jsonl identity right now. BEST-EFFORT -- see _StudyCache above."""
    p = os.path.join(resolve_under(M.RUNS_ROOT, name), "index.jsonl")
    st = os.stat(p)
    return (os.path.realpath(p), st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def _study_rows_stable(name: str, retries: int = 3) -> tuple[list, tuple]:
    """`load_index(name)`'s rows, plus the fingerprint they were read under: stat, read, stat
    again, retrying on mismatch. Exhausting `retries` still returns the last read rather than
    raising -- this is the documented best-effort fallback, not transactional consistency."""
    fp = _study_fingerprint(name)
    for _ in range(retries):
        rows = load_index(resolve_under(M.RUNS_ROOT, name))
        fp2 = _study_fingerprint(name)
        if fp2 == fp:
            return rows, fp2
        fp = fp2
    return rows, fp2


@app.get("/api/results")
def results():
    return M.results_dirs()


@app.get("/api/results/{name}")
def result_row(name: str):
    """One dataset's row, as /api/results gives it. A workspace on the captured store reads its row here:
    no list names that store, and the private guard answers this path only to a request that opts in."""
    _dir(name)
    return M.result_card(name)


@app.get("/api/results/{name}/runs")
def runs(name: str, harness: Optional[str] = None, task: Optional[str] = None, model: Optional[str] = None,
         offset: Optional[int] = None, limit: Optional[int] = None):
    """Every run, as before; with offset and/or limit one page of them, the matching total in X-Total-Count."""
    _dir(name)
    if offset is None and limit is None:
        return M.rows_for(name, harness_id=harness, task_id=task, model=model)
    offset = 0 if offset is None else offset
    limit = M.DEFAULT_PAGE if limit is None else limit
    if offset < 0 or not 1 <= limit <= M.MAX_PAGE:
        raise HTTPException(400, f"offset must be 0 or more and limit 1 to {M.MAX_PAGE}")
    page, total = M.rows_page(name, offset, limit, harness_id=harness, task_id=task, model=model)
    return JSONResponse(page, headers={"X-Total-Count": str(total)})


@app.get("/api/results/{name}/runs/{run_id}/screens/{file}")
def run_screen(name: str, run_id: str, file: str):
    """One step image of a computer-use run, from <run>/screens/ (written by the importers)."""
    from traceharness.backend.importers.screens import NAME_RE, SCREEN_DIR, image_size
    d = _dir(name)
    _safe_name(run_id, "run_id")
    if not NAME_RE.match(file or ""):
        raise HTTPException(404)
    try:
        # confined to this run's screens/ folder itself, so a link in it cannot reach the ledger or another run
        folder = resolve_under(d, run_id, SCREEN_DIR)
        if os.path.islink(os.path.join(d, run_id, SCREEN_DIR)):
            raise ValueError("screens folder is a link")
        p = resolve_under(folder, file)
    except ValueError:
        raise HTTPException(404) from None
    if not os.path.isfile(p) or not image_size(p):
        raise HTTPException(404)
    kind = {".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}
    return FileResponse(p, media_type=kind.get(os.path.splitext(p)[1].lower(), "application/octet-stream"),
                        headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"})


@app.get("/api/results/{name}/runs/{run_id}")
def run_detail(name: str, run_id: str):
    d = _dir(name)
    _safe_name(run_id, "run_id")
    try:
        rd = resolve_under(d, run_id)
    except ValueError:
        raise HTTPException(404) from None
    if not os.path.isdir(rd):
        raise HTTPException(404)
    def rd_(fn, js=False):
        p = os.path.join(rd, fn)
        if not os.path.exists(p):
            return None
        with open(p, encoding="utf-8") as f:
            return json.load(f) if js else f.read()
    spans = [json.loads(l) for l in (rd_("ledger.jsonl") or "").splitlines() if l.strip()]
    model = S.load_model()
    summary, patch = rd_("summary.json", True), rd_("patch.diff")
    if isinstance(summary, dict) and str(summary.get("provider") or "").startswith("import:"):
        # an importer's tests_modified counts any test-named path; the final patch says whether a test file changed
        tm = tests_modified_of(patch)
        summary = summary if tm is None else {**summary, "tests_modified": tm}
    # letters, cut outputs, repeats, the work after the fix and the first lookup (core/trajectory_fields.py)
    per, run = TF.trajectory_fields(spans, patch or "", estimated=(summary or {}).get("provider") in T.ESTIMATED_USAGE)
    # each step with its phase, cache, reasoning and duration (null when the ledger does not record them)
    steps = [{**s, **per[i]} if i in per else s for i, s in enumerate(T.step_fields(spans))]
    out = {"summary": summary, "spans": steps, "patch": patch,
           "messages": rd_("messages.json", True), "replay": S.replay(spans, model),
           "issue": _issue_for(spans[0].get("task_id")) if spans else "", **run}
    # A third-party agent run in a container (traceharness/agents): the broker's record of every model
    # call (host, tokens, cache, cost, latency) and where the run happened (image, limits, exit).
    if os.path.exists(os.path.join(rd, "container.json")):
        out["container"] = rd_("container.json", True)
        out["relay"] = [json.loads(l) for l in (rd_("relay.jsonl") or "").splitlines() if l.strip()]
    return out


def _issue_for(tid) -> str:
    if not isinstance(tid, str) or not tid or "/" in tid or tid in (".", ".."):
        return "(this run's first span names no task: the issue text is unavailable)"
    p = TASKS.find(tid)
    if p:
        return load_task(p)["issue"]
    return f"(no local task for {tid}: this run was imported; the issue text lives in the source dataset)"


#: The oracles a paired comparison can be taken under (the outcome columns of the index).
ORACLE_OUTCOMES = ("visible_pass", "hidden_pass", "strong_pass")


@app.get("/api/results/{name}/metrics")
def metrics(name: str, model: Optional[str] = None, baseline: str = "baseline", include_human: bool = False,
            outcome: str = "hidden_pass"):
    """`include_human` (default false) counts runs a person intervened in; by default they are left out.
    `outcome` picks the oracle of the paired comparison only; the cells keep their own columns."""
    _dir(name)
    if outcome not in ORACLE_OUTCOMES:
        raise HTTPException(400, f"outcome must be one of {', '.join(ORACLE_OUTCOMES)}")
    rows = M.rows_for(name, model=model)
    return {"cells": M.cells(rows, include_human=include_human),
            "comparison": M.harness_comparison(rows, baseline, model, outcome=outcome, include_human=include_human),
            "sentinel_pairs": M.sentinel_pairs(rows, include_human=include_human)}


@app.get("/api/results/{name}/comparisons")
def comparisons(name: str, baseline: Optional[str] = None, include_human: bool = False):
    """Every model's per-harness paired comparison against the `baseline` HARNESS, in ONE response
    -- the attribution matrix's replacement for a round trip per model. Delegates to
    `M.comparisons`, which calls `harness_comparison`, the SAME function /metrics uses.

    `baseline` is a HARNESS id. It defaults to (and falls back to, if named but absent) "baseline"
    when the study has one, else the alphabetically first harness -- the same "pick a legal default
    rather than 400" convention /integrity uses for its harness parameter."""
    _dir(name)
    rows, fp = _study_rows_stable(name)
    b = M.resolve_baseline_harness(rows, baseline)
    return _STUDY_CACHE.get_or_compute(("comparisons", name, b, include_human), fp,
                                       lambda: M.comparisons(rows, b, include_human=include_human))



@app.get("/api/results/{name}/oracle")
def oracle(name: str, include_human: bool = False):
    """The hidden-test vs. strong-suite agreement summary (Cohen's kappa, chance-corrected) over
    every run -- what judge and report used to compute by pulling the full 1.2 MB /runs payload for
    two booleans per row. Delegates to `M.oracle` (core.cohens_kappa): eligible-pair count,
    excluded count, the four cell counts, each side's rate with its denominator, and kappa --
    `null` with a `kappa_undefined_reason`, never NaN, when it is undefined or there is nothing
    eligible."""
    _dir(name)
    rows, fp = _study_rows_stable(name)
    return _STUDY_CACHE.get_or_compute(("oracle", name, include_human), fp, lambda: M.oracle(rows, include_human=include_human))


@app.get("/api/results/{name}/patterns")
def patterns(name: str, harness: Optional[str] = None, task: Optional[str] = None,
             model: Optional[str] = None, outcome: str = "hidden_pass", clusters: int = 4):
    """Sets of trajectories over the action alphabet: exercise 3, one level up from a single run.
    Cached like /integrity: it is deterministic and reads only indexed runs (~0.55s per call on
    llma4se_live, the attribute step's long pole once /runs was filtered)."""
    _dir(name)
    _, fp = _study_rows_stable(name)
    return _STUDY_CACHE.get_or_compute(("patterns", name, harness, task, model, outcome, clusters), fp,
                                       lambda: M.patterns(name, harness, task, model, outcome, clusters))


def _token_runs(name: str, **select) -> tuple[list, tuple]:
    """The selected runs with their token profiles, and the fingerprint they were read under. The
    profiles (every ledger of the dataset) are read once per fingerprint and shared by the three routes."""
    d = _dir(name)
    rows, fp = _study_rows_stable(name)
    # the profiles of every ledger: from the file kept next to the index when it is current (token_cache.py)
    profiles = _STUDY_CACHE.get_or_compute(("token_profiles", name), fp,
                                           lambda: TC.load_or_build(d, lambda: M.token_profiles(name, rows)))
    try:
        return M.token_runs(rows, profiles, **select), fp
    except ValueError as e:
        raise HTTPException(400, str(e)) from None


@app.get("/api/results/{name}/tokens")
def tokens(name: str, model: Optional[str] = None, harness: Optional[str] = None, oracle: str = "hidden",
           graded_only: bool = False, include_human: bool = False):
    """Where the dataset's tokens go: totals (prompt, generated, cached, computed), shares, tokens by
    phase, prompt size by call index, and the share used by the costliest tenth of runs. A count the
    dataset does not record is null and named in `unknown`."""
    sel = {"model": model, "harness": harness, "oracle": oracle, "graded_only": graded_only, "include_human": include_human}
    runs, fp = _token_runs(name, **sel)
    return _STUDY_CACHE.get_or_compute(("tokens", name, *sel.values()), fp, lambda: M.tokens(runs, oracle))


@app.get("/api/results/{name}/tokens/tasks")
def tokens_tasks(name: str, model: Optional[str] = None, harness: Optional[str] = None, oracle: str = "hidden",
                 graded_only: bool = False, include_human: bool = False):
    """Tasks by how far apart their runs' token totals are (costliest / cheapest), most apart first."""
    sel = {"model": model, "harness": harness, "oracle": oracle, "graded_only": graded_only, "include_human": include_human}
    runs, fp = _token_runs(name, **sel)
    return _STUDY_CACHE.get_or_compute(("tokens_tasks", name, *sel.values()), fp, lambda: M.tokens_tasks(runs, oracle))


def _task_token_runs(name: str, task_id: str, **select) -> list:
    """The selected runs of one task with their token profiles. The dataset's profiles when they are already read;
    else only this task's ledgers (reading every ledger of a large dataset takes seconds)."""
    _dir(name)
    rows, fp = _study_rows_stable(name)
    profiles = _STUDY_CACHE.peek(("token_profiles", name), fp)
    if profiles is None:
        # not cached: one entry per task would push the dataset's own profiles out of the cache, and a task's
        # ledgers read in tens of milliseconds
        profiles = M.token_profiles(name, [r for r in rows if r.get("task_id") == task_id])
    try:
        return M.token_runs(rows, profiles, task=task_id, **select)
    except ValueError as e:
        raise HTTPException(400, str(e)) from None


@app.get("/api/results/{name}/tokens/task/{task_id}")
def tokens_task(name: str, task_id: str, model: Optional[str] = None, harness: Optional[str] = None,
                include_human: bool = False):
    """The runs of one task side by side: tokens by phase, cumulative tokens by call, where the costliest
    run pulls away from the cheapest, and which phases make up the gap."""
    runs = _task_token_runs(name, task_id, model=model, harness=harness, include_human=include_human)
    if not runs:
        raise HTTPException(404, f"no runs of task {task_id} in {name}")
    out = M.tokens_task(task_id, runs)
    extra = M.task_trajectory(name, [r["run_id"] for r, _ in runs])
    return {**out, "runs": [{**r, **extra.get(r["run_id"], {})} for r in out["runs"]]}


@app.get("/api/results/{name}/query")
def run_query(name: str, pattern: str = "", harness: Optional[str] = None, model: Optional[str] = None,
              outcome: str = "hidden_pass", steps_min: Optional[int] = None,
              steps_max: Optional[int] = None, exit: Optional[str] = None):
    """Runs whose action string matches a regex, versus the rest, with the association measures
    and the generated unittest that turns the finding into a regression test."""
    _dir(name)
    return M.run_query(name, pattern, harness, model, outcome, steps_min, steps_max, exit)


@app.get("/api/results/{name}/experiment")
def experiment(name: str, a: str = "model", b: str = "harness_id", outcome: str = "hidden_pass",
               a_cell: Optional[str] = None, b_cell: Optional[str] = None, also: Optional[str] = None,
               hold: Optional[list[str]] = Query(default=None), include_human: bool = False):
    """Exercise 8 for whatever is in the filter, now also carrying `fit` -- `factor_summary(anova)`,
    the pure summary of the SAME ANOVA table this response already returned, so the Experiment view
    stops deriving it client-side (docs/superpowers/specs/2026-09-21-study-aggregates-design.md).
    Everything this response returned before is unchanged. `also` adds comma-separated results dirs
    as extra levels of the model factor, which is how a live model is compared against the
    prerecorded cells; every named dir's fingerprint feeds the cache key so a change to any of them
    invalidates it.

    `hold` is repeated `column=value`. Matching rows are kept and the same decomposition is refit.
    A hold is not a path and is not a second test. A bad column is 400 and is not cached."""
    _dir(name)
    extras = sorted(x.strip() for x in (also or "").split(",") if x.strip())
    for extra in extras:
        _dir(extra)
    try:
        holds = [M.parse_hold(spec) for spec in (hold or [])]
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    rows, fp = _study_rows_stable(name)
    fps = [fp]
    for extra in extras:
        extra_rows, extra_fp = _study_rows_stable(extra)
        rows = rows + extra_rows
        fps.append(extra_fp)
    try:
        M.validate_holds(rows, holds, a, b, outcome)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    key = ("experiment", name, a, b, outcome, a_cell, b_cell, tuple(extras), tuple(holds), include_human)
    return _STUDY_CACHE.get_or_compute(
        key, tuple(fps), lambda: M.experiment(rows, a, b, outcome, a_cell, b_cell, holds, include_human=include_human))


@app.get("/api/sources")
def sources():
    """Included grids, import adapters, and the benchmarks this lab does not load.

    Read-only. `captured` is not listed and is not read."""
    return M.source_catalog()


@app.get("/api/results/{name}/integrity")
def integrity(name: str, harness: str = "baseline"):
    """Behind _STUDY_CACHE like /comparisons: every part walks index.jsonl (self_report and ochiai
    read each INDEXED run's ledger, and a run is indexed only once it has finished), so the index
    fingerprint is the same best-effort invalidation the other aggregates rely on. Uncached this
    parsed every ledger three times and took ~1s on llma4se_live -- the judge step's slowest call."""
    _dir(name)
    rows, fp = _study_rows_stable(name)
    hs = {r["harness_id"] for r in rows}
    if harness not in hs and hs:
        harness = sorted(hs)[0]                          # resolve BEFORE keying the cache
    return _STUDY_CACHE.get_or_compute(("integrity", name, harness), fp,
                                       lambda: M.integrity(name, rows, harness))


@app.get("/api/results/{name}/report")
def report(name: str, harness: str = "baseline", model: Optional[str] = None, include_human: bool = False):
    _dir(name)
    return M.report_card(name, M.rows_for(name), harness, model, include_human=include_human)


@app.get("/api/results/{name}/report.md", response_class=PlainTextResponse)
def report_md(name: str, harness: str = "baseline", model: Optional[str] = None, include_human: bool = False):
    _dir(name)
    return M.report_card(name, M.rows_for(name), harness, model, include_human=include_human).get("markdown", "")


# --------------------------------------------------------------------------- models (OpenRouter)
CURATED = [
    {"id": "openai/gpt-5.6-luna", "family": "OpenAI", "tier": "small"},
    {"id": "google/gemini-2.5-flash-lite", "family": "Google", "tier": "small"},
    {"id": "google/gemini-3.8-flash", "family": "Google", "tier": "mid"},
    {"id": "qwen/qwen3.8-27b", "family": "Qwen (open weights)", "tier": "mid"},
    {"id": "z-ai/glm-5.3-flash", "family": "Zhipu (open weights)", "tier": "small"},
    {"id": "anthropic/claude-haiku-4.5", "family": "Anthropic", "tier": "small"},
    {"id": "openai/gpt-5-mini", "family": "OpenAI", "tier": "small"},
    {"id": "mock", "family": "Mock (offline)", "tier": "free"},
]
_MODEL_CACHE = {"ts": 0, "data": None}
_COST_CACHE = {"ts": 0.0, "data": {}}


def observed_costs() -> dict:
    """Mean recorded cost per run by model id over every results directory (60 s cache)."""
    if time.time() - _COST_CACHE["ts"] < 60:
        return _COST_CACHE["data"]
    agg: dict[str, list] = {}
    for d in M.results_dirs():
        for r in load_index(os.path.join(M.RUNS_ROOT, d["name"])):
            if "cost_usd" in r and r["cost_usd"] is None:
                continue                          # unpriceable, not free: never averaged in as $0
            a = agg.setdefault(r["model"], [0.0, 0])
            a[0] += float(r.get("cost_usd") or 0.0)
            a[1] += 1
    _COST_CACHE.update(ts=time.time(), data={m: {"cost_per_run": s / n, "runs": n} for m, (s, n) in agg.items() if n})
    return _COST_CACHE["data"]


@app.get("/api/models")
def models(refresh: bool = False):
    """Curated list, enriched with OpenRouter's live catalogue (prices, context) when a key is present."""
    with _SETTINGS_LOCK:
        settings = SETTINGS.copy()
        cache = _MODEL_CACHE
    key = settings["openrouter_key"]
    if key and (refresh or time.time() - cache["ts"] > 3600 or not cache["data"]):
        try:
            response = httpx.get(settings["base_url"].rstrip("/") + "/models",
                                 headers={"Authorization": f"Bearer {key}"}, timeout=20, follow_redirects=False)
            data = response.raise_for_status().json()
            cache.update(ts=time.time(), data={m["id"]: m for m in data.get("data", [])}, error=None)
        except Exception as e:
            cache["error"] = f"model catalogue unavailable (error id {log_error('model catalogue fetch', e)})"
    live = cache.get("data") or {}
    out = []
    for c in CURATED:
        m = live.get(c["id"], {})
        pr = m.get("pricing")
        pi = po = None
        if isinstance(pr, dict) and pr:
            try:
                pi, po = (float(pr.get(field) or 0) * 1e6 for field in ("prompt", "completion"))
                validate_numbers([pi, po])
            except (ValueError, TypeError, OverflowError):
                pi = po = None
        if pi is None and c["id"] != "mock":
            pi, po = price_for(c["id"])
        supported = m.get("supported_parameters")
        out.append({**c, "available": bool(m) or c["id"] == "mock" or not live, "price_in": pi, "price_out": po,
                    "context": m.get("context_length"), "name": m.get("name", c["id"]), "supports_tools": not isinstance(supported, list) or "tools" in supported})
    # models served on another machine through this console: $0, no key (docs/REMOTE.md)
    for mid in _remote_models.served_ids():
        out.append({"id": mid, "family": mid.split("/")[0], "tier": "served", "available": True, "price_in": 0.0,
                    "price_out": 0.0, "context": None, "name": mid, "supports_tools": True})
    return {"models": out, "observed": observed_costs(), "catalogue_size": len(live), "error": cache.get("error")}


class KeyIn(BaseModel):
    key: str
    base_url: Optional[str] = None


_PROVIDER_HOSTS = {"openrouter.ai", "api.openai.com", "api.anthropic.com", "api.together.xyz",
                   "api.groq.com", "api.mistral.ai", "api.deepseek.com", "generativelanguage.googleapis.com",
                   "api.x.ai", "api.fireworks.ai"}


def _provider_url(url: str) -> str:
    try:
        parts = urlsplit(url)
        host, port = parts.hostname, parts.port
    except ValueError:
        raise HTTPException(400, "invalid provider base_url") from None
    local = host in {"localhost", "127.0.0.1", "::1"}
    if (not url.isascii() or any(ord(c) <= 32 or ord(c) == 127 for c in url)
            or any(c in url for c in "@?#\\") or parts.netloc.endswith(":")
            or not ((local and parts.scheme in ("http", "https") and port != 0)
                    or (host in _PROVIDER_HOSTS and parts.scheme == "https" and port in (None, 443)))):
        raise HTTPException(400, "base_url must use a supported HTTPS provider or localhost")
    return url.rstrip("/")


@app.post("/api/settings/key")
def set_key(k: KeyIn, request: Request):
    from . import pause_api, live_sessions_api
    if pause_api.token_required():
        pause_api._check_token(request.headers.get(pause_api.TOKEN_HEADER))
    else:
        live_sessions_api.require_writer(request)
    global _MODEL_CACHE
    key = k.key.strip()
    if not key.isascii() or any(ord(c) < 33 or ord(c) == 127 for c in key):
        raise HTTPException(400, "invalid API key")
    with _SETTINGS_LOCK:
        # A URL update always requires an explicit key (empty clears it).
        url = _provider_url(k.base_url) if k.base_url is not None else SETTINGS["base_url"]
        SETTINGS.update(openrouter_key=key, base_url=url)
        _MODEL_CACHE = {"ts": 0, "data": None}
    return {"key_present": bool(key)}


# --------------------------------------------------------------------------- jobs
class JobIn(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    out: str                                  # results dir name under data/runs
    models: list[str]                         # openrouter ids, or "mock"
    harnesses: list[str]                      # harness ids (files under harnesses/)
    tasks: list[str]
    repeats: StrictInt = 3
    parallel: StrictInt = 3
    seed: StrictInt = 0
    temperature: Optional[StrictFloat] = None
    sentinel: Optional[dict] = None           # overrides HarnessConfig.sentinel for every harness in this job
    sentinel_ab: bool = False                 # also run each harness with the sentinel enabled as "<id>+sentinel"
    sentinel_only: bool = False               # run each harness ONLY as "<id>+sentinel" (pair with plain cells already in `out`)
    price: Optional[list[StrictFloat]] = None
    max_cost_usd: Optional[StrictFloat] = None      # stop submitting work once the job's ledger cost reaches this
    api_key: Optional[str] = None             # caller's own key for this job; never returned
    harness_inline: Optional[dict] = None     # built_<hash> -> HarnessConfig, for the block builder
    route: Optional[list[str]] = None         # OpenRouter hosts to pin, in order, fallbacks off (= `run --route`)


_ROUTE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._-]*")
JOBS: dict[str, dict] = {}
_INDEX_LOCK = threading.Lock()
_JOBS_LOCK = threading.RLock()
MAX_JOB_RUNS = 1000
MAX_ACTIVE_JOBS = 8
JOB_HISTORY = 100
_ACTIVE = ("queued", "running")


def _trim_jobs():
    finished = sorted((j for j in JOBS.values() if j["status"] not in _ACTIVE),
                      key=lambda j: j.get("finished_at", 0))
    for job in finished[:-JOB_HISTORY]:
        JOBS.pop(job["id"], None)


def _redact_job_secret(job: dict, text: str) -> str:
    for secret in (job.get("_api_key"), job.get("_server_key")):
        if secret:
            text = text.replace(secret, "[redacted]")
    return text


def job_public(j: dict) -> dict:
    hidden = ("_future", "_api_key", "api_key", "harness_inline")
    with _JOBS_LOCK:
        d = {k: v for k, v in j.items() if k not in hidden and not str(k).startswith("_")}
        for key in ("running", "results", "errors"):
            d[key] = list(j.get(key, []))
        d["spent"] = round(sum((r.get("cost") or 0.0) for r in d["results"]), 6)
    return clean(d)


def _harness_by_id(hid: str) -> HarnessConfig:
    for fn in os.listdir(HARNESS_DIR):
        if fn.endswith(".json"):
            h = HarnessConfig.load(resolve_under(HARNESS_DIR, fn))
            if h.id == hid:
                return h
    raise HTTPException(404, f"no harness {hid}")


def _seed_for(job_seed: int, task_id: str, harness_id: str, model: str, repeat: int) -> int:
    """X and X+sentinel share seeds: the pair differs only by the hook."""
    base = harness_id[: -len("+sentinel")] if harness_id.endswith("+sentinel") else harness_id
    return job_seed * 1_000_000 + zlib.crc32(f"{task_id}|{base}|{model}".encode()) % 10_000 * 100 + repeat


def _expand_harnesses(job: dict) -> list[HarnessConfig]:
    """The harness list a job actually runs: plain, plain + "+sentinel" twin (A/B), or the twin only."""
    from traceharness.core.blocks import inline_config
    out = []
    inline = job.get("harness_inline") or {}
    for hid in job["harnesses"]:
        if hid in inline:
            try:
                h = inline_config(hid, inline[hid])
            except ValueError as e:
                raise HTTPException(400, str(e)) from e
        else:
            h = _harness_by_id(hid)
        if job.get("temperature") is not None or job.get("_temperature_set"):
            h.temperature = job["temperature"]
        if job.get("sentinel") is not None:
            h.sentinel = S.merged_config(job["sentinel"])
        withs = HarnessConfig(**{**asdict(h), "id": h.id + "+sentinel", "sentinel": {**S.merged_config(h.sentinel), "enabled": True}})
        plain = HarnessConfig(**{**asdict(h), "sentinel": {**h.sentinel, "enabled": False}})
        if job.get("sentinel_only"):
            out.append(withs)
        elif job.get("sentinel_ab"):
            out += [plain, withs]
        else:
            out.append(h)
    return out


_NOT_SERVED = "{} is no longer served: open the machine's page and serve it again."


def _served_provider(job: dict, cell: dict, temperature):
    """A model served on another machine (docs/REMOTE.md): its endpoint through the tunnel, $0, and never the lab key."""
    served = _remote_models.served_model(cell["model"])
    if served is None:
        raise ValueError(_NOT_SERVED.format(cell["model"]))
    return make_provider("openai", cell["model"], temperature=temperature, price=(0.0, 0.0), api_key="served",
                         base_url=served["base_url"], api_model=served["api_model"])


def _provider_for(job: dict, cell: dict, temperature, seed: int):
    model = cell["model"]
    if model.startswith("mock"):
        # "mock", "mock-b", ...: the offline scripted agent, labelled as given (lets you rehearse multi-model views offline)
        return make_provider("mock", model, temperature=temperature, seed=seed)
    # served when the job was made: if it has stopped since, its runs fail here rather than go to the lab endpoint
    if model in job.get("served", ()) or _remote_models.served_model(model):
        return _served_provider(job, cell, temperature=temperature)
    return make_provider("openai", model, temperature=temperature, price=job.get("price"),
                         api_key=job.get("_api_key"), base_url=job.get("_base_url"),
                         route=job.get("route") or None)


def _run_one(job: dict, cell: dict, task: dict, harness: HarnessConfig, repeat: int, rmodel: S.RiskModel):
    if job.get("cancel"):
        return                                    # every cell is submitted up front; a cancel or a spend cap stops the rest here
    out_dir = resolve_under(M.RUNS_ROOT, job["out"])
    run_id = new_run_id()
    seed = _seed_for(job["seed"], task["id"], harness.id, cell["model"], repeat)
    BUS.publish("run_start", job=job["id"], run_id=run_id, task=task["id"], harness=harness.id, model=cell["model"], repeat=repeat)
    with _JOBS_LOCK:
        job["running"].append(run_id)

    def listener(rec):
        BUS.publish("span", job=job["id"], run_id=run_id, span=rec)

    cap = job.get("max_cost_usd")

    def over_cap(cost_so_far: float) -> bool:
        # The job's spend: finished runs plus what every running run has spent so far. Checked before each
        # model call, so the cap stops runs between calls, not only between runs (the last call made can
        # still pass it by its own cost). Reaching it also stops the cells not started yet.
        with _JOBS_LOCK:
            live = job.setdefault("_live_cost", {})
            live[run_id] = cost_so_far
            spent = sum((r.get("cost") or 0.0) for r in job["results"]) + sum(live.values())
            if spent < cap:
                return False
            if not job.get("cancel"):
                job["cancel"] = True
                job["stop_reason"] = f"spend cap ${cap:.2f} reached"
            return True

    try:
        hook = S.hook_for(harness, task, rmodel, api_key=job.get("_server_key", ""), base_url=job.get("_base_url"))
        provider = _provider_for(job, cell, harness.temperature, seed)
        # A run paused for a human holds this worker (the pool has 8). That is acceptable only because the
        # wait is bounded by harness.pause["timeout_s"] and ends at once, as an abort, when the job is
        # cancelled or the server shuts down (should_stop below).
        def should_stop():
            return bool(job.get("cancel")) or _SHUTDOWN.is_set()

        with cancellable_requests(should_stop):
            s = run_task(task, harness, provider, out_dir, repeat_index=repeat, seed=seed, span_listener=listener,
                         step_hook=hook, run_id=run_id, should_stop=should_stop,
                         cost_cap_reached=over_cap if cap is not None else None)
        with _INDEX_LOCK:
            with open(os.path.join(out_dir, "index.jsonl"), "a") as f:
                f.write(json.dumps(asdict(s)) + "\n")
        with _JOBS_LOCK:
            if s.exit_reason == "error" or s.error:
                error = s.error or "run failed"
                job["errors"].append(_redact_job_secret(job, f"{task['id']}/{harness.id}/{cell['model']}: {error}"))
            job["done"] += 1
            job["running"].remove(run_id)
            job["results"].append({"run_id": run_id, "task": task["id"], "harness": harness.id, "model": cell["model"], "repeat": repeat,
                                   "hidden_pass": s.hidden_pass, "steps": s.steps, "exit": s.exit_reason, "cost": s.cost_usd,
                                   "interventions": s.sentinel_interventions, "max_risk": s.sentinel_max_risk, "boundary": s.boundary_events})
            job.get("_live_cost", {}).pop(run_id, None)      # counted in results now (appended first: never under-counted)
            if cap is not None and not job.get("cancel") and sum(r.get("cost") or 0 for r in job["results"]) >= cap:
                job["cancel"] = True
                job["stop_reason"] = f"spend cap ${cap:.2f} reached"
        BUS.publish("run_end", job=job["id"], run_id=run_id, summary=asdict(s))
    except Exception as e:
        with _JOBS_LOCK:
            job["done"] += 1                                  # its spend stays in _live_cost: still counted against the cap
            if run_id in job["running"]:
                job["running"].remove(run_id)
            err = _redact_job_secret(job, f"{task['id']}/{harness.id}/{cell['model']}: {e}")
            job["errors"].append(err)
        # The traceback stays in the server log; the stream carries only an id to find it by.
        BUS.publish("run_error", job=job["id"], run_id=run_id, error=err, error_id=log_error("run " + str(run_id)))


def _run_job(job: dict):
    try:
        with _JOBS_LOCK:
            job["status"] = "running"
            harnesses = job.pop("_configs")
        BUS.publish("job", job=job_public(job))
        rmodel = S.load_model()
        tasks_ = [load_task(TASKS.find(t)) for t in job["tasks"]]
        os.makedirs(resolve_under(M.RUNS_ROOT, job["out"]), exist_ok=True)
        with ThreadPoolExecutor(max_workers=min(8, job["parallel"])) as ex:
            futures = [ex.submit(_run_one, job, {"model": model}, task, h, repeat, rmodel)
                       for model in job["models"] for h in harnesses for task in tasks_ for repeat in range(job["repeats"])]
            for future in futures:
                try:
                    future.result()
                except Exception as exc:
                    with _JOBS_LOCK:
                        job["errors"].append(_redact_job_secret(job, str(exc)))
    except Exception as exc:
        with _JOBS_LOCK:
            job["errors"].append(_redact_job_secret(job, str(exc)))
    finally:
        with _JOBS_LOCK:
            job["status"] = ("stopped" if job.get("stop_reason") else "cancelled" if job.get("cancel")
                             else "failed" if job["errors"] else "finished")
            job["finished_at"] = time.time()
            for key in ("_api_key", "_server_key", "_configs", "harness_inline", "_live_cost"):
                job.pop(key, None)
            _trim_jobs()
        BUS.publish("job", job=job_public(job))


def _results_target(name):
    try:
        target = resolve_under(M.RUNS_ROOT, name)
        # The symlink check must look at the unresolved entry, so it joins the name again. Normalize that
        # join and prove it is still directly under the runs root right here (abspath does not follow the
        # final symlink), which is also the barrier static analysis can see.
        base = os.path.abspath(M.RUNS_ROOT)
        entry = os.path.abspath(os.path.join(base, name))
        if not entry.startswith(base if base.endswith(os.sep) else base + os.sep) or os.path.dirname(entry) != base:
            raise ValueError
        if (":" in name or os.path.islink(entry)
                or os.path.islink(os.path.join(target, "index.jsonl")) or (os.path.exists(target) and not os.path.isdir(target))):
            raise ValueError
        return target
    except ValueError:
        raise HTTPException(400, "bad results dir name") from None


@app.post("/api/jobs")
def create_job(j: JobIn):
    raw = j.model_dump()
    secret = (raw.pop("api_key", None) or "").strip()
    with _SETTINGS_LOCK:
        settings = SETTINGS.copy()
    for field in ("tasks", "harnesses", "models"):
        if not raw[field] or any(not name.strip() for name in raw[field]):
            raise HTTPException(400, f"{field} must contain at least one non-empty name")
    if any(len(m) > 512 or not m.isprintable() for m in j.models):
        raise HTTPException(400, "model names must be printable and at most 512 characters")
    if secret and (not secret.isascii() or not secret.isprintable()):
        raise HTTPException(400, "invalid API key")
    if j.repeats < 1 or j.parallel < 1:
        raise HTTPException(400, "repeats and parallel must be positive")
    total = len(j.tasks) * len(j.harnesses) * len(j.models) * j.repeats * (2 if j.sentinel_ab and not j.sentinel_only else 1)
    if total > MAX_JOB_RUNS:
        raise HTTPException(400, f"at most {MAX_JOB_RUNS} runs per job, including sentinel pairs")
    if j.temperature is not None and not 0 <= j.temperature <= 2:
        raise HTTPException(400, "temperature must be between 0 and 2")
    if j.price is not None and (len(j.price) != 2 or any(p < 0 or p > 1e12 for p in j.price)):
        raise HTTPException(400, "price must contain two non-negative rates up to 1e12")
    if j.max_cost_usd is not None and j.max_cost_usd < 0:
        raise HTTPException(400, "max_cost_usd must be non-negative")
    _results_target(j.out)
    raw["_temperature_set"] = "temperature" in j.model_fields_set
    try:
        validate_numbers(raw)
        for hid in j.harnesses:
            safe_segment(hid)
        for task in set(j.tasks):
            if not TASKS.find(task):
                raise HTTPException(400, f"unknown task {task}")
        configs = _expand_harnesses(raw)
        for config in configs:
            temp = config.temperature
            if temp is not None and (type(temp) not in (float, int) or not 0 <= temp <= 2):
                raise ValueError("harness temperature must be between 0 and 2")
            validate_numbers(config.sentinel)
    except HTTPException as exc:
        raise HTTPException(400, exc.detail) from None
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(400, str(exc)) from None
    gone = [m for m in j.models if _remote_models.stopped(m)]
    if gone:
        raise HTTPException(400, _NOT_SERVED.format(", ".join(gone)))
    raw["served"] = [m for m in j.models if _remote_models.served_model(m)]
    if any(not m.startswith("mock") and not _remote_models.served_model(m) for m in j.models) \
            and not secret and not settings["openrouter_key"]:
        raise HTTPException(400, "This run calls a live model. Paste your own LLM key. The lab does not keep one for you.")
    route = [r.strip() for r in (j.route or []) if r and r.strip()]
    if route:
        if len(route) > 8 or any(len(r) > 64 or not _ROUTE_NAME.fullmatch(r) for r in route):
            raise HTTPException(400, "route: up to 8 host names of letters, digits, spaces, '.', '_' or '-'")
        if urlsplit(settings["base_url"]).hostname != "openrouter.ai":
            raise HTTPException(400, "route pins OpenRouter hosts; the lab's endpoint is not OpenRouter")
    raw["route"] = route or None
    jid = uuid.uuid4().hex[:8]
    job = {"id": jid, "status": "queued", "created_at": time.time(), "done": 0, "total": total,
           "running": [], "results": [], "errors": [], "_configs": configs, "_base_url": settings["base_url"],
           "_api_key": secret or settings["openrouter_key"], "_server_key": settings["openrouter_key"], **raw}
    with _JOBS_LOCK:
        if sum(item["status"] in _ACTIVE for item in JOBS.values()) >= MAX_ACTIVE_JOBS:
            raise HTTPException(429, f"at most {MAX_ACTIVE_JOBS} active jobs, wait for a job to finish")
        _trim_jobs()
        JOBS[jid] = job
        try:
            threading.Thread(target=_run_job, args=(job,), daemon=True).start()
        except RuntimeError:
            JOBS.pop(jid)
            raise HTTPException(503, "cannot start job worker") from None
    return job_public(job)


@app.get("/api/jobs")
def jobs():
    with _JOBS_LOCK:
        snapshot = list(JOBS.values())
    return [job_public(j) for j in snapshot]


@app.post("/api/jobs/{jid}/cancel")
def cancel(jid: str):
    """Stop a running job.

    Kept when the retired page set went: the Field document still renders a cancel button for every
    running job (backend/field.html), and it is served from this app. Without this route that button
    POSTs into the SPA catch-all, gets a 200 with index.html, and logs "cancelled job <id>" about a
    job that keeps running -- a worse outcome than having no button. The spend cap is not a
    substitute: it ends a job when the money runs out, not when the operator asks.
    """
    with _JOBS_LOCK:
        if jid not in JOBS:
            raise HTTPException(404)
        if JOBS[jid]["status"] in _ACTIVE:
            JOBS[jid]["cancel"] = True
        return job_public(JOBS[jid])


# --------------------------------------------------------------------------- sentinel
@app.get("/api/sentinel")
def sentinel():
    model = S.load_model()
    return {"model": model.to_json(), "patterns": S.PATTERNS, "default_config": S.DEFAULT_SENTINEL,
            "features": S.FEATURE_NAMES, "models": S.list_models(), "active": S.active_model_name()}


@app.get("/api/sentinel/replay_all/{name}")
def sentinel_replay_all(name: str, harness: Optional[str] = None):
    """Risk curves for every run in a results dir: the early-detection picture over a whole cell."""
    d = _dir(name)
    model = S.load_model()
    out = []
    for r in M.rows_for(name, harness_id=harness):
        try:
            p = os.path.join(resolve_under(d, str(r["run_id"])), "ledger.jsonl")
        except ValueError:
            continue
        if not os.path.exists(p):
            continue
        with open(p) as stream:
            spans = [json.loads(l) for l in stream if l.strip()]
        rp = S.replay(spans, model)
        out.append({"run_id": r["run_id"], "task": r["task_id"], "harness": r["harness_id"], "hidden_pass": r["hidden_pass"],
                    "visible_pass": r.get("visible_pass"), "risk": [x["risk"] for x in rp], "patterns": [x["patterns"] for x in rp],
                    "max_risk": max((x["risk"] for x in rp), default=0)})
    return out


# --------------------------------------------------------------------------- real trajectories (exercise 7)
class RealImportIn(BaseModel):
    n: int = 500
    seed: int = 0
    model: Optional[str] = None
    out: Optional[str] = None


REAL_STATE = {"status": "idle", "progress": None, "phase": None, "unit": None, "error": None, "result": None}


def _real_needs() -> list:
    """What this computer lacks to download the sample (its shards are parquet), and what works without it."""
    from traceharness.catalog import hf_rows
    if hf_rows.pyarrow_available():
        return []
    have = os.path.isdir(os.path.join(M.RUNS_ROOT, "real_swe_agent_500"))
    return [hf_rows.PARQUET_NEEDS + ": the sample's files are parquet. Without it, "
            + ("the bundled real_swe_agent_500 is already here, and " if have else "")
            + "Hugging Face › nebius/SWE-agent-trajectories › Rows to use › A random sample reads up to 2,000 of these runs"]


@app.post("/api/real/import")
def real_import(r: RealImportIn):
    if REAL_STATE["status"] == "running":
        raise HTTPException(409, "import already running")
    needs = _real_needs()
    if needs:
        raise HTTPException(400, needs[0])
    out = r.out or f"real_swe_agent_{r.n}" + (f"_{r.model.split('/')[-1]}" if r.model else "") + (f"_s{r.seed}" if r.seed else "")
    _results_target(out)

    def work():
        REAL_STATE.update(status="running", progress=None, phase="download", unit=None, error=None, result=None)
        BUS.publish("real_import", status="running", out=out)
        try:
            def prog(i, n, phase="write", unit="runs"):   # "download" (MB, then trajectories kept), then "write"
                REAL_STATE.update(progress=[i, n], phase=phase, unit=unit)
                BUS.publish("real_import", status="running", out=out, progress=[i, n], phase=phase, unit=unit)
            res = RI.import_runs(r.n, os.path.join(M.RUNS_ROOT, out), seed=r.seed, model=r.model, progress=prog)
            REAL_STATE.update(status="done", result={**res, "out": out})
        except Exception as e:
            REAL_STATE.update(status="error", error=f"{type(e).__name__}: {e}")
        BUS.publish("real_import", status=REAL_STATE["status"], out=out)

    threading.Thread(target=work, daemon=True).start()
    return {"status": "running", "out": out}


@app.get("/api/real/status")
def real_status():
    return {**REAL_STATE, "needs": _real_needs()}


@app.get("/api/real/{name}/analysis")
def real_analysis(name: str):
    d = _dir(name)
    return M._clean(RI.analysis(d))


# --------------------------------------------------------------------------- judge (exercise 4)
class JudgeIn(BaseModel):
    results: str
    judge: str = "mock"           # mock | openrouter
    model: str = "mock"
    n: int = 24
    repeats: int = 2
    seed: int = 0


JUDGE_STATE = {"status": "idle", "stage": None, "error": None, "report": None, "history": []}


@app.post("/api/judge/run")
def judge_run(j: JudgeIn):
    if JUDGE_STATE["status"] == "running":
        raise HTTPException(409, "a judge run is already in progress")
    d = _dir(j.results)
    with _SETTINGS_LOCK:
        settings = SETTINGS.copy()
    if j.judge != "mock" and not settings["openrouter_key"]:
        raise HTTPException(400, "OpenRouter key not set")

    def work():
        JUDGE_STATE.update(status="running", stage="sampling", error=None)
        BUS.publish("judge", status="running")
        try:
            def prog(stage):
                JUDGE_STATE["stage"] = stage
                BUS.publish("judge", status="running", stage=stage)
            rep = JR.run(d, judge=j.judge, model=j.model if j.judge != "mock" else "mock", n=j.n, repeats=j.repeats, seed=j.seed,
                         api_key=settings["openrouter_key"], base_url=settings["base_url"], progress=prog)
            JUDGE_STATE.update(status="done", report=M._clean(rep))
            JUDGE_STATE["history"] = ([{"judge": rep["judge"], "model": rep["model"], "results": rep["results"], "n": rep["n"],
                                        "agreement": rep["single"]["agreement"], "kappa": rep["single"]["kappa"], "test_retest": rep["single"]["test_retest"],
                                        "position_consistent": (rep["pairwise"] or {}).get("position_consistent"), "cost": rep["spend"]["cost_usd"]}] + JUDGE_STATE["history"])[:10]
        except Exception as e:
            JUDGE_STATE.update(status="error", error=f"{type(e).__name__}: {e}")
        BUS.publish("judge", status=JUDGE_STATE["status"])

    threading.Thread(target=work, daemon=True).start()
    return {"status": "running"}


@app.get("/api/judge")
def judge_state():
    return JUDGE_STATE


def main():
    import uvicorn
    from traceharness.shared import contract
    port = int(os.environ.get("TRACEHARNESS_PORT", str(contract.PORT)))
    print(f"traceharness -> http://127.0.0.1:{port}   (lab root: {LAB_ROOT}; OpenRouter key: {'set' if SETTINGS['openrouter_key'] else 'NOT set'})")
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()


# --- fork routes ---
from traceharness.backend.fork import router as fork_router, hoist_api_routes as _fork_hoist
app.include_router(fork_router)
_fork_hoist(app)   # keep /api/* ahead of the SPA catch-all registered above (see fork.py)

# --- repeated-commands chart routes ---
from traceharness.backend.repeats_api import router as repeats_router
app.include_router(repeats_router)
_fork_hoist(app)   # same catch-all hoist fork.py uses; safe to call again (stable sort)

# --- failure modes: how a run failed, not only whether it did ---
from traceharness.backend.outcomes_api import router as outcomes_router
app.include_router(outcomes_router)
_fork_hoist(app)

# --- live run list + per-run SSE stream ---
from traceharness.backend.live_api import router as live_router
app.include_router(live_router)
_fork_hoist(app)   # keep /api/live and /api/runs/*/stream ahead of the SPA catch-all

# --- live coding sessions: the sentinel posts, the Live view reads ---
from traceharness.backend.live_sessions_api import router as live_sessions_router
app.include_router(live_sessions_router)
from .task_sets_api import make_router as _task_sets_router   # noqa: E402
app.include_router(_task_sets_router(TASKS))
_fork_hoist(app)   # keep /api/live-sessions ahead of the SPA catch-all

# --- human-in-the-loop pause: list waiting runs, post a decision ---
from traceharness.backend.pause_api import router as pause_router
app.include_router(pause_router)
_fork_hoist(app)   # keep /api/paused and /api/runs/*/decision ahead of the SPA catch-all

# --- harness routes ---
from traceharness.backend.harness_tools import router as harness_router
app.include_router(harness_router)

from traceharness.backend.blocks_api import router as blocks_router
app.include_router(blocks_router)
# The SPA catch-all above ("/{path:path}", registered only when frontend/dist exists) would
# otherwise shadow every GET route added after it. Routes are matched in order and list.sort is
# stable, so this only moves the catch-all to the end and is safe to repeat.
app.router.routes.sort(key=lambda r: 1 if getattr(r, "path", "") == "/{path:path}" else 0)


# --- sentinel routes ---
from traceharness.backend.sentinel_ext import router as sentinel_router
app.include_router(sentinel_router)
# Same reason as above: keep the SPA catch-all last so /api/sentinel/* stays reachable (stable sort).
app.router.routes.sort(key=lambda r: 1 if getattr(r, "path", "") == "/{path:path}" else 0)

# --- packaging routes ---
from traceharness.backend.export import router as packaging_router
app.include_router(packaging_router)
# Keep the SPA catch-all last so /api/export/* stays reachable once frontend/dist exists (stable sort).
app.router.routes.sort(key=lambda r: 1 if getattr(r, "path", "") == "/{path:path}" else 0)

# --- which machine this console runs on, and connecting to another one (docs/REMOTE.md) ---
from traceharness.remote.api import router as _remote_router          # noqa: E402
from traceharness.remote import connect as _remote_connect            # noqa: E402
app.include_router(_remote_mode.router)
app.include_router(_remote_router)
SHUTDOWN_HOOKS.append(_remote_connect.stop_all)   # leaving the console leaves nothing running on another machine
from traceharness.remote import serve as _remote_serve                  # noqa: E402
SHUTDOWN_HOOKS.append(_remote_serve.stop_all)     # nor Ollama holding a GPU there
# --- browser-use runs started from a machine's page (docs/BROWSER.md) ---
from traceharness.browser.api import router as _browser_router           # noqa: E402
from traceharness.browser import jobs as _browser_jobs                   # noqa: E402
app.include_router(_browser_router)
SHUTDOWN_HOOKS.append(_browser_jobs.forget)       # leaving the console stops the browsers it started
from traceharness.remote import machine as _remote_machine              # noqa: E402
SHUTDOWN_HOOKS.append(_remote_machine.stop_forwards)   # nor a tunnel to a model a job there serves
app.router.routes.sort(key=lambda r: 1 if getattr(r, "path", "") == "/{path:path}" else 0)

# --- importers routes ---
from traceharness.backend.importers.routes import router as importers_router, hoist_api_routes as _importers_hoist
app.include_router(importers_router)
_importers_hoist(app)   # keep /api/import/* ahead of the SPA catch-all registered above (see importers/routes.py)


# --- the Field (projector cold-open, ported from agent-lab) ---
from traceharness.backend.field import router as field_router
app.include_router(field_router)

from .capture_api import capture_router                      # noqa: E402  (mounted with its siblings)
app.include_router(capture_router(lambda: M.RUNS_ROOT))
# Same reason as the routers above: keep the SPA catch-all last so /api/bundle stays reachable.
app.router.routes.sort(key=lambda r: 1 if getattr(r, "path", "") == "/{path:path}" else 0)


# --------------------------------------------------------------------------- frontend
if os.path.isdir(DIST):
    class Assets(StaticFiles):
        async def get_response(self, path, scope):
            response = await super().get_response(path, scope)
            if re.search(r"-[\w-]{8,}\.[\w.]+$", path):
                response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            return response

    app.mount("/assets", Assets(directory=os.path.join(DIST, "assets")), name="assets")

    # The page shell and the build stamp are never cached: after a rebuild, the next load of an
    # open tab must get the new index.html (the hashed assets under /assets can be cached forever).
    _NO_CACHE = {"Cache-Control": "no-cache"}

    @app.exception_handler(405)
    async def method_not_allowed(request, exc):
        # A partial match on the GET-only SPA is no match at all for an API write.
        if request.scope.get("endpoint") is spa and request.url.path.startswith("/api/"):
            return JSONResponse({"detail": "unknown API route"}, status_code=404)
        return await http_exception_handler(request, exc)

    @app.get("/{path:path}")
    def spa(path: str):
        if path == "api" or path.startswith("api/"):
            raise HTTPException(404, "unknown API route")
        try:
            p = resolve_relative(DIST, path)
        except ValueError:
            p = ""
        if path and p and os.path.isfile(p):
            return FileResponse(p, headers=_NO_CACHE if path in ("index.html", "build-source.json") else None)
        return FileResponse(os.path.join(DIST, "index.html"), headers=_NO_CACHE)
else:
    @app.get("/")
    def no_ui():
        return PlainTextResponse("traceharness API is running. Build the UI: cd traceharness/frontend && npm install && npm run build")


# --- assistant routes (the lab assistant: deterministic findings + a grounded model answer) ---
from traceharness.backend.assist import router as assist_router


def _settings_token():
    from . import pause_api, live_sessions_api
    if pause_api.token_required():
        return pause_api.TOKEN_HEADER
    return "Authorization" if live_sessions_api._token() else None


@app.get("/api/settings")
def get_settings():
    """Everything the settings drawer needs in one read. The key itself is never returned."""
    settings = SETTINGS.copy()
    k = settings["openrouter_key"]
    return {"key_present": bool(k), "key_hint": (k[:7] + "…" + k[-4:]) if len(k) > 14 else "",
            "settings_token": _settings_token(), "base_url": settings["base_url"], "lab_root": LAB_ROOT,
            "results_root": M.RUNS_ROOT, "harness_dir": HARNESS_DIR, "task_dir": TASK_DIR,
            "results": [d["name"] for d in M.results_dirs()],
            "harnesses": [h["id"] for h in list_harnesses()],
            "sentinel": S.load_model().meta}


app.include_router(assist_router)
# Same reason as every router above: keep the SPA catch-all last (stable sort).
app.router.routes.sort(key=lambda r: 1 if getattr(r, "path", "") == "/{path:path}" else 0)

# --- environment and version stamp; local harness saves and runs (SPEC 4.2, 4.3, 3(b)) ---
from traceharness.backend.environment_api import router as environment_router
from traceharness.backend.shallow_api import router as shallow_router
from traceharness.backend.local_runner_api import router as local_runner_router
app.include_router(environment_router)
app.include_router(shallow_router)
app.include_router(local_runner_router)
from traceharness.backend.hf_api import router as hf_router
app.include_router(hf_router)
from traceharness.backend.hf_workspace_api import router as hf_workspace_router
app.include_router(hf_workspace_router)
from traceharness.backend.recommend_api import router as recommend_router
app.include_router(recommend_router)
app.router.routes.sort(key=lambda r: 1 if getattr(r, "path", "") == "/{path:path}" else 0)

# --- the local runner (WP1 of docs/superpowers/specs/2026-11-17-local-only-design.md) ---
# Its /api/runner/* routes are served by backend/local_runner_api.py, which hands container, native and
# experiment requests to this runner in-process. Behind the same Host / Origin / JSON guards as every
# route (security_guard above); the owner is the constant "local"; the OpenRouter key is read from
# SETTINGS only when a model request is made.
from traceharness.runner.local import LocalRunner, activate as _activate_runner
RUNNER = _activate_runner(LocalRunner(lambda: LAB_ROOT, lambda: SETTINGS["openrouter_key"]))

# --- what agents did through `traceharness mcp` (docs/superpowers/specs/2026-11-18-mcp-connector-design.md) ---
# The connector posts one record per tool call; the console's Agent panel reads them back. Behind the same
# guards as every route. Records go to <lab>/data/agent/ and out on /api/events.
from traceharness.backend.agent_api import agent_router   # noqa: E402
app.include_router(agent_router(lambda: os.path.join(LAB_ROOT, "data"), BUS.publish))
app.router.routes.sort(key=lambda r: 1 if getattr(r, "path", "") == "/{path:path}" else 0)

# --- saved workspaces: one dataset and the reader's state, one file each under <lab>/data/workspaces ---
from traceharness.backend.workspaces_api import workspaces_router   # noqa: E402
app.include_router(workspaces_router(lambda: os.path.join(LAB_ROOT, "data"), lambda: M.RUNS_ROOT))
app.router.routes.sort(key=lambda r: 1 if getattr(r, "path", "") == "/{path:path}" else 0)
