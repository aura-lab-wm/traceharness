"""The Hugging Face side of the new-workspace flow: find a dataset, look at it, download it, load it.

Endpoints (prefix /api/hf; local console only):
  GET  /search?q=&limit=          public datasets on the Hub, most downloaded first
  GET  /inspect?dataset=          rows, licence, size, columns, first rows, files and their size, the detected
                                  format cluster, what an import loses, and what this computer lacks to read it
  GET  /adapters                  every format cluster and what it loses
  GET  /downloads                 the datasets downloaded to this computer
  POST /download                  {dataset, include?, confirm_bytes?, replace?}  -> a job
  POST /load                      {dataset, name?, adapter?, limit?}             -> a job
  GET  /jobs, /jobs/{id}          progress, result or error
  POST /jobs/{id}/cancel

The GETs that reach the Hub get the same cross-site checks as a write (an Origin or Sec-Fetch-Site from another
site is refused); the POSTs sit behind the guard every write passes (Host, Origin, Sec-Fetch-Site, JSON body).
Every input is checked before any request or write: the dataset id shape, include patterns, sizes, names.
"""
from __future__ import annotations

import re
import threading
import time
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, StrictBool, StrictInt

from traceharness.catalog import hf_adapters as A
from traceharness.catalog import hf_download as D
from traceharness.catalog import hf_fetch as F
from traceharness.catalog import hf_import as I
from traceharness.catalog import hf_load as L
from traceharness.catalog import hf_rows as R
from traceharness.catalog import hf_sniff as S

from . import hf_jobs

router = APIRouter(prefix="/api/hf")

MAX_CONFIRM = 10 * 1024 ** 4           # 10 TB: a confirmed size above this is a typing error
MAX_LIMIT = 10_000_000
TTL = 60.0
_JOB_RE = re.compile(r"[0-9a-f]{12}")
_HUB_LOCK = threading.Lock()
_CACHE: dict = {}


def _refuse(e: F.HFError):
    raise HTTPException(status_code=e.status, detail=str(e)) from None


def _cross_site(request: Request) -> None:
    from .hf_api import _same_site_only
    _same_site_only(request)


def _cached(key, make):
    """One Hub read at a time, answers kept for a minute: a page polling this does not use the machine's bandwidth."""
    hit = _CACHE.get(key)
    if hit and time.monotonic() - hit[0] < TTL:
        return hit[1]
    if not _HUB_LOCK.acquire(blocking=False):
        raise HTTPException(429, "another Hub request is being read; try again in a moment")
    try:
        answer = make()
    except F.HFError as e:
        _refuse(e)
    finally:
        _HUB_LOCK.release()
    if len(_CACHE) > 64:
        _CACHE.clear()
    _CACHE[key] = (time.monotonic(), answer)
    return answer


@router.get("/search")
def search(request: Request, q: str = "trajectories", limit: int = 20):
    _cross_site(request)
    if not isinstance(q, str) or len(q) > 80 or not 1 <= limit <= 50:
        raise HTTPException(400, "search with up to 80 characters, and a limit from 1 to 50")
    return {"query": q, "datasets": _cached(("search", q.strip(), limit), lambda: F.search(q, limit))}


@router.get("/adapters")
def adapters():
    return {"adapters": A.catalog()}


@router.get("/downloads")
def downloads():
    return {"downloads": D.local()}


def _sample(adapter, rows: list) -> Optional[dict]:
    """What the adapter makes of the first whole row: its steps, and the run fields that would be unknown."""
    from traceharness.backend.importers.common import unmeasured_fields
    for r in rows:
        if r["truncated"]:
            continue
        try:
            sess = adapter.session(r["row"], "0", "preview/row")
        except Exception as e:
            return {"readable": False, "reason": str(e)[:200] if isinstance(e, ValueError) else type(e).__name__}
        gaps = adapter.missing(sess)
        return {"readable": True, "steps": sess.extra.get("expected_steps"),
                "tool_calls": sum(1 for e in sess.events if e.kind == "tool_call"),
                "outcome_known": sess.hidden_pass is not None, "model": sess.model or None,
                "unknown_fields": unmeasured_fields(gaps)}
    return None


def _rows_part(dataset_id: str) -> tuple:
    """(the rows section of an inspect answer, the raw first rows)."""
    try:
        p = F.preview(dataset_id)
    except F.HubError as e:
        return {"available": False, "reason": str(e)}, []
    except F.HFError as e:
        if "gated" in str(e) or "private" in str(e):
            raise
        return {"available": False, "reason": str(e)}, []
    raw = []
    try:
        raw = F.first_rows(dataset_id, p["config"], p["split"])
    except F.HFError:
        pass
    return {"available": True, "total": p["rows"], "parquet_bytes": p["parquet_bytes"], "splits": p["splits"],
            "config": p["config"], "split": p["split"], "columns": p["columns"], "first_rows": p["first_rows"],
            "truncated_first_rows": sum(1 for r in raw if r["truncated"])}, raw


def _whole_row(dataset_id: str, rows: dict) -> list:
    """One row read whole from the rows service, when every first row came back cut."""
    try:
        got = F._get(F.http_fetch, f"{F.SERVER}/rows?" + F._q(dataset=dataset_id, config=rows["config"], split=rows["split"],
                                                             offset=0, length=1))
    except F.HFError:
        return []
    return [{"row": r["row"], "truncated": bool(r.get("truncated_cells"))}
            for r in got.get("rows") or [] if isinstance(r, dict) and isinstance(r.get("row"), dict)]


def _viewer(dataset_id: str, rows: dict, raw: list) -> Optional[dict]:
    """The row format the Hub's row viewer shows, and what it makes of a whole row (the random sample reads these)."""
    if not raw:
        return None
    cols = sorted({c for r in raw for c in r["row"]})
    whole = [r for r in raw if not r["truncated"]]
    rm = A.choose_table(cols, [r["row"] for r in whole] or [r["row"] for r in raw])
    if rm is None:
        return None
    if not whole and rows.get("available"):
        whole = _whole_row(dataset_id, rows)
    return dict(A.describe(rm), kind="rows", sample=_sample(rm, whole or raw))


def _inspect(dataset_id: str) -> dict:
    info = F.hub_info(dataset_id, F.http_fetch)
    if not info["revision"]:
        raise F.HFError("the Hub states no revision for this dataset")
    rows, raw = _rows_part(dataset_id)
    files, unsafe = D.list_files(dataset_id, info["revision"])
    chosen = D.select(files)
    by: dict = {}
    for f in chosen:
        ext = next((x for x in D.DATA_SUFFIXES if f["path"].lower().endswith(x)), "doc")
        b = by.setdefault(ext, {"files": 0, "bytes": 0})
        b["files"] += 1
        b["bytes"] += f["size"]
    needs, detected, refused = [], None, None
    viewer = _viewer(dataset_id, rows, raw)
    fm = A.choose_files([f["path"] for f in files])
    if fm is not None:
        detected = dict(A.describe(fm), kind="files", units=sum(1 for f in files if fm.is_unit(f["path"])))
        if fm is A.inspect_eval and not fm.available():
            needs.append(fm.NEEDS)
    else:
        # a load reads the files, not the viewer's rows: when they are all plain JSON lines or JSON (no parquet or .gz
        # the viewer would have read), their first bytes say which format they hold; a side file such as tools.json
        # beside a parquet is not the data
        rows_elsewhere = any(f["path"].lower().endswith(R.ROW_SUFFIXES) and not S.is_plain(f["path"]) for f in chosen)
        judged = [] if rows_elsewhere else S.sample_hub(dataset_id, info["revision"], chosen, A.BY_NAME[viewer["adapter"]] if viewer else None)
        v = S.verdict(judged) if judged else None
        if v is None:
            detected = viewer
        elif v["as"] == "rows":
            m = A.BY_NAME[v["adapter"]]
            detected = viewer if viewer and viewer["adapter"] == m.NAME else dict(A.describe(m), kind="rows", sample=None)
        elif v["as"] == "files":
            m = A.BY_NAME[v["adapter"]]
            detected = dict(A.describe(m), kind="files", units=sum(1 for f in files if m.is_unit(f["path"])),
                            sampled={"read": v["read"], "of": v["of"]})
        else:
            refused = S.refusal(judged)
    row_exts = [x for x in by if x in R.ROW_SUFFIXES]
    if ".parquet" in by and not R.pyarrow_available():
        others = [x for x in row_exts if x != ".parquet"]
        needs.append(R.PARQUET_NEEDS + (R.PARQUET_WITH_OTHERS if others or fm else
                                        "; without it this download cannot be loaded here, but Download still saves it, and "
                                        "Rows to use › A random sample reads rows from the Hub's viewer without it"))
    redistributable = F.is_redistributable(info["license"])
    out = {"dataset": dataset_id, "url": f"{F.HUB}/datasets/{dataset_id}", "revision": info["revision"],
           "license": info["license"], "redistributable": redistributable, "rows": rows,
           "files": {"n_files": len(chosen), "total_bytes": sum(f["size"] for f in chosen), "by_type": by,
                     "n_repo_files": len(files), "unsafe_paths": unsafe},
           "detected": detected, "viewer": viewer, "needs": needs, "default_name": I.default_name(dataset_id),
           "local": _local(dataset_id)}
    if not redistributable:
        out["license_note"] = D.LICENSE_NOTE
    if detected is None and refused:
        out["refused"] = refused
    elif detected is None:
        out["refused"] = ("no format this console reads was found in the first rows or the file names"
                          + (": columns " + ", ".join(c["name"] for c in rows.get("columns", [])[:20]) if rows.get("columns") else ""))
    return out


def _local(dataset_id: str) -> dict:
    try:
        prov = D.local_copy(dataset_id)
        return {"downloaded": True, "complete": True, "revision": prov.get("revision"), "folder": D.folder(dataset_id)}
    except F.HFError as e:
        return {"downloaded": "not been downloaded" not in str(e), "complete": False, "folder": D.folder(dataset_id)}


@router.get("/inspect")
def inspect(dataset: str, request: Request):
    _cross_site(request)
    try:
        dataset_id = F.check_id(dataset)
    except F.HFError as e:
        _refuse(e)
    return _cached(("inspect", dataset_id), lambda: _inspect(dataset_id))


class DownloadIn(BaseModel):
    dataset: str
    include: Optional[List[str]] = None
    confirm_bytes: Optional[StrictInt] = None
    replace: StrictBool = False


class LoadIn(BaseModel):
    dataset: str
    name: Optional[str] = None
    adapter: Optional[str] = None
    limit: Optional[StrictInt] = None


@router.post("/download")
def start_download(body: DownloadIn):
    try:
        dataset_id = F.check_id(body.dataset)
        include = D.check_patterns(body.include) or None
        if body.confirm_bytes is not None and not 0 <= body.confirm_bytes <= MAX_CONFIRM:
            raise F.HFError("confirm_bytes must be a size from 0 to 10 TB")
    except F.HFError as e:
        _refuse(e)

    def work(progress, cancel):
        res = D.download(dataset_id, include=include, confirm_bytes=body.confirm_bytes, replace=body.replace,
                         progress=progress, cancel=cancel)
        return {k: res[k] for k in ("dataset", "folder", "revision", "n_files", "fetched_files", "total_bytes",
                                    "license", "redistributable")}
    return hf_jobs.start("download", dataset_id, work)


@router.post("/load")
def start_load(body: LoadIn):
    try:
        dataset_id = F.check_id(body.dataset)
        name = I.check_name(body.name or I.default_name(dataset_id))
        if body.adapter is not None and body.adapter not in A.BY_NAME:
            raise F.HFError("unknown adapter; known: " + ", ".join(sorted(A.BY_NAME)))
        if body.limit is not None and not 1 <= body.limit <= MAX_LIMIT:
            raise F.HFError(f"limit must be 1 to {MAX_LIMIT:,} runs")
        D.local_copy(dataset_id)
    except F.HFError as e:
        _refuse(e)

    def work(progress, cancel):
        return L.load(dataset_id, name=name, adapter=body.adapter, limit=body.limit, progress=progress, cancel=cancel)
    return hf_jobs.start("load", dataset_id, work)


def _job_id(job_id: str) -> str:
    if not _JOB_RE.fullmatch(job_id or ""):
        raise HTTPException(404, "no such job")
    return job_id


@router.get("/jobs")
def jobs():
    return {"jobs": hf_jobs.listing()}


@router.get("/jobs/{job_id}")
def job(job_id: str):
    return hf_jobs.get(_job_id(job_id))


@router.post("/jobs/{job_id}/cancel")
def cancel(job_id: str):
    return hf_jobs.cancel(_job_id(job_id))
