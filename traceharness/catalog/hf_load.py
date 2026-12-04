"""Load a downloaded Hugging Face dataset into the workspace as a results directory.

    inspect_copy(dataset_id)                -> what a load would read: the adapter, the files, what is missing
    load(dataset_id, name, limit, ...)      -> data/runs/<name>/ (index.jsonl, one folder per run, provenance.json)
    copy_columns(dataset_id)                -> the columns of the copy's first row file, [] when none is read yet

Reads the copy hf_download wrote (data/downloads/<owner>__<name>/files, and the members of its .zip files,
unpacked once beside it). A tree that a file adapter recognises (Harbor/ATIF trials, Claude Code trials, exec
event streams, Inspect logs) gives one run per file; otherwise every row of every row file (jsonl, json, their
.gz forms, parquet with pyarrow) is one run, read by the row adapter its first rows fit. A column map
(catalog/hf_colmap) names the columns of a table in an unfamiliar shape. Files only a local session importer
reads, or an adapter "local:<NAME>", are read by that importer (catalog/hf_local).

Bounded memory: one row is read, converted and appended to index.jsonl at a time. Resumable: every 200 runs the
index is flushed and the position (file, row) saved in .load_state.json; a rerun continues from there, and a run
already in the index is never written twice. A trial whose content was already loaded (from this dataset or
another) is counted as a duplicate and not written again. No row cap; `limit` stops after that many new runs.
"""
from __future__ import annotations

import datetime as _dt
import fcntl
import json
import os
import shutil
import zipfile

from . import hf_adapters as A
from . import hf_colmap as C
from . import hf_download as D
from . import hf_fetch as F
from . import hf_import as I
from . import hf_local as H
from . import hf_sniff as S
from . import hf_rows as R
from .hf_trials import Trials

STATE = ".load_state.json"
CHECKPOINT = 200
EXAMPLES = 50
MAX_UNZIP = 20 * 1024 * 1024 * 1024
MAX_SCAN = 500_000


class Cancelled(F.HFError):
    status = 409


def _now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _read(path: str):
    try:
        with open(path, encoding="utf-8") as f:
            v = json.load(f)
        return v if isinstance(v, dict) else None
    except (OSError, ValueError):
        return None


def _write(path: str, doc) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=1, sort_keys=True, default=str)
        f.write("\n")
    os.replace(tmp, path)


# ------------------------------------------------------------------ the copy: zips and files
def expand_zips(copy_dir: str) -> list:
    """Unpack each .zip under files/ once into extracted/<zip path>/ (safe member paths only, size capped).
    Returns notes on members that were refused."""
    from traceharness.core.safe_paths import confine
    files_dir, notes = os.path.join(copy_dir, "files"), []
    for rel in _walk(files_dir):
        if not rel.lower().endswith(".zip"):
            continue
        dest = confine(os.path.join(copy_dir, "extracted"), *rel[:-4].split("/"))
        if os.path.exists(os.path.join(dest, ".unpacked")):
            continue
        with zipfile.ZipFile(os.path.join(files_dir, rel)) as z:
            infos = [i for i in z.infolist() if not i.is_dir()]
            if sum(i.file_size for i in infos) > MAX_UNZIP:
                notes.append(f"{rel}: over 20 GB unpacked, not read")
                continue
            for i in infos:
                name = D.safe_rel(i.filename)
                if name is None or (i.external_attr >> 16) & 0o170000 == 0o120000:
                    notes.append(f"{rel}: member {i.filename[:80]!r} refused (unsafe path or link)")
                    continue
                cap = R.decompressed_cap(i.compress_size)
                if i.file_size > cap:
                    notes.append(f"{rel}: member {name[:80]!r} would be {i.file_size:,} bytes unpacked, over {cap:,}; not read")
                    continue
                out = confine(dest, *name.split("/"))
                os.makedirs(os.path.dirname(out), exist_ok=True)
                if not _copy_capped(z, i, out, cap):
                    notes.append(f"{rel}: member {name[:80]!r} unpacked past {cap:,} bytes; not read")
        os.makedirs(dest, exist_ok=True)
        open(os.path.join(dest, ".unpacked"), "w").close()
    return notes


def _copy_capped(z, info, out: str, cap: int) -> bool:
    """Copy one member, stopping (and removing the partial file) once it passes `cap` bytes."""
    n = 0
    with z.open(info) as r, open(out, "wb") as w:
        while True:
            b = r.read(1024 * 1024)
            if not b:
                return True
            n += len(b)
            if n > cap:
                break
            w.write(b)
    os.remove(out)
    return False


def _walk(top: str) -> list:
    out = []
    for d, dirs, files in os.walk(top):
        dirs[:] = sorted(x for x in dirs if not x.startswith("."))
        for fn in sorted(files):
            if fn.startswith(".") or fn.endswith(".part"):
                continue
            out.append(os.path.relpath(os.path.join(d, fn), top).replace(os.sep, "/"))
            if len(out) > MAX_SCAN:
                raise F.HFError(f"more than {MAX_SCAN:,} files in this copy")
    return out


def _paths(copy_dir: str) -> list:
    """Every file of the copy, relative to it (files/... and extracted/...)."""
    out = []
    for sub in ("files", "extracted"):
        top = os.path.join(copy_dir, sub)
        if os.path.isdir(top):
            out += [f"{sub}/{p}" for p in _walk(top)]
    return out


def _peek(copy_dir: str, row_files: list, n: int = 20) -> tuple:
    """(columns, first rows) of the first row files, up to n rows."""
    got, cols = [], set()
    for rel in row_files:
        try:
            for row, _ in R.rows(os.path.join(copy_dir, rel)):
                if isinstance(row, dict):
                    got.append(row)
                    cols |= set(row)
                if len(got) >= n:
                    return sorted(cols), got
        except (ValueError, OSError, RuntimeError):
            continue
        if got:
            break
    return sorted(cols), got


def plan_copy(copy_dir: str, adapter=None, colmap=None) -> dict:
    """The adapter and the units (row files, or trial files) a load would read, and what it cannot read. A plan of
    kind "local" names the local importer that reads the files instead."""
    paths = _paths(copy_dir)
    needs = []
    if adapter is not None and adapter not in A.BY_NAME:
        raise F.HFError("unknown adapter; known: " + ", ".join(sorted(A.BY_NAME)) + ", or local:<importer>")
    chosen = A.BY_NAME[adapter] if adapter in {m.NAME for m in A.FILE_ADAPTERS} else None
    fm = None if colmap else chosen or (None if adapter else A.choose_files(paths))
    if fm is not None:
        if fm is A.inspect_eval and not fm.available():
            raise F.HFError(fm.NEEDS + "; nothing was loaded")
        units = [p for p in paths if fm.is_unit(p)]
        return {"kind": "files", "adapter": fm, "units": units, "needs": needs, "columns": [],
                "bytes": sum(os.path.getsize(os.path.join(copy_dir, p)) for p in units)}
    row_files = [p for p in paths if R.is_row_file(p)]
    if any(p.lower().endswith(".parquet") for p in row_files) and not R.pyarrow_available():
        pq = [p for p in row_files if p.lower().endswith(".parquet")]
        needs.append(f"{R.PARQUET_NEEDS}: {len(pq)} parquet file(s), "
                     f"{sum(os.path.getsize(os.path.join(copy_dir, p)) for p in pq):,} bytes, were not read")
        row_files = [p for p in row_files if not p.lower().endswith(".parquet")]
    if not row_files:
        raise F.HFError("no file of this copy can be read here" + (": " + "; ".join(needs) + ". The copy stays on this computer: "
                                                                     "install it, then load again" if needs else
                                                                     " (no jsonl, json or parquet files, and no trial folders)"))
    cols, first = _peek(copy_dir, row_files)
    if colmap:
        return _mapped_plan(cols, first, adapter, colmap, row_files, needs, copy_dir)
    rm = A.BY_NAME[adapter] if adapter else A.choose_table(cols, first)
    if adapter is None and not (rm is not None and first and S.reads_row(rm, first[0])):
        # the rows are not a row format read whole: the files may be session logs (a tree the Hub's viewer shows as
        # rows of its own), judged from their first bytes
        judged = S.sample_copy(copy_dir, row_files, rm)
        v, local = S.verdict(judged), S.local_of(judged)[0]
        if v["as"] == "files":
            fm = A.BY_NAME[v["adapter"]]
            units = [p for p in paths if fm.is_unit(p)]
            return {"kind": "files", "adapter": fm, "units": units, "needs": needs, "columns": [],
                    "bytes": sum(os.path.getsize(os.path.join(copy_dir, p)) for p in units)}
        if v["as"] == "rows":
            rm = A.BY_NAME[v["adapter"]]
        elif local:
            return _local_plan(local, needs)
        elif judged:
            raise F.HFError(S.refusal(judged) + ". Columns found: " + ", ".join(cols[:40]))
    if rm is None:
        raise F.HFError("these rows are not a shape this console reads. Columns found: " + ", ".join(cols[:40]))
    return {"kind": "rows", "adapter": rm, "units": row_files, "needs": needs, "columns": cols,
            "bytes": sum(os.path.getsize(os.path.join(copy_dir, p)) for p in row_files)}


def _local_plan(name: str, needs=()) -> dict:
    """A plan read by the local importer `name` (catalog/hf_local) rather than by an adapter here."""
    return {"kind": "local", "local": name, "adapter": None, "units": [], "needs": list(needs), "columns": [], "bytes": 0}


def _mapped_plan(cols, first, adapter, colmap, row_files, needs, copy_dir) -> dict:
    C.check_columns(colmap, cols)
    rm = C.choose(colmap, cols, first, adapter)
    if rm is None:
        raise F.HFError("with this column map no row format reads these rows. Columns found: " + ", ".join(cols[:40]))
    return {"kind": "rows", "adapter": rm, "units": row_files, "needs": needs, "columns": cols, "colmap": colmap,
            "bytes": sum(os.path.getsize(os.path.join(copy_dir, p)) for p in row_files)}


def copy_columns(dataset_id: str, root=None) -> list:
    """The columns of the copy's first row file read here, [] when there is none yet (rows in a zip not yet
    unpacked, or parquet without pyarrow)."""
    copy = D.local_copy(dataset_id, root)
    rows = [p for p in _paths(copy["path"]) if R.is_row_file(p)
            and (R.pyarrow_available() or not p.lower().endswith(".parquet"))]
    return _peek(copy["path"], rows)[0]


def inspect_copy(dataset_id: str, root=None, adapter=None) -> dict:
    copy = D.local_copy(dataset_id, root)
    notes = expand_zips(copy["path"])
    local = H.importer(adapter)
    p = _local_plan(local) if local else plan_copy(copy["path"], adapter)
    described = H.describe(p["local"]) if p["kind"] == "local" else A.describe(p["adapter"])
    return {"dataset": dataset_id, "kind": "files" if p["kind"] == "local" else p["kind"], **described,
            "units": len(p["units"]), "bytes": p["bytes"], "needs": p["needs"] + notes, "columns": p["columns"][:60],
            "license": copy.get("license"), "redistributable": copy.get("redistributable")}


# ------------------------------------------------------------------ the load
def _items(copy_dir, plan, dataset_id, start):
    """(unit index, position after this item, ref, Session or the exception, bytes of this unit read)."""
    adapter = plan["adapter"]
    first, skip = start
    for i, rel in enumerate(plan["units"]):
        if i < first:
            continue
        path = os.path.join(copy_dir, rel)
        if plan["kind"] == "rows":
            try:
                for j, (row, pos) in enumerate(R.rows(path)):
                    if i == first and j < skip:
                        continue
                    ref = f"{rel}:{j}"
                    if isinstance(row, R.RowTooLarge):
                        yield i, j + 1, ref, row, pos
                        continue
                    if row is None:
                        yield i, j + 1, ref, ValueError("the line is not a JSON object"), pos
                        continue
                    try:
                        yield i, j + 1, ref, adapter.session(row, ref, dataset_id), pos
                    except Exception as e:            # a bad row costs that row
                        yield i, j + 1, ref, e, pos
            except (ValueError, OSError, RuntimeError) as e:
                yield i, 0, rel, e, os.path.getsize(path)
        else:
            size = os.path.getsize(path)
            for k, (sess, used) in enumerate(_unit_sessions(adapter, path, dataset_id, rel)):
                if isinstance(sess, BaseException):
                    yield i, 0, rel, sess, size
                else:
                    yield i, 0, rel if k == 0 else f"{rel}:{k}", (sess, used), size


def _unit_sessions(adapter, path, dataset_id, rel):
    """(Session, adapter) of one file: the tree's adapter first, then any other file adapter that takes this file
    (a run folder can hold the agent's transcript in one format and its evaluators' in another)."""
    tried = [adapter] + [m for m in A.FILE_ADAPTERS if m is not adapter and m.is_unit(rel)]
    first_error = None
    for m in tried:
        try:
            got = list(m.sessions(path, dataset_id, rel))
        except Exception as e:
            first_error = first_error or e
            continue
        for sess in got:
            yield sess, m
        return
    yield first_error or ValueError("no adapter reads this file"), None


def _why(e: BaseException) -> str:
    if isinstance(e, (ValueError, RuntimeError)):
        return str(e)[:300]
    return f"could not be read ({type(e).__name__})"


def _warnings(counts: dict) -> list:
    n = counts.get("too_large", 0)
    return [f"{n} rows too large, skipped"] if n else []


def _known_runs(index_path: str) -> set:
    out = set()
    try:
        with open(index_path, encoding="utf-8") as f:
            for line in f:
                try:
                    out.add(json.loads(line)["run_id"])
                except (ValueError, KeyError, TypeError):
                    continue
    except OSError:
        pass
    return out


def load(dataset_id: str, name=None, root=None, runs_root=None, adapter=None, limit=None, progress=None,
         cancel=None, dedupe: bool = True, columns=None) -> dict:
    """Load the downloaded copy of `dataset_id` into data/runs/<name>/ (see the module docstring). `adapter` may be
    "local:<NAME>"; `columns` is a column map (hf_colmap) for a row table."""
    from traceharness.backend import paths
    from traceharness.backend.importers.common import derive_task_id, run_id_for
    from traceharness.core.safe_paths import confine
    F.check_id(dataset_id)
    if limit is not None and (isinstance(limit, bool) or not isinstance(limit, int) or limit < 1):
        raise F.HFError("limit must be a whole number of runs, at least 1")
    colmap = None if columns is None else C.check(columns)
    local = H.importer(adapter)
    if colmap and local:
        raise F.HFError("a column map is for row tables; a local importer reads files")
    copy = D.local_copy(dataset_id, root)
    runs_root = runs_root or paths.RUNS_ROOT
    name = I.check_name(name or I.default_name(dataset_id), runs_root)
    out = confine(runs_root, name)
    prov_path = os.path.join(out, I.PROVENANCE)
    if os.path.lexists(out):
        old = _read(prov_path)
        if os.path.islink(out) or not old or old.get("method") != "download" or old.get("dataset") != dataset_id:
            raise F.HFError(f"data/runs/{name} already exists and was not loaded from this download; choose another name")
        if old.get("revision") != copy.get("revision"):
            raise F.HFError(f"data/runs/{name} holds revision {str(old.get('revision'))[:12]}; this copy is "
                            f"{str(copy.get('revision'))[:12]}: choose another name")
    notes = expand_zips(copy["path"])
    # a refusal here leaves no folder behind
    plan = _local_plan(local) if local else plan_copy(copy["path"], adapter, colmap)
    os.makedirs(runs_root, exist_ok=True)
    os.makedirs(out, mode=0o700, exist_ok=True)
    lock = open(os.path.join(out, ".load.lock"), "w")
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise F.HFError(f"data/runs/{name} is already being loaded") from None
        if plan["kind"] == "local":
            return H.load_copy(dataset_id, name, out, copy, runs_root, plan["local"], plan["needs"] + notes, limit,
                               progress, cancel)
        return _load(dataset_id, name, out, copy, runs_root, plan, notes, limit, progress, cancel, dedupe,
                     derive_task_id, run_id_for)
    finally:
        lock.close()


def base_provenance(dataset_id: str, copy: dict, described: dict, kind: str, units: int, needs: list) -> dict:
    """The provenance.json fields every load of a downloaded copy writes, before its counts."""
    prov = {"source": "huggingface", "method": "download", "dataset": dataset_id, "url": copy.get("url"),
            "revision": copy.get("revision"), "license": copy.get("license"),
            "redistributable": bool(copy.get("redistributable")), "adapter": described["adapter"],
            "cluster": described["cluster"], "lost": list(described["lost"]), "kind": kind, "units": units,
            "needs": needs}
    if copy.get("license_note"):
        prov["license_note"] = copy["license_note"]
    if not copy.get("redistributable"):
        prov.setdefault("license_note", D.LICENSE_NOTE)
    return prov


def _load(dataset_id, name, out, copy, runs_root, plan, notes, limit, progress, cancel, dedupe, derive_task_id, run_id_for):
    adapter, colmap = plan["adapter"], plan.get("colmap")
    state_path = os.path.join(out, STATE)
    state = _read(state_path) or {}
    if state.get("adapter") not in (None, adapter.NAME):
        raise F.HFError(f"data/runs/{name} was loaded with the {state['adapter']} adapter; choose another name")
    if state and state.get("columns") != colmap:
        raise F.HFError(f"data/runs/{name} was loaded with another column map; choose another name")
    counts = state.get("counts") or {"imported": 0, "skipped": 0, "duplicates": 0, "already": 0,
                                     "outcomes_known": 0, "outcomes_unknown": 0}
    skipped_ex, dup_ex = state.get("skipped_examples") or [], state.get("duplicate_examples") or []
    start = (int(state.get("unit", 0)), int(state.get("row", 0)))
    sizes = [os.path.getsize(os.path.join(copy["path"], u)) for u in plan["units"]]
    before = [sum(sizes[:i]) for i in range(len(sizes) + 1)]
    total_bytes = before[-1]
    harnesses, tasks = set(state.get("harness_ids") or []), set()
    known = _known_runs(os.path.join(out, "index.jsonl"))
    trials = Trials(runs_root) if dedupe else None
    base_prov = base_provenance(dataset_id, copy, A.describe(adapter), plan["kind"], len(plan["units"]),
                                plan["needs"] + notes)
    if colmap:
        base_prov["columns"] = colmap

    def save(unit, row, status):
        if trials:
            trials.commit()
        doc = {"adapter": adapter.NAME, "unit": unit, "row": row, "status": status, "counts": counts,
               "skipped_examples": skipped_ex, "duplicate_examples": dup_ex, "harness_ids": sorted(harnesses),
               "columns": colmap, "updated_at": _now()}
        _write(state_path, doc)
        _write(os.path.join(out, I.PROVENANCE), dict(base_prov, status=status, complete=status == "complete",
                                                     n_imported=counts["imported"], n_skipped=counts["skipped"],
                                                     duplicates=counts["duplicates"], skipped=skipped_ex[:EXAMPLES],
                                                     warnings=_warnings(counts),
                                                     duplicate_examples=dup_ex[:20], loaded_at=_now()))

    unit, row, new = start[0], start[1], 0
    status = "complete"
    if state.get("status") != "complete" or state.get("unit", 0) < len(plan["units"]):
        save(unit, row, "loading")
        index = open(os.path.join(out, "index.jsonl"), "a", encoding="utf-8")
        try:
            for i, pos_after, ref, item, read in _items(copy["path"], plan, dataset_id, start):
                if cancel is not None and cancel.is_set():
                    status = "cancelled"
                    break
                if i != unit:
                    unit, row = i, 0
                if pos_after:
                    row = pos_after
                if isinstance(item, (BaseException, R.RowTooLarge)):
                    counts["skipped"] += 1
                    if isinstance(item, R.RowTooLarge):
                        counts["too_large"] = counts.get("too_large", 0) + 1
                    if len(skipped_ex) < EXAMPLES:
                        skipped_ex.append({"ref": ref, "reason": str(item) if isinstance(item, R.RowTooLarge) else _why(item)})
                else:
                    sess, used = item if isinstance(item, tuple) else (item, adapter)
                    rid = run_id_for(sess, derive_task_id(sess))
                    key = A.content_key(sess.events)
                    if rid in known:
                        counts["already"] += 1
                        if trials:
                            trials.add(key, name, rid, dataset_id, ref)
                    else:
                        own = trials.owner(key) if trials else None
                        if own and (own[0], own[1]) != (name, rid):
                            counts["duplicates"] += 1
                            if len(dup_ex) < EXAMPLES:
                                dup_ex.append({"ref": ref, "same_as": {"results_dir": own[0], "run_id": own[1],
                                                                       "dataset": own[2], "ref": own[3]}})
                        else:
                            summary, why = A.write_run(sess, used, out)
                            if why:
                                counts["skipped"] += 1
                                if len(skipped_ex) < EXAMPLES:
                                    skipped_ex.append({"ref": ref, "reason": why})
                            else:
                                index.write(json.dumps(summary.__dict__, ensure_ascii=False, default=str) + "\n")
                                known.add(summary.run_id)
                                if trials:
                                    trials.add(key, name, summary.run_id, dataset_id, ref)
                                counts["imported"] += 1
                                by = counts.setdefault("by_adapter", {})
                                by[used.NAME] = by.get(used.NAME, 0) + 1
                                new += 1
                                harnesses.add(summary.harness_id)
                                tasks.add(summary.task_id)
                                counts["outcomes_known" if summary.hidden_pass is not None else "outcomes_unknown"] += 1
                done = counts["imported"] + counts["skipped"] + counts["duplicates"] + counts["already"]
                if done % CHECKPOINT == 0:
                    index.flush()
                    save(unit, row, "loading")
                if progress:
                    progress(min(total_bytes, before[i] + read), total_bytes, "bytes",
                             {k: counts[k] for k in ("imported", "skipped", "duplicates")})
                if limit and new >= limit:
                    status = "limit"
                    break
            else:
                unit, row = len(plan["units"]), 0
        finally:
            index.close()
        save(unit, row, status)
    if trials:
        trials.close()
    if status == "cancelled":
        raise Cancelled(f"the load was cancelled after {counts['imported']:,} runs; loading again continues from there")
    if progress and status == "complete":
        progress(total_bytes, total_bytes, "bytes", {k: counts[k] for k in ("imported", "skipped", "duplicates")})
    return {"source": "huggingface", "results_dir": name, "dataset": dataset_id, "adapter": adapter.NAME,
            "cluster": adapter.CLUSTER, "kind": plan["kind"], "status": status, "complete": status == "complete",
            "imported": counts["imported"], "new_runs": new, "skipped": counts["skipped"],
            "duplicates": counts["duplicates"], "already_loaded": counts["already"],
            "skipped_examples": skipped_ex[:EXAMPLES], "duplicate_examples": dup_ex[:20],
            "harness_ids": sorted(harnesses), "n_tasks": len(tasks), "outcomes_known": counts["outcomes_known"],
            "outcomes_unknown": counts["outcomes_unknown"], "needs": plan["needs"] + notes, "lost": list(adapter.LOST),
            "too_large": counts.get("too_large", 0), "warnings": _warnings(counts),
            "by_adapter": dict(counts.get("by_adapter") or {}), "columns": colmap,
            "license": copy.get("license"), "redistributable": bool(copy.get("redistributable"))}
