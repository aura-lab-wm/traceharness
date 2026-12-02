"""A column map: which columns of an unfamiliar table hold the steps, the task, the run id and the outcome.

    check(value)                      -> the map, HFError for a bad one
    check_columns(colmap, columns)    -> HFError when the table has no such column
    Mapped(m, colmap)                 -> row adapter m reading rows remapped first (NAME, score, session, missing)
    choose(colmap, columns, rows, adapter=None) -> the mapped adapter for a table, or None

{"steps": "chat", "outcome": "is_correct"}: before an adapter scores or converts a row, a copy of the row gets
row["chat"] under the column the adapter reads its steps from (its MAP_TO), and row["is_correct"] under its
outcome column. The source row is not changed. An adapter that reads no column for a key (the outcome of
terminus or ShareGPT rows, the run id of SWE-agent rows) gets the mapped value set on the session it reads.
"""
from __future__ import annotations

import dataclasses

from . import hf_adapters as A
from . import hf_fetch as F

KEYS = ("steps", "task", "run", "outcome")
MAX_CHARS = 128


def check(value) -> dict:
    """{key: column} with keys from KEYS ("steps" required) and column names of 1 to 128 characters."""
    if not isinstance(value, dict):
        raise F.HFError('columns must be an object such as {"steps": "chat", "outcome": "is_correct"}')
    bad = sorted(str(k)[:40] for k in value if k not in KEYS)
    if bad:
        raise F.HFError("unknown column map key " + ", ".join(bad) + "; known: " + ", ".join(KEYS))
    if "steps" not in value:
        raise F.HFError('the column map needs "steps": the column that holds the steps')
    for k, v in value.items():
        if not isinstance(v, str) or not v or len(v) > MAX_CHARS:
            raise F.HFError(f"columns.{k} must be a column name of 1 to {MAX_CHARS} characters")
    return {k: value[k] for k in KEYS if k in value}


def check_columns(colmap: dict, columns) -> None:
    """Refuse a map naming a column the table does not have. No columns known: nothing to check."""
    have = set(columns or ())
    gone = [c for c in colmap.values() if c not in have]
    if have and gone:
        raise F.HFError("this dataset has no column " + ", ".join(sorted(set(gone))) + ". Columns found: "
                        + ", ".join(sorted(have)[:40]))


class Mapped:
    """Row adapter `m` reading rows whose mapped columns are copied under the names it reads."""

    def __init__(self, m, colmap: dict):
        self.m, self.colmap = m, dict(colmap)
        self.NAME, self.CLUSTER, self.TITLE, self.LOST = m.NAME, m.CLUSTER, m.TITLE, m.LOST
        self.to = {k: m.MAP_TO[k] for k in self.colmap if k in m.MAP_TO}

    def remap(self, row: dict) -> dict:
        return {**row, **{self.to[k]: row[c] for k, c in self.colmap.items() if k in self.to and c in row}}

    def columns(self, columns) -> list:
        have = set(columns)
        return sorted(have | {self.to[k] for k, c in self.colmap.items() if k in self.to and c in have})

    def score(self, columns, row=None) -> float:
        return self.m.score(self.columns(columns), None if row is None else self.remap(row))

    def session(self, row: dict, ref: str, dataset_id: str):
        sess = self.m.session(self.remap(row), ref, dataset_id)
        oc, rc = self.colmap.get("outcome"), self.colmap.get("run")
        fix = {}
        if oc in row and "outcome" not in self.to:
            passed, sc = A._base.verdict(row[oc])
            fix["hidden_pass"] = passed
            if sc is not None:
                fix["run_extra"] = dict(sess.run_extra, score=sc, score_column=oc)
        if oc in row and fix.get("hidden_pass", sess.hidden_pass) is not None:
            fix["outcome_source"] = f"dataset column {oc}"
        if oc in row and "score_column" in sess.run_extra:
            fix["run_extra"] = dict(sess.run_extra, score_column=oc)
        if rc and "run" not in self.to and row.get(rc) not in (None, ""):
            fix["session_id"] = f"{str(row[rc])[:120]}@{ref}"
        return dataclasses.replace(sess, **fix) if fix else sess

    def missing(self, sess) -> frozenset:
        return self.m.missing(sess)


def choose(colmap: dict, columns, rows, adapter=None):
    """The row adapter `adapter` names, else the one that reads these rows once remapped; mapped, or None."""
    if adapter is not None:
        m = A.BY_NAME.get(adapter)
        if m not in A.ROW_ADAPTERS:
            raise F.HFError("a column map is for row tables; choose a row format: " + ", ".join(x.NAME for x in A.ROW_ADAPTERS))
        return Mapped(m, colmap)
    return A.choose_table(columns, rows, adapters=[Mapped(m, colmap) for m in A.ROW_ADAPTERS])
