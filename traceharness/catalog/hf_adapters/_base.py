"""Shared pieces of the dataset adapters: reading loose cells, and a transcript builder.

The builder counts the steps `importers.common.convert` will write for the events it emits (one per tool call,
one per reply that called no tool), so a writer can check that a stored run has every step of its source.
"""
from __future__ import annotations

import ast
import hashlib
import json
import re
from typing import Iterable, Optional

from traceharness.backend.importers.common import Event

#: kept by every adapter in the stored run only in part (see importers.common.convert)
STORAGE_LOST = ("long texts are cut where they are stored: 400-character previews in the ledger, "
                "1,500 (tool output) to 4,000 (user text) characters in messages.json")


def as_obj(v):
    """A list or dict given as itself, as a JSON string or as a Python-literal string; anything else unchanged.
    Never executes anything (ast.literal_eval reads literals only)."""
    if isinstance(v, str) and v[:1] in "[{":
        try:
            return json.loads(v)
        except ValueError:
            try:
                return ast.literal_eval(v)
            except (ValueError, SyntaxError, MemoryError, RecursionError):
                return v
    return v


def as_list(v) -> Optional[list]:
    v = as_obj(v)
    return v if isinstance(v, list) else None


def as_dict(v) -> dict:
    v = as_obj(v)
    return v if isinstance(v, dict) else {}


def text_of(content) -> str:
    """Message content as text: a string, a list of parts ({type: text, text}) or such a list written as a string."""
    if isinstance(content, str):
        if content[:2] == "[{":
            parts = as_list(content)
            if parts and all(isinstance(p, dict) for p in parts):
                return text_of(parts)
        return content
    if content is None:
        return ""
    if isinstance(content, list):
        out = []
        for p in content:
            if isinstance(p, dict):
                out.append(str(p["text"]) if isinstance(p.get("text"), str) else
                           str(p["content"]) if isinstance(p.get("content"), str) else "")
            elif isinstance(p, str):
                out.append(p)
        return "\n".join(x for x in out if x)
    return json.dumps(content, ensure_ascii=False, default=str)


def call_args(args) -> dict:
    """A call's arguments as an object. A string must be a JSON object (an empty one is {}); anything else that is
    not an object raises ValueError, so a malformed call costs its row instead of being approximated."""
    if isinstance(args, str):
        try:
            args = json.loads(args) if args.strip() else {}
        except ValueError:
            raise ValueError("a tool call's arguments are not a JSON object") from None
    if args is None:
        return {}
    if not isinstance(args, dict):
        raise ValueError("a tool call's arguments are not an object")
    return args


def verdict(v) -> tuple:
    """(pass, score). pass is True / False for a stated outcome (a boolean, 0 or 1, or the strings true / false /
    1 / 0 in any case), else None. score keeps any other number (a fractional reward), else None."""
    from traceharness.core.real_traj import normalize_outcome
    ok = normalize_outcome(v)
    if ok is not None:
        return ok, None
    if isinstance(v, str):
        try:
            v = float(v.strip())
        except ValueError:
            return None, None
        ok = normalize_outcome(v)
        if ok is not None:
            return ok, None
    if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v:
        return None, float(v)
    return None, None


def count(v) -> Optional[int]:
    """A recorded whole count, else None."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)) and v >= 0 and v == v:
        return int(v)
    if isinstance(v, str) and v.strip().isdigit():
        return int(v.strip())
    return None


_DIGITS = re.compile(r"(\d+)\s*$")


def index_of(v) -> Optional[int]:
    """A repeat index as the dataset numbers it: an int, or the trailing digits of a label such as try_003."""
    n = count(v)
    if n is not None:
        return n
    if isinstance(v, str):
        m = _DIGITS.search(v)
        if m and len(m.group(1)) <= 6:
            return int(m.group(1))
    return None


def first(cols, options):
    return next((c for c in options if c in cols), None)


def pick(row: dict, *paths: str):
    """The first non-empty value at one of the dotted paths (a nested dict may be a JSON or literal string)."""
    for path in paths:
        cur = row
        for part in path.split("."):
            cur = as_dict(cur).get(part) if not isinstance(cur, dict) else cur.get(part)
            if cur is None:
                break
        if cur not in (None, "", [], {}):
            return cur
    return None


def usage_totals(u) -> Optional[dict]:
    """Run totals from a usage record that states both input and output tokens, else None."""
    u = as_dict(u)
    inp, out = count(u.get("input_tokens", u.get("prompt_tokens"))), count(u.get("output_tokens", u.get("completion_tokens")))
    if inp is None or out is None:
        return None
    t = {"input_tokens": inp, "output_tokens": out}
    cr = count(u.get("cache_read_input_tokens", u.get("cache_read_tokens", u.get("cached_input_tokens"))))
    cw = count(u.get("cache_creation_input_tokens", u.get("cache_write_tokens", u.get("cache_write_input_tokens"))))
    if cr is not None:
        t["cache_read_input_tokens"] = cr
    if cw is not None:
        t["cache_creation_input_tokens"] = cw
    return t


# ------------------------------------------------------------------ calls written inside assistant text
_FUNC = re.compile(r"<function=([A-Za-z0-9_.:-]+)>(.*?)</function>", re.S)
_PARAM = re.compile(r"<parameter=([A-Za-z0-9_.:-]+)>(.*?)</parameter>", re.S)
_TOOL_CALL = re.compile(r"<tool_call>\s*(.*?)\s*</tool_call>", re.S)
_ESCAPED_EDGES = re.compile(r"^(?:\\n|\s)+|(?:\\n|\s)+$")      # a block written with literal "\n" around it
_THINK = re.compile(r"<think>(.*?)</think>", re.S)
_TOOL_RESPONSE = re.compile(r"<tool_response>\s*(.*?)\s*</tool_response>", re.S)


def tool_response_blocks(text: str) -> list:
    """(name or None, text) of each `<tool_response>` block (Hermes answers parallel calls in one turn)."""
    out = []
    for body in _TOOL_RESPONSE.findall(text):
        obj = as_obj(body)
        out.append((obj.get("name") if isinstance(obj, dict) and isinstance(obj.get("name"), str) else None, body))
    return out


def function_blocks(text: str) -> list:
    """`<function=NAME><parameter=KEY>..` blocks (OpenHands' text format) as (id, name, args)."""
    return [("", name, {k: v.strip("\n") for k, v in _PARAM.findall(body)}) for name, body in _FUNC.findall(text)]


def strip_function_blocks(text: str) -> str:
    return _FUNC.sub("", text).strip()


def tool_call_blocks(text: str) -> tuple:
    """`<tool_call>{"name", "arguments"}</tool_call>` blocks (Hermes) -> (text without them, [(id, name, args)]).
    A block that is not a named JSON object raises ValueError."""
    calls = []
    for body in _TOOL_CALL.findall(text):
        obj = as_obj(_ESCAPED_EDGES.sub("", body))
        if isinstance(obj, dict) and "name" not in obj and isinstance(obj.get("arguments"), dict) and "name" in obj["arguments"]:
            raise ValueError("a <tool_call> block names its tool inside its arguments, not beside them")
        if not isinstance(obj, dict) or not isinstance(obj.get("name"), str):
            raise ValueError("a <tool_call> block is not a named JSON object")
        calls.append(("", obj["name"], call_args(obj.get("arguments", obj.get("parameters")))))
    return _TOOL_CALL.sub("", text).strip(), calls


def split_think(text: str) -> tuple:
    """(reasoning inside <think>..</think>, the rest)."""
    reasoning = "\n".join(x.strip() for x in _THINK.findall(text))
    return reasoning, _THINK.sub("", text).strip()


def terminus_reply(text: str) -> Optional[dict]:
    """The JSON object a terminus-style agent answers with ({analysis, plan, commands, task_complete}), or None
    when the reply holds no such object (the harness then answers with a parsing error)."""
    s = text.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*|\s*```$", "", s)
    a, b = s.find("{"), s.rfind("}")
    if a < 0 or b <= a:
        return None
    try:
        obj = json.loads(s[a:b + 1])
    except ValueError:
        return None
    if not isinstance(obj, dict) or not isinstance(obj.get("commands"), list):
        return None
    return obj


def terminus_call(obj: dict) -> tuple:
    """(visible text, [(id, name, args)]) of one terminus reply: its keystrokes as one shell call."""
    keys, cmds = [], []
    for c in obj.get("commands") or []:
        if isinstance(c, dict) and isinstance(c.get("keystrokes"), str):
            keys.append(c["keystrokes"])
            cmds.append({"keystrokes": c["keystrokes"], "duration": c.get("duration")})
        elif isinstance(c, str):
            keys.append(c)
            cmds.append({"keystrokes": c, "duration": None})
    visible = "\n".join(str(obj[k]) for k in ("analysis", "plan") if isinstance(obj.get(k), str) and obj[k].strip())
    if obj.get("task_complete") is True:
        visible = (visible + "\n" if visible else "") + "(marked the task complete)"
    calls = [("", "bash", {"command": "".join(keys), "keystrokes": cmds})] if keys else []
    return visible, calls


# ------------------------------------------------------------------ the transcript builder
class Transcript:
    """Events for importers.common.convert, plus the number of steps convert will write for them.

    One step per tool call; one per reply that called no tool. A reply without a call that the conversation goes
    on after (a user message follows) is closed with a `turn_end` event so convert writes it as its own step in
    order, instead of folding it into the next call. Results are matched to calls by id, else to the oldest
    call still waiting. `lenient` drops calls that never got a result when the next reply starts (and counts
    them) instead of refusing the run."""

    def __init__(self, model: str = "", lenient: bool = False):
        self.events: list = []
        self.system_prompt = ""
        self.model = model
        self.lenient = lenient
        self.expected_steps = 0
        self.assistant_turns = 0
        self.calls = 0
        self.results = 0
        self.unanswered = 0
        self.open: list = []
        self.names: dict = {}                      # call id -> tool name, to match a result that names its call
        self._pending = False
        self._turn = 0

    def _close_text(self) -> None:
        if self._pending:
            self.events.append(Event("turn_end"))
            self.expected_steps += 1
            self._pending = False

    def system(self, text: str) -> None:
        if not self.system_prompt and not self.events:
            self.system_prompt = text
        elif text.strip():
            self.user(text)

    def user(self, text: str, ts: str = "") -> None:
        self._close_text()
        self.events.append(Event("user", text=text, ts=ts))

    def assistant(self, text: str = "", calls: Iterable = (), reasoning: str = "", usage: Optional[dict] = None,
                  ts: str = "") -> None:
        calls = list(calls)
        if self.open:
            if not self.lenient:
                raise ValueError(f"assistant turn {self.assistant_turns + 1} starts while a tool call still has no result")
            self.unanswered += len(self.open)
            self.open = []
        if not (text.strip() or reasoning.strip() or calls):
            return
        self._turn += 1
        rid = f"turn{self._turn}" if usage else ""
        u = dict(usage) if usage else {}
        if reasoning.strip():
            self.events.append(Event("reasoning", text=reasoning, model=self.model, ts=ts, usage=u, request_id=rid))
        if text.strip():
            self.events.append(Event("assistant", text=text, model=self.model, ts=ts, usage=u, request_id=rid))
        self.assistant_turns += 1
        for j, (cid, name, args) in enumerate(calls):
            cid = cid or f"call_{self._turn}_{j}"
            self.events.append(Event("tool_call", call_id=cid, name=name, args=args, model=self.model, ts=ts,
                                     usage=u, request_id=rid))
            self.open.append(cid)
            self.names[cid] = name
        self.calls += len(calls)
        if calls:
            self.expected_steps += len(calls)
            self._pending = False
        else:
            self._pending = True

    def result(self, text: str, call_ids: Iterable = (), ok: Optional[bool] = None, ts: str = "", where: str = "") -> None:
        named = [str(i) for i in call_ids if i not in (None, "")]
        ids = [i for i in named if i in self.open] or ([] if named else self.open[:1])
        if not ids:
            raise ValueError(f"{where or 'a message'} is a tool result that matches no open call")
        for i in ids:
            self.open.remove(i)
            self.events.append(Event("tool_result", call_id=i, text=text, ok=ok, ts=ts))
            self.results += 1

    def finish(self) -> list:
        if self._pending:
            self.expected_steps += 1
            self._pending = False
        self.unanswered += len(self.open)
        if not self.events:
            raise ValueError("no usable messages in this row")
        return self.events


def content_key(events: list) -> str:
    """A hash of what a run says, in order (kinds, texts, tool names and arguments; never ids or timestamps).
    Two copies of one trial in two datasets get the same key."""
    h = hashlib.sha256()
    for e in events:
        if e.kind == "turn_end":
            continue
        h.update(e.kind.encode())
        h.update(b"\x00")
        h.update((e.text or "").encode("utf-8", "replace"))
        h.update(b"\x00")
        h.update((e.name or "").encode("utf-8", "replace"))
        h.update(b"\x00")
        if e.args:
            h.update(json.dumps(e.args, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8", "replace"))
        h.update(b"\x01")
    return h.hexdigest()
