"""Turn a sample of a Hugging Face dataset into a normal results directory (package H2).

    import_dataset(dataset_id, config, split, n, seed, name, force, fetch=..., columns=)  -> report dict
    choose_adapter(columns, row)                                                          -> an adapter name, or None

The rows are read by the row adapters in catalog/hf_adapters (one per format cluster: messages, terminus,
sharegpt, swe_agent), chosen from the column names and the first row; a column map (catalog/hf_colmap) names
the columns of a table in another shape. Every run is written by the same converter the other importers use,
and a row whose stored steps would differ from its source is skipped with the reason.

Any other shape is refused with the columns found, and nothing is written. Every import writes
data/runs/<name>/provenance.json (source, dataset, revision, config, split, offsets, seed, n, license,
redistributable, adapter, cluster, what the format loses, the column map if one was given, fetched_at). An
existing directory is never replaced unless `force`, and then only when it is one this module wrote. Nothing read
from a row is executed, and no row value is used as a path.
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import re
import shutil
import tempfile
import time

from . import hf_adapters as A
from . import hf_colmap as C
from . import hf_fetch as F

PROVENANCE = "provenance.json"

_NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")


def default_name(dataset_id: str) -> str:
    """hf_<owner>_<name>, filesystem-safe."""
    F.check_id(dataset_id)
    return "hf_" + re.sub(r"[^A-Za-z0-9]+", "_", dataset_id).strip("_")[:120]


def check_name(name: str, root: str | None = None) -> str:
    """A results directory name: one plain segment in a small alphabet. Anything else is refused."""
    if (not isinstance(name, str) or ".." in name or not _NAME_RE.fullmatch(name)):
        raise F.HFError("the name must be one plain word of letters, digits, '.', '_' or '-' (no path)")
    from traceharness.backend.results_scope import is_private
    from traceharness.backend import paths
    if is_private(root or paths.RUNS_ROOT, name):
        raise F.HFError("that name is reserved for captured sessions")
    return name


def choose_adapter(columns, row=None) -> str | None:
    """The name of the row adapter (catalog/hf_adapters) that reads a table with these columns, else None."""
    m = A.choose_rows(columns, row)
    return m.NAME if m else None


_text = A._base.text_of


def message_session(row: dict, offset, dataset_id: str):
    """One row of the OpenAI-messages shape as a Session (hf_adapters.messages)."""
    return A.messages.session(row, str(offset), dataset_id)


def card_model(dataset_id: str) -> str:
    """The model the dataset card names, as the catalog records it (hf_import.card_model), else ""."""
    return A.messages.card_model(dataset_id)


def completeness(turns: int, steps: int):
    """None when a run is complete, else the reason it is not: the steps written must be the steps the source holds."""
    return None if turns == steps else f"steps in the source {turns}, steps written {steps}"


def write_rows(rows, offsets, adapter, dataset_id, out_dir, progress=None) -> dict:
    """Write each row as one run with `adapter`; a row that cannot be read whole is skipped with its reason."""
    os.makedirs(out_dir, exist_ok=True)
    index, skipped, harnesses, tasks, known = [], [], set(), set(), 0
    for i, (row, off) in enumerate(zip(rows, offsets)):
        try:
            sess = adapter.session(row, str(off), dataset_id)
            summary, why = A.write_run(sess, adapter, out_dir)
            if why:
                skipped.append({"offset": off, "reason": why})
            else:
                index.append(json.dumps(summary.__dict__, ensure_ascii=False, default=str))
                harnesses.add(summary.harness_id)
                tasks.add(summary.task_id)
                known += summary.hidden_pass is not None
        except Exception as e:           # a bad row costs that row, not the import
            skipped.append({"offset": off, "reason": str(e) if isinstance(e, ValueError) else f"could not be read ({type(e).__name__})"})
        if progress:
            progress(i + 1, len(rows), "runs")
    with open(os.path.join(out_dir, "index.jsonl"), "a", encoding="utf-8") as f:
        f.write("".join(line + "\n" for line in index))
    return {"imported": len(index), "skipped": skipped, "harness_ids": sorted(harnesses), "n_tasks": len(tasks),
            "outcomes_known": known, "outcomes_unknown": len(index) - known}


def _write_messages(rows, offsets, dataset_id, out_dir, progress=None) -> dict:
    return write_rows(rows, offsets, A.messages, dataset_id, out_dir, progress)


def _now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def import_dataset(dataset_id: str, config=None, split=None, n: int = 200, seed: int = 0, name=None, force: bool = False,
                   fetch=None, runs_root=None, progress=None, sleep=time.sleep, pause=None, columns=None) -> dict:
    """Sample `n` rows of a public dataset and write data/runs/<name>/ (see the module docstring).
    Raises HFError for a refusal (bad id, gated, unknown shape, existing directory, too many rows, a column map
    naming a column the rows do not have)."""
    from traceharness.backend import paths
    from traceharness.catalog import hf as catalog
    F.check_id(dataset_id)
    colmap = None if columns is None else C.check(columns)
    if config is None and split is None:
        # a dataset the catalog has imported live names its own default split (SWE-smith: "tool", not the first split)
        entry = catalog.get(dataset_id)
        if entry and entry.get("hf_adapter") and entry.get("hf_import"):
            config, split = entry["hf_import"]["config"], entry["hf_import"]["split"]
    root = runs_root or paths.RUNS_ROOT
    name = check_name(name or default_name(dataset_id), root)
    final = os.path.join(root, name)
    if os.path.lexists(final):
        if not force:
            raise F.HFError(f"data/runs/{name} already exists; choose another name, or pass --force to replace it")
        if os.path.islink(final) or not _is_ours(final):
            raise F.HFError(f"data/runs/{name} was not written by a Hugging Face import; it is never replaced")
    sample = F.sample_rows(dataset_id, config, split, n, seed, fetch=fetch, sleep=sleep, pause=pause,
                           progress=(lambda d, t, u: progress(d, t, "reading rows")) if progress else None)
    rows, offsets, meta = sample["rows"], sample["offsets"], sample["meta"]
    if not rows:
        raise F.HFError("the Hub returned no usable rows for this sample; nothing was written")
    seen = sorted({c for r in rows for c in r})
    if colmap:
        C.check_columns(colmap, seen)
    adapter = C.choose(colmap, seen, rows) if colmap else A.choose_table(seen, rows)
    if adapter is None:
        raise F.HFError(("with this column map no row format reads these rows" if colmap else
                         "this dataset's rows are not a shape this console reads") + ". Columns found: " + ", ".join(seen))
    os.makedirs(root, exist_ok=True)
    # mkdtemp creates the directory 0o700 and it keeps that mode when moved into place: an imported dataset
    # is readable by the user who imported it, never world-readable.
    tmp = tempfile.mkdtemp(prefix=".hf-import-", dir=root)
    try:
        res = write_rows(rows, offsets, adapter, dataset_id, tmp,
                         progress=(lambda d, t, u: progress(d, t, "writing runs")) if progress else None)
        skipped = sorted(sample["skipped"] + res["skipped"], key=lambda x: x["offset"])
        sampled = len(rows) + len(sample["skipped"])
        if res["imported"] == 0 or 2 * len(skipped) > sampled:
            why = "; ".join(f"offset {x['offset']}: {x['reason']}" for x in skipped[:3])
            raise F.HFError(f"{len(skipped)} of {sampled} sampled rows were skipped (more than half), so no dataset was written. {why}")
        prov = {"source": "huggingface", "dataset": dataset_id, "url": f"{F.HUB}/datasets/{dataset_id}",
                "revision": meta["revision"], "revision_verified": bool(meta.get("revision_verified")), "config": meta["config"], "split": meta["split"], "offsets": offsets,
                "seed": seed, "n": n, "n_imported": res["imported"], "skipped": skipped, "adapter": adapter.NAME,
                "cluster": adapter.CLUSTER, "lost": list(adapter.LOST),
                "total_rows": meta["total_rows"], "license": meta["license"],
                "redistributable": F.is_redistributable(meta["license"]), "fetched_at": _now()}
        if colmap:
            prov["columns"] = colmap
        with open(os.path.join(tmp, PROVENANCE), "w", encoding="utf-8") as f:
            json.dump(prov, f, indent=1, sort_keys=True)
            f.write("\n")
        if force and os.path.lexists(final):
            shutil.rmtree(final)
        os.rename(tmp, final)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    return {"source": "huggingface", "results_dir": name, "adapter": adapter.NAME, "cluster": adapter.CLUSTER,
            "n_skipped": len(skipped),
            **{k: v for k, v in res.items() if k != "skipped"}, "skipped": skipped, "provenance": prov}


def _is_ours(path: str) -> bool:
    try:
        with open(os.path.join(path, PROVENANCE), encoding="utf-8") as f:
            return json.load(f).get("source") == "huggingface"
    except (OSError, ValueError):
        return False
