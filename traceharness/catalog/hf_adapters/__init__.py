"""Adapters from public agent-trajectory datasets to runs, one module per format cluster.

Row clusters (a table: parquet, jsonl, json, or the Hub's rows service), one run per row:
  F1 messages      OpenAI-style messages
  F2 terminus      role/content with the actions as JSON inside the assistant text
  F4 sharegpt      ShareGPT from/value
  F5 swe_agent     SWE-agent role/text rows
File clusters (a tree of files), one run per file (or per sample):
  F3 atif          Harbor trial folders and ATIF trajectory.json(.gz)
  F6 cc_trial      Claude Code JSONL with a sidecar result.json
  F7 exec_events   exec JSON event streams
  F8 inspect_eval  Inspect .eval logs (optional inspect_ai)

Every module states NAME, CLUSTER, TITLE and LOST (what its source does not record, or what is not kept), and
`missing(session)`, the capabilities the run's source did not record (importers.common.UNMEASURED_FIELDS):
those fields are unknown in the stored run, never 0.

    choose_rows(columns, row)   -> the row adapter for a table, or None
    choose_table(columns, rows) -> the same, judged by the first readable row
    choose_files(paths)         -> the file adapter for a tree, or None
    sniff_file(path)            -> the file adapter that reads this file by its content, or None
    write_run(sess, adapter, out_dir) -> (RunSummary, None) | (None, reason)
"""
from __future__ import annotations

import itertools
import os
import shutil

from . import _base, atif, cc_trial, exec_events, inspect_eval, messages, sharegpt, swe_agent, terminus

#: most specific first: a tie goes to the earlier module
ROW_ADAPTERS = (swe_agent, terminus, sharegpt, messages)
FILE_ADAPTERS = (atif, exec_events, cc_trial, inspect_eval)
BY_NAME = {m.NAME: m for m in ROW_ADAPTERS + FILE_ADAPTERS}
THRESHOLD = 0.5
content_key = _base.content_key


def choose_rows(columns, row=None, adapters=ROW_ADAPTERS):
    """The row adapter that reads a table with these columns (and this first row, when given), else None."""
    best, top = None, 0.0
    for m in adapters:
        try:
            s = float(m.score(columns, row))
        except Exception:
            s = 0.0
        if s > top:
            best, top = m, s
    return best if top >= THRESHOLD else None


def choose_table(columns, rows, look: int = 20, adapters=ROW_ADAPTERS):
    """The row adapter for a table, judged by the first of its rows (up to `look`) that some adapter reads;
    by the column names alone when none does."""
    for row in itertools.islice(rows, look):
        if isinstance(row, dict):
            m = choose_rows(columns, row, adapters)
            if m is not None:
                return m
    return choose_rows(columns, adapters=adapters)


def choose_files(paths):
    """The file adapter for a tree holding these relative paths, else None."""
    paths = list(paths)
    best, top = None, 0.0
    for m in FILE_ADAPTERS:
        s = float(m.score_tree(paths))
        if s > top:
            best, top = m, s
    return best if top >= THRESHOLD else None


def sniff_file(path):
    """The file adapter whose content sniffer takes this file (a tree's names say nothing, e.g. a folder of bare
    session logs), else None."""
    best, top = None, 0.0
    for m in FILE_ADAPTERS:
        sniff = getattr(m, "sniff", None)
        if sniff is None:
            continue
        try:
            s = float(sniff(path))
        except Exception:
            s = 0.0
        if s > top:
            best, top = m, s
    return best if top >= THRESHOLD else None


def describe(m) -> dict:
    return {"adapter": m.NAME, "cluster": m.CLUSTER, "title": m.TITLE, "lost": list(m.LOST)}


def catalog() -> list:
    """Every adapter, for a page that explains what each format keeps."""
    return [dict(describe(m), kind="rows" if m in ROW_ADAPTERS else "files") for m in ROW_ADAPTERS + FILE_ADAPTERS]


def write_run(sess, adapter, out_dir: str):
    """Convert one session into out_dir/<run_id>/. A run whose written steps differ from what its source holds
    (the adapter's expected_steps) is removed again and the reason returned."""
    from traceharness.backend.importers import session_harness
    from traceharness.backend.importers.common import convert, derive_task_id, run_id_for
    task_id = derive_task_id(sess)
    harness = session_harness(sess)
    summary = convert(sess, out_dir, task_id, harness, missing=adapter.missing(sess), run_id=run_id_for(sess, task_id))
    want = sess.extra.get("expected_steps")
    if want is not None and summary.steps != want:
        shutil.rmtree(os.path.join(out_dir, summary.run_id), ignore_errors=True)
        return None, f"steps in the source {want}, steps written {summary.steps}"
    return summary, None
