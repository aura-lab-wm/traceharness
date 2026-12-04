"""F8: Inspect AI `.eval` logs. Each sample is one run; its score is the verdict.

Read through the local Inspect importer (importers/inspect_log.py), which needs the optional `inspect_ai`
package: current logs compress their members with zstd, which the standard library cannot read. Without it
every .eval file is refused with one sentence saying what to install.
"""
from __future__ import annotations

from typing import Iterator

from traceharness.backend.importers.common import Session

from . import _base as B

NAME = "inspect_eval"
CLUSTER = "F8"
TITLE = "Inspect AI .eval logs"
NEEDS = "Inspect .eval logs need the optional inspect_ai package (pip install inspect_ai)"
LOST = (
    "cost: Inspect logs record token usage, not a price",
    "the eval's other scorers are kept only as the local Inspect importer keeps them",
    B.STORAGE_LOST,
)


def available() -> bool:
    try:
        import inspect_ai  # noqa: F401
        return True
    except ImportError:
        return False


def is_unit(relpath: str) -> bool:
    return relpath.endswith(".eval")


def score_tree(paths) -> float:
    return 0.9 if any(is_unit(p) for p in paths) else 0.0


def sessions(path: str, dataset_id: str, ref: str) -> Iterator[Session]:
    if not available():
        raise RuntimeError(NEEDS)
    from traceharness.backend.importers import inspect_log
    for k, sess in enumerate(inspect_log.sessions(path)):
        sess.path = f"{dataset_id}#{ref}:{k}"
        sess.session_id = f"{sess.session_id}@{ref}:{k}"
        yield sess


def missing(sess: Session) -> frozenset:
    return frozenset({"cost"})
