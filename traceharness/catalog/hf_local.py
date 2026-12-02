"""Load a downloaded copy with one of the local session importers (backend/importers), as "local:<NAME>".

    importer(adapter)  -> NAME for "local:<NAME>", None for any other adapter, HFError for an unknown importer
    describe(name)     -> {adapter, cluster "local", title, lost}
    catalog()          -> one entry per importer, for /api/hf/adapters
    load_copy(...)     -> what hf_load.load returns, for a copy read by importers.import_path

The copy's files/ and extracted/ (the unpacked zips) are each read by import_path into the same results folder.
A run already in its index is not written twice, so a second load adds only what is new. `limit` does not apply:
import_path reads every run it finds. A cancel is honoured before the import starts, not during it. Runs are not
checked against other datasets' runs for duplicates the way hf_load checks trials.
"""
from __future__ import annotations

import json
import os
from typing import Optional

from . import hf_fetch as F

PREFIX = "local:"
CLUSTER = "local"


def importer(adapter) -> Optional[str]:
    if not isinstance(adapter, str) or not adapter.startswith(PREFIX):
        return None
    from traceharness.backend import importers
    name = adapter[len(PREFIX):]
    if name not in importers._ADAPTER:
        raise F.HFError("unknown local importer; known: " + ", ".join(PREFIX + n for n in sorted(importers._ADAPTER)))
    return name


def describe(name: str) -> dict:
    from traceharness.backend import importers
    from traceharness.backend.importers.common import UNMEASURED_FIELDS
    lost = [f"{cap}: not recorded by this source, so {', '.join(UNMEASURED_FIELDS[cap])} are unknown (never 0)"
            for cap in sorted(importers.source_gaps(name))]
    return {"adapter": PREFIX + name, "cluster": CLUSTER, "title": importers._ADAPTER[name].DESCRIPTION, "lost": lost}


def catalog() -> list:
    from traceharness.backend import importers
    return [dict(describe(m.NAME), kind="files") for m in importers.SOURCES]


def _index(path: str) -> list:
    out = []
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                try:
                    out.append(json.loads(line))
                except ValueError:
                    continue
    except OSError:
        pass
    return [r for r in out if isinstance(r, dict)]


def load_copy(dataset_id: str, name: str, out: str, copy: dict, runs_root: str, source: str, needs: list,
              limit=None, progress=None, cancel=None) -> dict:
    """Read the copy with importer `source` into `out`. hf_load.load has checked the name and the copy, and
    holds the folder's lock."""
    from traceharness.backend import importers
    from . import hf_import as I
    from . import hf_load as L
    adapter, state_path = PREFIX + source, os.path.join(out, L.STATE)
    state = L._read(state_path) or {}
    if state.get("adapter") not in (None, adapter):
        raise F.HFError(f"data/runs/{name} was loaded with the {state['adapter']} adapter; choose another name")
    if cancel is not None and cancel.is_set():
        raise L.Cancelled("the load was cancelled before it started")
    warnings = ["limit does not apply to a local importer: every run in the copy was read"] if limit else []
    new, already, errors, base = 0, 0, [], 0
    for sub in ("files", "extracted"):
        top = os.path.join(copy["path"], sub)
        if not os.path.isdir(top):
            continue
        tick = (lambda done, total, label, b=base: progress(b + done, None, "runs")) if progress else None
        got = importers.import_path(top, name, source=source, progress=tick, runs_root=runs_root)
        new, already = new + got["imported"], already + got["skipped"]
        errors = errors + [e.replace(top + os.sep, "")[:300] for e in got["errors"]]
        base = new + already
    idx = _index(os.path.join(out, "index.jsonl"))
    known = sum(1 for r in idx if r.get("hidden_pass") is not None)
    described = describe(source)
    skipped = [{"ref": "", "reason": e} for e in errors[:L.EXAMPLES]]
    L._write(state_path, {"adapter": adapter, "status": "complete", "updated_at": L._now()})
    L._write(os.path.join(out, I.PROVENANCE),
             dict(L.base_provenance(dataset_id, copy, described, "files", new + already + len(errors), needs),
                  status="complete", complete=True, n_imported=len(idx), n_skipped=len(errors), duplicates=0,
                  skipped=skipped, warnings=warnings, duplicate_examples=[], loaded_at=L._now()))
    return {"source": "huggingface", "results_dir": name, "dataset": dataset_id, "adapter": adapter, "cluster": CLUSTER,
            "kind": "files", "status": "complete", "complete": True, "imported": len(idx), "new_runs": new,
            "skipped": len(errors), "duplicates": 0, "already_loaded": already, "skipped_examples": skipped,
            "duplicate_examples": [], "harness_ids": sorted({str(r.get("harness_id")) for r in idx}),
            "n_tasks": len({r.get("task_id") for r in idx}), "outcomes_known": known, "outcomes_unknown": len(idx) - known,
            "needs": needs, "lost": described["lost"], "too_large": 0, "warnings": warnings,
            "by_adapter": {adapter: new} if new else {}, "license": copy.get("license"),
            "redistributable": bool(copy.get("redistributable"))}
