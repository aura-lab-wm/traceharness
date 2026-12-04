"""F5: SWE-agent runs as rows (nebius/SWE-agent-trajectories).

Columns instance_id, model_name, target, trajectory [{role: system | user | ai, text}], exit_status,
generated_patch. Each `ai` turn is a thought plus one fenced command in SWE-agent's command language: one step,
one call, mapped onto the lab's tools the way the local `.traj` importer maps them. The `user` turns after it
are its observation, kept whole.
"""
from __future__ import annotations

import re

from traceharness.backend.importers.common import Session
from traceharness.backend.importers.swe_agent import TOOL_OVERRIDES

from . import _base as B

NAME = "swe_agent"
CLUSTER = "F5"
TITLE = "SWE-agent role/text rows"
COLUMNS = ("instance_id", "model_name", "target", "trajectory", "exit_status", "generated_patch")
REPEAT_COLUMNS = ("run_index", "repeat_index", "attempt")
#: where a column map (hf_colmap) puts each column; these rows carry no run id column
MAP_TO = {"steps": "trajectory", "task": "instance_id", "outcome": "target"}
LOST = (
    "token counts and cost: not recorded by this dataset, so unknown (never 0)",
    "timestamps and wall time",
    "the system prompt is kept only as a hash and a length",
    "repeat index is 0 unless a run_index column is recorded",
    B.STORAGE_LOST,
)


def score(columns, row=None) -> float:
    cols = set(columns)
    if all(c in cols for c in COLUMNS):
        return 1.0
    if "trajectory" in cols and row is not None:
        traj = B.as_list(row.get("trajectory"))
        if traj and all(isinstance(t, dict) for t in traj[:8]) and any(t.get("role") == "ai" for t in traj[:8]):
            return 0.9
    return 0.0


def _call(cmd: str, thought: str, open_file: str) -> tuple:
    """(name, args, open file after it) of one SWE-agent command."""
    from traceharness.core.real_traj import classify_command
    kind = classify_command(cmd)
    head = re.split(r"\s+", cmd, maxsplit=1)[0] if cmd else ""
    if kind == "view":
        m = re.match(r"^(open|cat|head|tail|less)\s+(\S+)", cmd)
        if m:
            open_file = m.group(2)
        return "open", {"path": open_file or cmd}, open_file
    if kind == "edit":
        m = re.match(r"^create\s+(\S+)", cmd)
        if m:
            return "create", {"path": m.group(1), "content": ""}, m.group(1)
        return (head if head in TOOL_OVERRIDES else "edit"), {"path": open_file or "(open file)", "old_str": cmd[:200], "new_str": ""}, open_file
    if kind == "search":
        return (head if head in TOOL_OVERRIDES else "search_dir"), {"path": ".", "pattern": cmd[:200]}, open_file
    if kind == "submit":
        return "submit", {"summary": thought[:200]}, open_file
    return "bash", {"command": cmd}, open_file


def transcript(traj: list) -> B.Transcript:
    from traceharness.core.real_traj import extract_command
    t = B.Transcript()
    open_file = ""
    seen_task = False
    for k, e in enumerate(traj):
        if not isinstance(e, dict):
            raise ValueError(f"turn {k} is not an object")
        role, text = e.get("role"), e.get("text") if isinstance(e.get("text"), str) else B.text_of(e.get("content"))
        if role == "system":
            t.system(text)
        elif role == "ai":
            cmd = extract_command(text)
            thought = text.split("```")[0].strip()
            name, args, open_file = _call(cmd, thought, open_file)
            t.assistant(thought, [("", name, args)])
        elif role == "user":
            if t.open:
                t.result(text, where=f"turn {k}")
            elif not seen_task:
                t.user(text)
                seen_task = True
            else:
                t.user(text)
    t.finish()
    return t


def session(row: dict, ref: str, dataset_id: str) -> Session:
    from traceharness.core.real_traj import normalize_outcome
    traj = B.as_list(row.get("trajectory"))
    if not traj:
        raise ValueError("no trajectory in this row")
    t = transcript(traj)
    inst = re.sub(r"[^A-Za-z0-9._@+=-]", "_", str(row.get("instance_id") or ""))[:120]
    rc = B.first(row, REPEAT_COLUMNS)
    rep = B.index_of(row.get(rc)) if rc else None
    passed = normalize_outcome(row.get("target"))
    return Session(source="huggingface", session_id=f"{inst or 'row'}@{ref}", path=f"{dataset_id}#{ref}",
                   model=str(row.get("model_name") or ""), agent="swe-agent", events=t.events,
                   system_prompt=t.system_prompt, task_id_hint=inst,
                   hidden_pass=passed, outcome_source="dataset column target" if passed is not None else "",
                   exit_status=str(row.get("exit_status") or ""), patch=str(row.get("generated_patch") or ""),
                   repeat_index=rep or 0,
                   extra={"assistant_turns": t.assistant_turns, "expected_steps": t.expected_steps,
                          "tool_overrides": TOOL_OVERRIDES, "touched_from_patch": True},
                   run_extra={"repeat_source": "dataset"} if rep is not None else {})


def missing(sess: Session) -> frozenset:
    return frozenset({"usage", "timestamps", "cost"})
