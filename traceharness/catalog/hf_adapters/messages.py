"""F1: OpenAI-style chat messages, one run per row.

A `messages` (or `trajectory`) column holding [{role, content, tool_calls?, reasoning_content?}], as a list or as
a JSON / Python-literal string. Read: parallel tool_calls (one step per call), tool_calls as a list or a string,
flat {name, arguments} calls, `<function=..>` blocks in the text, the legacy `function_call` / role `function`,
results as role `tool` / `function` (matched by tool_call_id(s), else the oldest open call) or, after a call, as a
`user` message (SWE-smith's "OBSERVATION:" turns). Seen in SWE-smith, SWE-rebench-openhands, Open-SWE-Traces,
Nemotron-SFT-SWE, Toucan, mimo traces, unified-agent-trajectories and jupyter-agent.
"""
from __future__ import annotations

from traceharness.backend.importers.common import Session

from . import _base as B

NAME = "messages"
CLUSTER = "F1"
TITLE = "OpenAI-style messages"
MESSAGE_COLUMNS = ("messages", "trajectory")
TASK_COLUMNS = ("instance_id", "task_id", "problem_id")
RUN_COLUMNS = ("trajectory_id", "traj_id", "run_id", "session_id", "uuid", "id")
OUTCOME_COLUMNS = ("resolved", "target", "success", "passed", "score", "reward")
MODEL_PATHS = ("model", "model_name", "metadata.model", "metadata.model_name", "metadata.teacher_model.name")
HARNESS_PATHS = ("harness", "scaffold", "metadata.agent_harness", "metadata.harness")
REPEAT_PATHS = ("run_index", "repeat_index", "attempt", "try_id", "metadata.try_id", "metadata.run_index")
PATCH_COLUMNS = ("patch", "model_patch", "generated_patch")
EXIT_COLUMNS = ("exit_status", "termination_reason")
#: where a column map (hf_colmap) puts each column: the first name read for it
MAP_TO = {"steps": MESSAGE_COLUMNS[0], "task": TASK_COLUMNS[0], "run": RUN_COLUMNS[0], "outcome": OUTCOME_COLUMNS[0]}
LOST = (
    "token counts per call: none of these datasets records them; a run total is kept when metadata.usage states one",
    "timestamps and wall time",
    "cost",
    "the tools schema column",
    "a fractional score or reward is kept as a number (import_extra.score); pass or fail then stays unknown",
    "repeat index is 0 unless a run_index / try_id is recorded",
    B.STORAGE_LOST,
)


def score(columns, row=None) -> float:
    cols = set(columns)
    col = B.first(cols, MESSAGE_COLUMNS)
    if not col:
        return 0.0
    if row is None:
        return 0.8 if col == "messages" else 0.5
    msgs = B.as_list(row.get(col))
    if not msgs or not all(isinstance(m, dict) for m in msgs[:20]):
        return 0.0
    if not any("role" in m for m in msgs[:20]):
        return 0.0
    return 0.9


def _calls(m: dict, k: int) -> list:
    """(id, name, args) of one assistant message. A tool_calls that is present but malformed raises ValueError."""
    raw = m.get("tool_calls")
    if isinstance(raw, str):
        parsed = B.as_list(raw)
        if parsed is None:
            if raw.strip() in ("", "null", "None", "[]"):
                parsed = []
            else:
                raise ValueError("tool_calls is a string that is not a list")
        raw = parsed
    elif raw is not None and not isinstance(raw, list):
        raise ValueError("tool_calls is neither a list nor a string")
    out = []
    for tc in raw or []:
        if not isinstance(tc, dict):
            raise ValueError("a tool_calls entry is not an object")
        fn = tc.get("function") if isinstance(tc.get("function"), dict) else tc
        name = fn.get("name")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("a tool_calls entry has no name")
        out.append((str(tc.get("id") or ""), name, B.call_args(fn.get("arguments", fn.get("args")))))
    if out:
        return out
    legacy = m.get("function_call")
    if legacy not in (None, "", "null"):
        fc = B.as_obj(legacy)
        if not isinstance(fc, dict) or not isinstance(fc.get("name"), str):
            raise ValueError("function_call is not a named object")
        return [("", fc["name"], B.call_args(fc.get("arguments")))]
    return B.function_blocks(B.text_of(m.get("content")))


def _call_ids(m: dict) -> list:
    ids = m.get("tool_call_ids", m.get("tool_call_id"))
    if isinstance(ids, str):
        ids = B.as_list(ids) or [ids]
    return [str(i) for i in ids] if isinstance(ids, list) else []


def transcript(msgs: list, model: str = "") -> B.Transcript:
    t = B.Transcript(model=model)
    for k, m in enumerate(msgs):
        if not isinstance(m, dict):
            raise ValueError(f"message {k} is not an object")
        role, text = m.get("role"), B.text_of(m.get("content"))
        if role == "system":
            t.system(text)
        elif role == "assistant":
            calls = _calls(m, k)
            reasoning = m.get("reasoning_content")
            reasoning = reasoning if isinstance(reasoning, str) and reasoning not in ("null", "None") else ""
            visible = B.strip_function_blocks(text) if calls and not m.get("tool_calls") and "<function=" in text else text
            t.assistant(visible, calls, reasoning)
        elif role in ("tool", "function") or (role == "user" and t.open):
            t.result(text, _call_ids(m), where=f"message {k}")
        elif role == "user":
            t.user(text)
    t.finish()
    return t


def session(row: dict, ref: str, dataset_id: str) -> Session:
    cols = list(row)
    col = B.first(cols, MESSAGE_COLUMNS)
    msgs = B.as_list(row.get(col)) if col else None
    if not msgs:
        raise ValueError("no messages in this row")
    model = str(B.pick(row, *MODEL_PATHS) or "")
    card = "" if model else card_model(dataset_id)
    t = transcript(msgs, model)
    task = str(row.get(B.first(cols, TASK_COLUMNS)) or "")
    run = str(row.get(B.first(cols, RUN_COLUMNS)) or "")
    oc = B.first(cols, OUTCOME_COLUMNS)
    passed, sc = B.verdict(row.get(oc)) if oc else (None, None)
    rep = B.index_of(B.pick(row, *REPEAT_PATHS))
    harness = B.pick(row, *HARNESS_PATHS)
    version = B.pick(row, "harness_version", "metadata.harness_version")
    totals = B.usage_totals(B.pick(row, "metadata.usage", "usage"))
    extra = {"model_source": "dataset card"} if card else {}
    if sc is not None:
        extra["score"] = sc
        extra["score_column"] = oc
    if rep is not None:
        extra["repeat_source"] = "dataset"
    if totals:
        extra["usage_source"] = "dataset metadata.usage (run total)"
    provider = B.pick(row, "model_provider", "metadata.model_provider")
    if provider:
        extra["model_provider"] = str(provider)[:80]
    ec, pc = B.first(cols, EXIT_COLUMNS), B.first(cols, PATCH_COLUMNS)
    return Session(source="huggingface", session_id=f"{run or task or 'row'}@{ref}", path=f"{dataset_id}#{ref}",
                   model=model or card, agent=str(harness) if harness else "huggingface-messages",
                   agent_version=str(version) if version and str(version) != "not_recorded" else "",
                   events=t.events, system_prompt=t.system_prompt, task_id_hint=task,
                   hidden_pass=passed, outcome_source=f"dataset column {oc}" if passed is not None else "",
                   exit_status=str(row.get(ec) or "") if ec else "", patch=str(row.get(pc) or "") if pc else "",
                   repeat_index=rep or 0, usage_totals=totals,
                   extra={"assistant_turns": t.assistant_turns, "expected_steps": t.expected_steps,
                          "unmeasured": [] if t.results or not t.calls else ["tool_spans"]},
                   run_extra=extra)


def card_model(dataset_id: str) -> str:
    """The model the dataset card names, as the catalog records it (hf_import.card_model), else ""."""
    from traceharness.catalog import hf as catalog
    entry = catalog.get(dataset_id) or {}
    return str((entry.get("hf_import") or {}).get("card_model") or "")


def missing(sess: Session) -> frozenset:
    """Capabilities this run's source did not record."""
    gaps = {"timestamps", "cost"}
    if not sess.usage_totals:
        gaps.add("usage")
    return frozenset(gaps | set(sess.extra.get("unmeasured") or ()))
