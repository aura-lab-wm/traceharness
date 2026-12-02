"""F2: terminus / ReAct transcripts, where the actions are written inside the assistant text.

A `conversations` (or `messages`) column of [{role, content}] in which each assistant reply is
`<think>..</think>` (optional) and a JSON object {analysis, plan, commands: [{keystrokes, duration}],
task_complete}; the user turns after a reply are the terminal's output. Columns seen beside it: agent, model,
model_provider, date, task, episode, run_id, trial_name (Nemotron-Terminal-Corpus and its copies).

Each reply with keystrokes is one shell call (the keystrokes joined, the command list kept in its arguments);
a reply without a parsable object is a reply without a call, and the next user turn is a user message (the
harness's parsing-error notice), not an observation.
"""
from __future__ import annotations

from traceharness.backend.importers.common import Session

from . import _base as B

NAME = "terminus"
CLUSTER = "F2"
TITLE = "terminus / ReAct text actions"
MESSAGE_COLUMNS = ("conversations", "messages")
#: where a column map (hf_colmap) puts each column; these rows carry no outcome column
MAP_TO = {"steps": MESSAGE_COLUMNS[0], "task": "task", "run": "run_id"}
LOST = (
    "token counts, cost, timestamps and wall time: not in these rows",
    "the outcome: these rows carry no verdict, so pass or fail is unknown",
    "each command's duration is kept only inside the call's arguments",
    "rows that are episodes of one trial are separate runs (trial_name and episode are kept in import_extra)",
    "repeat index is 0: the trial suffix is not an attempt number",
    B.STORAGE_LOST,
)


def _assistant_texts(msgs) -> list:
    return [B.text_of(m.get("content", m.get("value"))) for m in msgs[:12]
            if isinstance(m, dict) and (m.get("role") in ("assistant", "gpt") or m.get("from") == "gpt")]


def score(columns, row=None) -> float:
    cols = set(columns)
    col = B.first(cols, MESSAGE_COLUMNS)
    if not col:
        return 0.0
    if row is None:
        return 0.6 if ({"trial_name", "episode"} & cols) or (col == "conversations" and "agent" in cols) else 0.0
    msgs = B.as_list(row.get(col))
    if not msgs or not all(isinstance(m, dict) for m in msgs[:12]):
        return 0.0
    if not any("role" in m for m in msgs[:12]):
        return 0.0
    agent = str(row.get("agent") or "")
    hits = sum(1 for t in _assistant_texts(msgs) if B.terminus_reply(B.split_think(t)[1]))
    if hits:
        return 0.95
    return 0.7 if agent.startswith("terminus") else 0.0


def transcript(msgs: list, model: str = "", roles=("role", "content")) -> B.Transcript:
    role_key, text_key = roles
    t = B.Transcript(model=model)
    for k, m in enumerate(msgs):
        if not isinstance(m, dict):
            raise ValueError(f"message {k} is not an object")
        role, text = m.get(role_key), B.text_of(m.get(text_key))
        if role in ("system",):
            t.system(text)
        elif role in ("assistant", "gpt"):
            reasoning, rest = B.split_think(text)
            obj = B.terminus_reply(rest)
            if obj is None:
                t.assistant(rest, (), reasoning)
            else:
                visible, calls = B.terminus_call(obj)
                t.assistant(visible, calls, reasoning)
        elif role in ("user", "human"):
            if t.open:
                t.result(text, where=f"message {k}")
            else:
                t.user(text)
        elif role in ("tool", "observation"):
            t.result(text, where=f"message {k}")
    t.finish()
    return t


def session(row: dict, ref: str, dataset_id: str) -> Session:
    cols = list(row)
    col = B.first(cols, MESSAGE_COLUMNS)
    msgs = B.as_list(row.get(col)) if col else None
    if not msgs:
        raise ValueError("no messages in this row")
    model = str(row.get("model") or row.get("model_name") or "")
    t = transcript(msgs, model)
    trial, episode = str(row.get("trial_name") or ""), str(row.get("episode") or "")
    run = str(row.get("run_id") or row.get("id") or "")
    extra = {k: str(row[k])[:120] for k in ("trial_name", "episode", "run_id", "model_provider", "date") if row.get(k)}
    agent = str(row.get("agent") or "terminus")
    return Session(source="huggingface", session_id=f"{trial or run or 'row'}:{episode}@{ref}", path=f"{dataset_id}#{ref}",
                   model=model, agent=agent, events=t.events, system_prompt=t.system_prompt,
                   task_id_hint=str(row.get("task") or row.get("task_id") or ""),
                   extra={"assistant_turns": t.assistant_turns, "expected_steps": t.expected_steps,
                          "unmeasured": [] if t.results or not t.calls else ["tool_spans"]},
                   run_extra=extra)


def missing(sess: Session) -> frozenset:
    return frozenset({"usage", "timestamps", "cost"} | set(sess.extra.get("unmeasured") or ()))
