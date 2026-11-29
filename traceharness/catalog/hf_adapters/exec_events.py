"""F7: exec JSON event streams (`codex exec --json` style), one `trajectory.jsonl` per run.

Events: thread.started {thread_id}, turn.started, item.started / item.completed {item: {id, type: agent_message |
reasoning | command_execution | file_change | mcp_tool_call | web_search | todo_list | error, ...}},
turn.completed {usage: {input_tokens, cached_input_tokens, output_tokens, ...}}. Only completed items are read.
Beside it: metadata.json (run_id, task_id, model, harness, target / preservation / overall verdicts) and
result.json (per-phase workflow verdicts, kept out).
"""
from __future__ import annotations

import json
import os
from typing import Iterator, Optional

from traceharness.backend.importers.common import Session

from . import _base as B

NAME = "exec_events"
CLUSTER = "F7"
TITLE = "exec JSON event stream"
MAX_LINES = 2_000_000
VERDICTS = {"pass": True, "passed": True, "fail": False, "failed": False}
LOST = (
    "token counts per call: the stream records them per turn, so the run's total is kept and each call's is unknown",
    "timestamps and wall time: the events carry none",
    "cost",
    "todo_list items and per-phase workflow verdicts in result.json are not stored",
    "a stream with no metadata.json beside it (an evaluation agent's run under evaluation/<workflow>/) keeps its "
    "task, model and verdict unknown: the run folder's metadata.json describes the agent it evaluated",
    "repeat index is 0",
    B.STORAGE_LOST,
)


def is_unit(relpath: str) -> bool:
    return os.path.basename(relpath) == "trajectory.jsonl" or relpath.endswith(".events.jsonl")


def score_tree(paths) -> float:
    paths = list(paths)
    if not any(is_unit(p) for p in paths):
        return 0.0
    names = {os.path.basename(p) for p in paths}
    return 0.9 if "metadata.json" in names else 0.6


def sniff(path: str) -> float:
    """A stream that starts with thread.started (or turn.started), whatever the file is called."""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            first = json.loads(f.readline(64 * 1024) or "null")
    except (OSError, ValueError):
        return 0.0
    return 0.9 if isinstance(first, dict) and first.get("type") in ("thread.started", "turn.started") else 0.0


def _side(path: str, name: str) -> dict:
    p = os.path.join(os.path.dirname(os.path.abspath(path)), name)
    try:
        if os.path.getsize(p) > 32 * 1024 * 1024:
            return {}
        with open(p, encoding="utf-8") as f:
            v = json.load(f)
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def _events(path: str) -> Iterator[dict]:
    with open(path, encoding="utf-8", errors="replace") as f:
        for n, line in enumerate(f):
            if n >= MAX_LINES:
                raise ValueError("more than 2,000,000 events in one run")
            line = line.strip()
            if not line:
                continue
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if isinstance(e, dict):
                yield e


def _add(total: Optional[dict], u: dict) -> dict:
    total = dict(total or {})
    for k in ("input_tokens", "output_tokens", "cached_input_tokens", "cache_write_input_tokens", "reasoning_output_tokens"):
        n = B.count(u.get(k))
        if n is not None:
            total[k] = total.get(k, 0) + n
    return total


def sessions(path: str, dataset_id: str, ref: str) -> Iterator[Session]:
    meta = _side(path, "metadata.json")
    t = B.Transcript(model=str(meta.get("model") or ""), lenient=True)
    thread, usage, started, n_err = "", None, False, 0
    for e in _events(path):
        kind = e.get("type")
        if kind == "thread.started":
            thread = str(e.get("thread_id") or "")
            started = True
        elif kind == "turn.completed" and isinstance(e.get("usage"), dict):
            usage = _add(usage, e["usage"])
        elif kind == "item.completed" and isinstance(e.get("item"), dict):
            it = e["item"]
            typ, iid = it.get("type"), str(it.get("id") or "")
            if typ == "agent_message":
                t.assistant(B.text_of(it.get("text")))
            elif typ == "reasoning":
                t.assistant("", (), B.text_of(it.get("text")))
            elif typ == "command_execution":
                t.assistant("", [(iid, "exec_command", {"command": str(it.get("command") or "")})])
                code = it.get("exit_code")
                ok = None if not isinstance(code, int) or isinstance(code, bool) else code == 0
                t.result(B.text_of(it.get("aggregated_output")), [iid], ok=ok)
            elif typ == "file_change":
                changes = [c for c in it.get("changes") or [] if isinstance(c, dict)]
                path0 = str(changes[0].get("path") or "") if changes else ""
                t.assistant("", [(iid, "apply_patch", {"path": path0, "changes": changes[:50]})])
                t.result(str(it.get("status") or ""), [iid], ok=(it.get("status") == "completed") if it.get("status") else None)
            elif typ == "mcp_tool_call":
                name = f"mcp__{it.get('server') or 'server'}__{it.get('tool') or 'tool'}"
                args = it.get("arguments") if isinstance(it.get("arguments"), dict) else {}
                t.assistant("", [(iid, name, args)])
                t.result(B.text_of(it.get("result") or it.get("error") or ""), [iid])
            elif typ == "web_search":
                t.assistant("", [(iid, "web_search", {"query": str(it.get("query") or "")})])
                t.result("", [iid])
            elif typ == "error":
                n_err += 1
    if not started:
        raise ValueError("not an exec event stream (no thread.started)")
    t.finish()
    totals = None
    if usage and "input_tokens" in usage and "output_tokens" in usage:
        totals = {"input_tokens": usage["input_tokens"], "output_tokens": usage["output_tokens"]}
        if "cached_input_tokens" in usage:
            totals["cache_read_input_tokens"] = usage["cached_input_tokens"]
        if "cache_write_input_tokens" in usage:
            totals["cache_creation_input_tokens"] = usage["cache_write_input_tokens"]
    overall = str(meta.get("overall") or "").strip().lower()
    passed = VERDICTS.get(overall)
    extra = {k: str(meta[k])[:80] for k in ("run_id", "harness", "effort", "target", "preservation", "overall", "set")
             if isinstance(meta.get(k), (str, int))}
    if n_err:
        extra["error_items"] = n_err
    if usage and "reasoning_output_tokens" in usage:
        extra["reasoning_output_tokens"] = usage["reasoning_output_tokens"]
    yield Session(source="huggingface", session_id=f"{meta.get('run_id') or thread or 'run'}@{ref}", path=f"{dataset_id}#{ref}",
                  model=str(meta.get("model") or ""), agent=str(meta.get("harness") or "exec-events"),
                  events=t.events, task_id_hint=str(meta.get("task_id") or ""),
                  hidden_pass=passed, outcome_source="metadata.json overall" if passed is not None else "",
                  exit_status=str(meta.get("prediction_status") or ""), usage_totals=totals,
                  extra={"assistant_turns": t.assistant_turns, "expected_steps": t.expected_steps},
                  run_extra=extra)


def missing(sess: Session) -> frozenset:
    gaps = {"timestamps", "cost"}
    if not sess.usage_totals:
        gaps.add("usage")
    return frozenset(gaps)
