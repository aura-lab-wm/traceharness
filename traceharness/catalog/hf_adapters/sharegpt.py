"""F4: ShareGPT transcripts, [{from, value}].

`from` is system | human | user | gpt | assistant | tool | observation | function_call | function_response.
The calls live in the gpt text: `<tool_call>{"name", "arguments"}</tool_call>` blocks (Hermes; several in one
reply are parallel calls, one step each), a terminus JSON reply (LiteCoder-Terminal-SFT), or `<function=..>`
blocks; or as a `function_call` turn holding {name, arguments}. Results are `tool` / `observation` /
`function_response` turns (a turn of several `<tool_response>` blocks answers several calls, matched by name,
else in order), or the human turn right after a call.
"""
from __future__ import annotations

from traceharness.backend.importers.common import Session

from . import _base as B

NAME = "sharegpt"
CLUSTER = "F4"
TITLE = "ShareGPT from/value"
MESSAGE_COLUMNS = ("conversations", "conversation", "messages")
RESULT_FROM = ("tool", "observation", "function_response", "ipython")
#: where a column map (hf_colmap) puts each column; these rows carry no outcome column
MAP_TO = {"steps": MESSAGE_COLUMNS[0], "task": "instance_id", "run": "id"}
LOST = (
    "token counts, cost, timestamps and wall time: not in these rows",
    "the outcome: these rows carry no verdict, so pass or fail is unknown",
    "the model: these rows do not name it",
    "calls that were never answered (single-turn function-calling sets) have no execution: tool spans are unknown",
    B.STORAGE_LOST,
)


def score(columns, row=None) -> float:
    cols = set(columns)
    col = B.first(cols, MESSAGE_COLUMNS)
    if not col:
        return 0.0
    if row is None:
        return 0.3
    msgs = B.as_list(row.get(col))
    if not msgs or not all(isinstance(m, dict) for m in msgs[:12]):
        return 0.0
    return 0.9 if all("from" in m and "value" in m for m in msgs[:12]) else 0.0


def _reply(text: str) -> tuple:
    """(visible text, calls, reasoning) of one gpt turn."""
    reasoning, rest = B.split_think(text)
    if "<tool_call>" in rest:
        visible, calls = B.tool_call_blocks(rest)
        return visible, calls, reasoning
    obj = B.terminus_reply(rest)
    if obj is not None:
        visible, calls = B.terminus_call(obj)
        return visible, calls, reasoning
    calls = B.function_blocks(rest)
    if calls:
        return B.strip_function_blocks(rest), calls, reasoning
    return rest, [], reasoning


def transcript(msgs: list) -> B.Transcript:
    t = B.Transcript()
    for k, m in enumerate(msgs):
        if not isinstance(m, dict):
            raise ValueError(f"message {k} is not an object")
        who, text = m.get("from"), B.text_of(m.get("value"))
        if who == "system":
            t.system(text)
        elif who in ("gpt", "assistant"):
            t.assistant(*_reply(text))
        elif who == "function_call":
            fc = B.as_obj(text)
            if not isinstance(fc, dict) or not isinstance(fc.get("name"), str):
                raise ValueError(f"message {k}: function_call is not a named object")
            t.assistant("", [("", fc["name"], B.call_args(fc.get("arguments")))])
        elif who in RESULT_FROM or (who in ("human", "user") and t.open):
            blocks = B.tool_response_blocks(text) if who in RESULT_FROM else []
            if not blocks:
                t.result(text, where=f"message {k}")
            for name, body in blocks:                 # one turn answering several calls: one result each
                cid = next((c for c in t.open if name and t.names.get(c) == name), None)
                t.result(body, [cid] if cid else [], where=f"message {k}")
        elif who in ("human", "user"):
            t.user(text)
    t.finish()
    return t


def session(row: dict, ref: str, dataset_id: str) -> Session:
    cols = list(row)
    col = B.first(cols, MESSAGE_COLUMNS)
    msgs = B.as_list(row.get(col)) if col else None
    if not msgs:
        raise ValueError("no messages in this row")
    t = transcript(msgs)
    run = str(row.get("id") or row.get("uuid") or "")
    model = str(row.get("model") or "")
    extra = {k: str(row[k])[:120] for k in ("category", "subcategory", "task") if isinstance(row.get(k), str)}
    return Session(source="huggingface", session_id=f"{run or 'row'}@{ref}", path=f"{dataset_id}#{ref}", model=model,
                   agent="huggingface-sharegpt", events=t.events, system_prompt=t.system_prompt,
                   task_id_hint=str(row.get("instance_id") or row.get("task_id") or ""),
                   extra={"assistant_turns": t.assistant_turns, "expected_steps": t.expected_steps,
                          "unmeasured": [] if t.results or not t.calls else ["tool_spans"]},
                   run_extra=extra)


def missing(sess: Session) -> frozenset:
    return frozenset({"usage", "timestamps", "cost"} | set(sess.extra.get("unmeasured") or ()))
