"""Background jobs for the Hugging Face download and load: one of each kind at a time, with progress and cancel.

    start(kind, dataset, work)  -> the job (work(progress, cancel) -> result dict runs on a thread)
    get(job_id) / listing() / cancel(job_id)

Progress is published on the console's event bus as kind "hf_job" (at most a few times a second) and kept on the
job for GET /api/hf/jobs/<id>. A refusal or Hub failure is worded for a person; anything unexpected becomes the
id-only sentence the import routes use, with the detail in the server log.
"""
from __future__ import annotations

import threading
import time
import uuid

from fastapi import HTTPException

KINDS = ("download", "load")
KEEP = 50
_JOBS: dict = {}
_CANCEL: dict = {}
_LOCK = threading.Lock()


def _publish(job: dict) -> None:
    try:
        from traceharness.backend.app import BUS
        BUS.publish("hf_job", **public(job))
    except Exception:
        pass


def public(job: dict) -> dict:
    return {k: job[k] for k in ("id", "kind", "dataset", "status", "progress", "counts", "result", "error",
                                "started_at", "finished_at")}


def _said(e: BaseException) -> str:
    from traceharness.catalog import hf_fetch
    if isinstance(e, hf_fetch.HFError):
        return str(e)
    from traceharness.backend.importers import routes
    return routes._said(e)


def start(kind: str, dataset: str, work) -> dict:
    """Run `work(progress, cancel)` on a thread. 409 while a job of this kind runs, or any job on this dataset."""
    with _LOCK:
        for j in _JOBS.values():
            if j["status"] == "running" and (j["kind"] == kind or j["dataset"] == dataset):
                raise HTTPException(409, f"a {j['kind']} of {j['dataset']} is running; wait for it or cancel it")
        job = {"id": uuid.uuid4().hex[:12], "kind": kind, "dataset": dataset, "status": "running",
               "progress": {"done": 0, "total": None, "unit": ""}, "counts": {}, "result": None, "error": None,
               "started_at": time.time(), "finished_at": None}
        _JOBS[job["id"]] = job
        _CANCEL[job["id"]] = threading.Event()
        for old in [k for k, j in _JOBS.items() if j["status"] != "running"][:-KEEP]:
            _JOBS.pop(old, None)
            _CANCEL.pop(old, None)
    last = [0.0]

    def progress(done, total, unit, counts=None):
        job["progress"] = {"done": done, "total": total, "unit": unit}
        if counts:
            job["counts"] = dict(counts)
        now = time.monotonic()
        if now - last[0] > 0.25:
            last[0] = now
            _publish(job)

    def run():
        from traceharness.catalog import hf_download, hf_load
        try:
            job["result"] = work(progress, _CANCEL[job["id"]])
            job["status"] = "done"
        except (hf_download.Cancelled, hf_load.Cancelled) as e:
            job["status"], job["error"] = "cancelled", str(e)
        except Exception as e:
            job["status"], job["error"] = "error", _said(e)
        job["finished_at"] = time.time()
        _publish(job)

    threading.Thread(target=run, daemon=True, name=f"hf-{kind}-{job['id']}").start()
    return public(job)


def get(job_id: str) -> dict:
    job = _JOBS.get(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    return public(job)


def listing() -> list:
    return [public(j) for j in sorted(_JOBS.values(), key=lambda j: -j["started_at"])]


def cancel(job_id: str) -> dict:
    job = _JOBS.get(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    if job["status"] != "running":
        raise HTTPException(409, f"the job is {job['status']}, not running")
    _CANCEL[job_id].set()
    return public(job)
