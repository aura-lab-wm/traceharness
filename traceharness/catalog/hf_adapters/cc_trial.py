"""F6: Claude Code session JSONL with a sidecar `result.json` (routerbench-style trial folders).

The transcript (a session JSONL, or `--output-format stream-json`) is read by the local Claude Code importer
(importers/claude_code.py). The folder's result.json, or a run folder's metadata.json, gives what the transcript
cannot: the task id (task_id / instance_id) and the verdict (resolved, grade.resolved, or overall pass / fail). Its token totals are kept for reference only; the per-message usage in the transcript is what
the run's tokens are summed from.
"""
from __future__ import annotations

import json
import os
from typing import Iterator, Optional

from traceharness.backend.importers.common import Session

from . import _base as B

NAME = "cc_trial"
CLUSTER = "F6"
TITLE = "Claude Code JSONL + result.json"
VERDICTS = {"pass": True, "passed": True, "fail": False, "failed": False}
LOST = (
    "cost: unknown unless result.json states a positive cost",
    "the sidecar's own step and token counts are kept in import_extra, not used",
    "subagent (sidechain) steps stay in their own transcript, as the local importer reads them",
    "repeat index is 0: trial folders carry no attempt number",
    B.STORAGE_LOST,
)


def is_unit(relpath: str) -> bool:
    return relpath.endswith(".jsonl") and "/sessions/" not in "/" + relpath


def score_tree(paths) -> float:
    paths = list(paths)
    js = [p for p in paths if p.endswith(".jsonl")]
    if not js:
        return 0.0
    dirs = {os.path.dirname(p) for p in paths if os.path.basename(p) == "result.json"}
    paired = [p for p in js if os.path.dirname(p) in dirs]
    if paired and any(os.path.basename(p) in ("transcript.jsonl",) for p in paired):
        return 0.8
    return 0.5 if paired else 0.0


def _stream_json(path: str) -> bool:
    """Claude Code's `--output-format stream-json`: the first record is {"type": "system", "subtype": "init"}."""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            first = json.loads(f.readline(64 * 1024) or "null")
    except (OSError, ValueError):
        return False
    return isinstance(first, dict) and first.get("type") == "system" and first.get("subtype") == "init"


def sniff(path: str) -> float:
    from traceharness.backend.importers import claude_code
    if _stream_json(path):
        return 0.9
    try:
        return float(claude_code.sniff(path))
    except Exception:
        return 0.0


def _read(p: str) -> Optional[dict]:
    if not os.path.isfile(p) or os.path.getsize(p) > 32 * 1024 * 1024:
        return None
    try:
        with open(p, encoding="utf-8") as f:
            v = json.load(f)
    except (OSError, ValueError):
        return None
    return v if isinstance(v, dict) else None


def _result(path: str) -> Optional[dict]:
    """result.json beside the transcript, else metadata.json beside it or one folder up (a run folder holding
    prediction/trajectory.jsonl)."""
    here = os.path.dirname(os.path.abspath(path))
    for p in (os.path.join(here, "result.json"), os.path.join(here, "metadata.json"),
              os.path.join(os.path.dirname(here), "metadata.json")):
        v = _read(p)
        if v is not None:
            return v
    return None


def sessions(path: str, dataset_id: str, ref: str) -> Iterator[Session]:
    from traceharness.backend.importers import claude_code
    if sniff(path) < 0.5:
        raise ValueError("not a Claude Code session file")
    sess = claude_code.parse_file(path)
    if sess is None:
        raise ValueError("the Claude Code session holds no conversation")
    res = _result(path) or {}
    task = res.get("task_id") or res.get("instance_id") or res.get("task_name")
    if isinstance(task, str) and task.strip():
        sess.task_id_hint = task.strip()[:160]
    for key, why in (("resolved", "sidecar resolved"), ("grade.resolved", "sidecar grade.resolved"), ("overall", "sidecar overall")):
        value = B.pick(res, key)
        passed, _ = B.verdict(VERDICTS.get(value.strip().lower(), value) if isinstance(value, str) else value)
        if passed is not None and sess.hidden_pass is None:
            sess.hidden_pass, sess.outcome_source = passed, why
            break
    cost = res.get("cost_usd")
    if isinstance(cost, (int, float)) and not isinstance(cost, bool) and cost > 0:
        sess.cost_usd = float(cost)
    sess.path = f"{dataset_id}#{ref}"
    sess.session_id = f"{sess.session_id}@{ref}"
    sess.run_extra = {k: res[k] for k in ("benchmark", "scaffold", "steps", "prompt_tokens", "completion_tokens", "outcome")
                      if isinstance(res.get(k), (str, int, float)) and not isinstance(res.get(k), bool)}
    if isinstance(res.get("model"), str) and not sess.model:
        sess.model = res["model"]
    yield sess


def missing(sess: Session) -> frozenset:
    return frozenset(set() if sess.cost_usd is not None else {"cost"})
