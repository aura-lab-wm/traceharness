"""Follow session files and forward the lines that were not forwarded yet.

One pass is ``pass_once``. The CLI calls it in a loop. The first time a file is
seen, the sentinel starts at the end (``from_start`` reads what is already
there). A file that shrinks is a rewrite: the open session is closed and the
new bytes are a new session. A session whose file stays quiet is closed
``completed``. Subagent transcripts are skipped, the same way capture skips
them, so a child is not counted as a second session.
"""
from __future__ import annotations

import json
import os
import re
import socket
from dataclasses import dataclass, field

from traceharness.capture.adapters import resolve

from .forward import ForwardClosed, ForwardError
from .normalize import events_from_record

READ_CAP = 1_000_000


@dataclass
class Tail:
    path: str
    source: str
    offset: int = 0
    line_no: int = 0
    session_id: str | None = None
    last_growth: float = 0.0
    numbered: bool = True      # line_no counts from the top of the file; a tail that starts at the end counts on first growth
    facts: dict = field(default_factory=dict)   # the harness facts already sent for this session: each goes once, again on change


@dataclass
class WatchState:
    tails: dict = field(default_factory=dict)
    ignored: dict = field(default_factory=dict)   # path -> size last judged not a session
    host: str = ""


def _host() -> str:
    try:
        return socket.gethostname()
    except OSError:
        return ""


def _under(path: str, roots: list) -> bool:
    real = os.path.realpath(path)
    for root in roots:
        base = root.rstrip(os.sep) or os.sep
        if real == base or real.startswith(base + os.sep):
            return True
    return False


def find_files(roots: list) -> list:
    """Session-shaped files under ``roots``. Symlinks that leave the roots are dropped."""
    found = []
    seen = set()
    for root in roots:
        root = os.path.realpath(root)
        if os.path.isfile(root):
            if root not in seen:
                seen.add(root)
                found.append(root)
            continue
        if not os.path.isdir(root):
            continue
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = [d for d in dirnames if d != "subagents" and not d.startswith(".")]
            if not _under(dirpath, [root]):
                dirnames[:] = []
                continue
            for name in filenames:
                if not (name.endswith(".jsonl") or name.endswith(".db")):
                    continue
                path = os.path.join(dirpath, name)
                if os.path.islink(path):
                    continue
                real = os.path.realpath(path)
                if real in seen or not _under(real, [root]):
                    continue
                if "subagents" in real.split(os.sep):
                    continue
                seen.add(real)
                found.append(real)
    return found


def read_new(path: str, offset: int):
    """(complete lines, new offset, truncated). A trailing partial line is left for the next pass."""
    try:
        size = os.path.getsize(path)
    except OSError:
        return [], offset, False
    truncated = size < offset
    if truncated:
        offset = 0
    try:
        with open(path, "rb") as f:
            f.seek(offset)
            chunk = f.read(READ_CAP)
    except OSError:
        return [], offset, truncated
    if not chunk:
        return [], offset, truncated
    if not chunk.endswith(b"\n"):
        if b"\n" not in chunk:
            return [], offset, truncated
        head, _rest = chunk.rsplit(b"\n", 1)
        consumed = head + b"\n"
    else:
        consumed = chunk
    # Blank lines still consume a number, so a blank line in the file cannot shift
    # later agent_seq values and make the server treat old lines as new.
    return consumed.splitlines(), offset + len(consumed), truncated


def _lines_before(path: str, offset: int) -> int:
    """How many lines the file holds before ``offset``: a line's number is its place in the file, so a watcher that
    starts again sends the next line under a number the server has not seen yet."""
    n = 0
    try:
        with open(path, "rb") as f:
            left = offset
            while left > 0:
                chunk = f.read(min(left, READ_CAP))
                if not chunk:
                    break
                n += chunk.count(b"\n")
                left -= len(chunk)
    except OSError:
        return 0
    return n


def _key(path: str) -> str | None:
    """One conversation's name for the server: its transcript file without the extension."""
    stem = re.sub(r"[^A-Za-z0-9._:-]", "-", os.path.splitext(os.path.basename(path))[0]).lstrip("._:-")[:160]
    return stem or None


def _parse_lines(tail: Tail, raw_lines: list) -> list:
    events = []
    for raw in raw_lines:
        tail.line_no += 1
        if not raw.strip():
            continue
        try:
            rec = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            continue
        if isinstance(rec, dict):
            events.extend(_once(tail, ev) for ev in events_from_record(tail.source, rec, tail.line_no))
    # a status that only repeated a fact already sent says nothing new
    return [ev for ev in events if ev is not None]


HARNESS_FACTS = ("harness_version", "git_branch", "entrypoint", "session_kind", "permission_mode", "approval_policy",
                 "sandbox", "reasoning_effort")


def _once(tail: Tail, ev: dict):
    """Drop harness facts this session was already sent; a status line that carried only those goes too."""
    detail = ev.get("detail")
    if not isinstance(detail, dict):
        return ev
    facts = [k for k in HARNESS_FACTS if k in detail]
    if not facts:
        return ev
    new = {k: detail[k] for k in facts if tail.facts.get(k) != detail[k]}
    tail.facts.update(new)
    kept = {k: v for k, v in detail.items() if k not in facts or k in new}
    if ev.get("kind") == "status" and not new and all(k in HARNESS_FACTS for k in detail):
        return None
    return {**ev, "detail": kept}


def _identity(tail: Tail, events: list, host: str) -> dict:
    title = ""
    model = ""
    cwd = ""
    for ev in events:
        detail = ev.get("detail") or {}
        if not model and isinstance(detail.get("model"), str):
            model = detail["model"]
        if not cwd and isinstance(detail.get("cwd"), str):
            cwd = detail["cwd"]
        if not title and ev.get("kind") == "turn" and (detail.get("role") in ("user", None)):
            title = ev.get("summary") or ""
    # no prompt among these lines: no title, and the server names the session after the first prompt it gets
    out = {
        "source": tail.source,
        "title": title,
        "host": host,
        "model": model,
        "cwd": cwd,
        "agent": tail.source,
    }
    key = _key(tail.path)
    if key:
        out["key"] = key
    return out


def pass_once(state: WatchState, roots: list, forwarder, *, now: float, from_start: bool, quiet_s: float) -> dict:
    """One look at ``roots``. Returns counts for the CLI report. Never raises on one bad file."""
    if not state.host:
        state.host = _host()
    roots = [os.path.realpath(r) for r in roots if os.path.lexists(r)]
    report = {"opened": 0, "events": 0, "closed": 0, "errors": []}
    seen = set()
    for path in find_files(roots):
        seen.add(path)
        try:
            size = os.path.getsize(path)
        except OSError:
            continue
        tail = state.tails.get(path)
        if tail is None:
            if state.ignored.get(path) == size:
                continue
            source, _score = resolve(path)
            if not source:
                state.ignored[path] = size
                continue
            # agy is one SQLite file per conversation. The live tail reads JSON
            # lines; a changed database is a single status event, and capture
            # still imports the conversation in full.
            offset = size if source == "agy" or not from_start else 0
            tail = Tail(path=path, source=source, offset=offset, last_growth=now, numbered=offset == 0)
            state.tails[path] = tail
            if source == "agy":
                if from_start:
                    _note_agy(state, tail, forwarder, report)
                continue
        if tail.source == "agy":
            if size != tail.offset:
                tail.offset = size
                tail.last_growth = now
                _note_agy(state, tail, forwarder, report)
            elif tail.session_id and now - tail.last_growth >= quiet_s:
                _close(tail, forwarder, "completed", None, report)
            elif tail.session_id:
                _heartbeat(tail, forwarder, report)
            continue
        raw_lines, new_offset, truncated = read_new(path, tail.offset)
        if truncated and tail.session_id:
            _close(tail, forwarder, "completed", None, report)
            tail.line_no, tail.numbered = 0, True
        if not raw_lines:
            tail.offset = new_offset
            if tail.session_id and now - tail.last_growth >= quiet_s:
                _close(tail, forwarder, "completed", None, report)
            elif tail.session_id:
                _heartbeat(tail, forwarder, report)
            continue
        if not tail.numbered:
            tail.line_no, tail.numbered = _lines_before(path, tail.offset), True
        tail.offset = new_offset
        tail.last_growth = now
        events = _parse_lines(tail, raw_lines)
        if not events:
            continue
        _send(state, tail, forwarder, events, report)
    for path, tail in list(state.tails.items()):
        if path not in seen and tail.session_id:
            _close(tail, forwarder, "completed", None, report)
    return report


def _note_agy(state, tail: Tail, forwarder, report: dict) -> None:
    tail.line_no += 1
    events = [{
        "kind": "status",
        "summary": "conversation database updated",
        "detail": {"path": os.path.basename(tail.path)},
        "agent_seq": tail.line_no * 1000,
    }]
    _send(state, tail, forwarder, events, report)


def _send(state, tail: Tail, forwarder, events: list, report: dict) -> None:
    if not tail.session_id:
        try:
            tail.session_id = forwarder.open(_identity(tail, events, state.host))
            report["opened"] += 1
        except ForwardError as e:
            report["errors"].append(f"{tail.path}: {e}")
            return
    try:
        accepted = forwarder.events(tail.session_id, events)
        report["events"] += int(accepted.get("accepted") or len(events)) if isinstance(accepted, dict) else len(events)
    except ForwardClosed:
        try:
            tail.session_id = forwarder.open(_identity(tail, events, state.host))
            report["opened"] += 1
            accepted = forwarder.events(tail.session_id, events)
            report["events"] += int(accepted.get("accepted") or len(events)) if isinstance(accepted, dict) else len(events)
        except ForwardError as e:
            report["errors"].append(f"{tail.path}: {e}")
            tail.session_id = None
    except ForwardError as e:
        report["errors"].append(f"{tail.path}: {e}")


def _heartbeat(tail: Tail, forwarder, report: dict) -> None:
    try:
        forwarder.heartbeat(tail.session_id)
    except ForwardClosed:
        tail.session_id = None
    except ForwardError as e:
        report["errors"].append(f"{tail.path}: {e}")


def _close(tail: Tail, forwarder, status: str, error, report: dict) -> None:
    sid = tail.session_id
    tail.session_id = None
    if not sid:
        return
    try:
        forwarder.close(sid, status, error)
        report["closed"] += 1
    except ForwardError as e:
        report["errors"].append(f"{tail.path}: {e}")
