"""Live coding sessions: one folder per session, events appended as JSONL.

The early-warning model in ``backend/sentinel.py`` and the private capture spine
(``data/runs/captured/``) are different things. This store is what the live sentinel
forwards into, and what the Live view reads. A session is ``active`` while the
sentinel is writing, ``completed`` when it closes cleanly, and ``errored`` when it
reports a failure or goes silent past the idle grace.

Files, not a second database: ``<root>/<id>/meta.json`` and ``events.jsonl``. The
root is ``data/live_sessions`` unless a caller passes another directory. Secrets the
capture redactor knows are stripped on the way in; the rest of a prompt or a tool
argument is the session, and it stays on the server the operator pointed the
sentinel at.
"""
from __future__ import annotations

import json
import os
import queue
import re
import threading
import time
import uuid
from typing import Optional

from traceharness.capture.redact import FORBIDDEN_KEYS, redact_text

STATUSES = ("active", "completed", "errored")
KINDS = ("turn", "tool_call", "tool_result", "file_change", "shell", "usage", "timing", "status", "note")
ID_RE = re.compile(r"^ls[0-9a-f]{16}$")
SOURCE_RE = re.compile(r"^[a-z0-9_]{1,32}$")

#: No event and no heartbeat for this long -> errored, "no heartbeat". A later event
#: from the same sentinel revives it; a completed session stays completed.
IDLE_S = 120.0
MAX_EVENTS = 20_000
MAX_BATCH = 200
SUMMARY_MAX = 400
DETAIL_KEYS = 12
DETAIL_STR = 500
TITLE_MAX = 200

_END = object()


class SessionClosed(Exception):
    """The session exists and no longer accepts events (completed, or errored for a real failure)."""


class SessionMissing(Exception):
    pass


def new_id() -> str:
    return "ls" + uuid.uuid4().hex[:16]


def _now() -> float:
    return time.time()


def _iso(ts: Optional[float]) -> Optional[str]:
    if not isinstance(ts, (int, float)):
        return None
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))


def _clip(text: str, n: int) -> str:
    text = redact_text(text or "")
    if len(text) <= n:
        return text
    return text[: n - 1].rstrip() + "…"


def _detail(raw) -> dict:
    """A small flat dict. Nested values are dropped rather than stored whole."""
    if not isinstance(raw, dict):
        return {}
    out = {}
    for key, value in list(raw.items())[:DETAIL_KEYS]:
        name = _clip(str(key), 40)
        if str(key).lower() in FORBIDDEN_KEYS:
            out[name] = "[redacted]"
            continue
        if isinstance(value, bool) or value is None:
            out[name] = value
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            out[name] = value if isinstance(value, int) else round(float(value), 6)
        elif isinstance(value, str):
            out[name] = _clip(value, DETAIL_STR)
    return out


def public_meta(meta: dict) -> dict:
    """The session as the API and the Live view see it. No cursor bookkeeping."""
    return {
        "id": meta["id"],
        "source": meta.get("source") or "",
        "title": meta.get("title") or "",
        "status": meta.get("status") or "active",
        "host": meta.get("host") or "",
        "model": meta.get("model") or "",
        "cwd": meta.get("cwd") or "",
        "agent": meta.get("agent") or "",
        "started_at": meta.get("started_at"),
        "started": _iso(meta.get("started_at")),
        "updated_at": meta.get("updated_at"),
        "updated": _iso(meta.get("updated_at")),
        "ended_at": meta.get("ended_at"),
        "ended": _iso(meta.get("ended_at")),
        "error": meta.get("error") or None,
        "event_count": int(meta.get("event_count") or 0),
        "input_tokens": meta.get("input_tokens"),
        "output_tokens": meta.get("output_tokens"),
        "cost_usd": meta.get("cost_usd"),
        "tool_calls": int(meta.get("tool_calls") or 0),
    }


def public_event(ev: dict) -> dict:
    return {
        "seq": ev["seq"],
        "kind": ev.get("kind") or "note",
        "summary": ev.get("summary") or "",
        "detail": ev.get("detail") or {},
        "ts": ev.get("ts") or None,
        "at": _iso(ev.get("at")),
    }


class Store:
    """One process owns the directory. ``subscribe`` fans events out to SSE streams."""

    def __init__(self, root: str, idle_s: float = IDLE_S):
        self.root = os.path.abspath(root)
        self.idle_s = float(idle_s)
        self._lock = threading.RLock()
        self._mem: dict[str, tuple[dict, list]] = {}
        self._subs: dict[str, list] = {}
        os.makedirs(self.root, exist_ok=True)
        self._load()

    def _dir(self, sid: str) -> str:
        if not ID_RE.match(sid or ""):
            raise SessionMissing(sid)
        path = os.path.realpath(os.path.join(self.root, sid))
        if os.path.commonpath([path, os.path.realpath(self.root)]) != os.path.realpath(self.root):
            raise SessionMissing(sid)
        return path

    def _load(self) -> None:
        try:
            names = os.listdir(self.root)
        except OSError:
            return
        for name in names:
            if not ID_RE.match(name):
                continue
            folder = os.path.join(self.root, name)
            meta_path = os.path.join(folder, "meta.json")
            try:
                with open(meta_path, encoding="utf-8") as f:
                    meta = json.load(f)
            except (OSError, ValueError):
                continue
            if not isinstance(meta, dict) or meta.get("id") != name:
                continue
            events = []
            try:
                with open(os.path.join(folder, "events.jsonl"), encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            rec = json.loads(line)
                        except ValueError:
                            continue
                        if isinstance(rec, dict) and isinstance(rec.get("seq"), int):
                            events.append(rec)
            except OSError:
                pass
            events.sort(key=lambda e: e["seq"])
            self._mem[name] = (meta, events)

    def _write_meta(self, meta: dict) -> None:
        folder = self._dir(meta["id"])
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, "meta.json")
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, sort_keys=True)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)

    def _append_line(self, sid: str, ev: dict) -> None:
        folder = self._dir(sid)
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "events.jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps(ev, ensure_ascii=False) + "\n")
            f.flush()

    def _expire_locked(self, meta: dict, now: float) -> bool:
        if meta.get("status") != "active":
            return False
        updated = meta.get("updated_at")
        if not isinstance(updated, (int, float)):
            return False
        if now - float(updated) <= self.idle_s:
            return False
        meta["status"] = "errored"
        meta["error"] = "no heartbeat"
        meta["ended_at"] = now
        return True

    def open(self, body: dict) -> dict:
        if not isinstance(body, dict):
            raise ValueError("session body must be an object")
        source = str(body.get("source") or "unknown")
        if not SOURCE_RE.match(source):
            raise ValueError("source must be a short lowercase name")
        now = _now()
        sid = new_id()
        meta = {
            "id": sid,
            "source": source,
            "title": _clip(str(body.get("title") or ""), TITLE_MAX) or source,
            "status": "active",
            "host": _clip(str(body.get("host") or ""), 128),
            "model": _clip(str(body.get("model") or ""), 120),
            "cwd": _clip(str(body.get("cwd") or ""), 300),
            "agent": _clip(str(body.get("agent") or source), 64),
            "started_at": now,
            "updated_at": now,
            "ended_at": None,
            "error": None,
            "event_count": 0,
            "input_tokens": None,
            "output_tokens": None,
            "cost_usd": None,
            "tool_calls": 0,
            "max_agent_seq": 0,
        }
        with self._lock:
            self._mem[sid] = (meta, [])
            self._subs[sid] = []
            self._write_meta(meta)
        return public_meta(meta)

    def _touch_usage(self, meta: dict, ev: dict) -> None:
        detail = ev.get("detail") or {}
        kind = ev.get("kind")
        if kind in ("tool_call", "shell"):
            meta["tool_calls"] = int(meta.get("tool_calls") or 0) + 1
        if kind != "usage":
            return
        for field in ("input_tokens", "output_tokens"):
            n = detail.get(field)
            if isinstance(n, (int, float)) and not isinstance(n, bool):
                prev = meta.get(field)
                meta[field] = int(n) if prev is None else int(prev) + int(n)
        cost = detail.get("cost_usd")
        if isinstance(cost, (int, float)) and not isinstance(cost, bool):
            prev = meta.get("cost_usd")
            meta["cost_usd"] = round(float(cost) if prev is None else float(prev) + float(cost), 6)

    def _apply_identity(self, meta: dict, ev: dict) -> None:
        detail = ev.get("detail") or {}
        if not meta.get("model") and isinstance(detail.get("model"), str) and detail["model"]:
            meta["model"] = _clip(detail["model"], 120)
        if (not meta.get("cwd") or meta.get("cwd") == "") and isinstance(detail.get("cwd"), str) and detail["cwd"]:
            meta["cwd"] = _clip(detail["cwd"], 300)
        if meta.get("title") in ("", meta.get("source")) and ev.get("kind") == "turn" and detail.get("role") == "user":
            title = _clip(ev.get("summary") or "", TITLE_MAX)
            if title:
                meta["title"] = title

    def append(self, sid: str, events: list) -> dict:
        if not isinstance(events, list):
            raise ValueError("events must be a list")
        if len(events) > MAX_BATCH:
            raise ValueError(f"at most {MAX_BATCH} events at once")
        now = _now()
        accepted = []
        with self._lock:
            pair = self._mem.get(sid)
            if pair is None:
                raise SessionMissing(sid)
            meta, stored = pair
            self._expire_locked(meta, now)
            if meta.get("status") == "completed":
                raise SessionClosed(sid)
            if meta.get("status") == "errored" and meta.get("error") != "no heartbeat":
                raise SessionClosed(sid)
            if meta.get("status") != "active":
                meta["status"] = "active"
                meta["error"] = None
                meta["ended_at"] = None
            if int(meta.get("event_count") or 0) + len(events) > MAX_EVENTS:
                raise ValueError("session event cap reached")
            max_seq = int(meta.get("max_agent_seq") or 0)
            next_seq = (stored[-1]["seq"] + 1) if stored else 1
            for raw in events:
                if not isinstance(raw, dict):
                    raise ValueError("each event must be an object")
                agent_seq = raw.get("agent_seq")
                if isinstance(agent_seq, int) and not isinstance(agent_seq, bool):
                    if agent_seq <= max_seq:
                        continue
                    max_seq = agent_seq
                kind = raw.get("kind") if raw.get("kind") in KINDS else "note"
                ts = raw.get("ts") if isinstance(raw.get("ts"), str) else None
                ev = {
                    "seq": next_seq,
                    "kind": kind,
                    "summary": _clip(str(raw.get("summary") or ""), SUMMARY_MAX),
                    "detail": _detail(raw.get("detail")),
                    "ts": _clip(ts, 40) if ts else None,
                    "at": now,
                }
                if isinstance(agent_seq, int) and not isinstance(agent_seq, bool):
                    ev["agent_seq"] = agent_seq
                stored.append(ev)
                self._append_line(sid, ev)
                self._touch_usage(meta, ev)
                self._apply_identity(meta, ev)
                accepted.append(ev)
                next_seq += 1
            meta["max_agent_seq"] = max_seq
            meta["event_count"] = len(stored)
            meta["updated_at"] = now
            self._write_meta(meta)
            for sub in list(self._subs.get(sid) or []):
                for ev in accepted:
                    sub.put(public_event(ev))
        return {"accepted": len(accepted), "event_count": len(stored), "session": public_meta(meta)}

    def heartbeat(self, sid: str) -> dict:
        now = _now()
        with self._lock:
            pair = self._mem.get(sid)
            if pair is None:
                raise SessionMissing(sid)
            meta, _stored = pair
            if meta.get("status") == "completed":
                raise SessionClosed(sid)
            if meta.get("status") == "errored" and meta.get("error") != "no heartbeat":
                raise SessionClosed(sid)
            meta["status"] = "active"
            meta["error"] = None
            meta["ended_at"] = None
            meta["updated_at"] = now
            self._write_meta(meta)
            return public_meta(meta)

    def close(self, sid: str, status: str, error: Optional[str] = None) -> dict:
        if status not in ("completed", "errored"):
            raise ValueError("status must be completed or errored")
        now = _now()
        with self._lock:
            pair = self._mem.get(sid)
            if pair is None:
                raise SessionMissing(sid)
            meta, _stored = pair
            if meta.get("status") == "completed" and status == "completed":
                return public_meta(meta)
            meta["status"] = status
            meta["error"] = _clip(error, 300) if error else (None if status == "completed" else "closed")
            meta["ended_at"] = now
            meta["updated_at"] = now
            self._write_meta(meta)
            for sub in list(self._subs.get(sid) or []):
                sub.put(_END)
            return public_meta(meta)

    def list(self, limit: int = 100, status: Optional[str] = None) -> list:
        if status is not None and status not in STATUSES:
            raise ValueError("unknown status")
        limit = max(1, min(int(limit), 500))
        now = _now()
        with self._lock:
            changed = []
            rows = []
            for meta, _events in self._mem.values():
                if self._expire_locked(meta, now):
                    changed.append(meta)
                if status and meta.get("status") != status:
                    continue
                rows.append(public_meta(meta))
            for meta in changed:
                self._write_meta(meta)
        order = {"active": 0, "errored": 1, "completed": 2}
        rows.sort(key=lambda r: (order.get(r["status"], 9), -(r["updated_at"] or 0)))
        return rows[:limit]

    def get(self, sid: str, since: int = 0) -> dict:
        now = _now()
        with self._lock:
            pair = self._mem.get(sid)
            if pair is None:
                raise SessionMissing(sid)
            meta, events = pair
            if self._expire_locked(meta, now):
                self._write_meta(meta)
            body = public_meta(meta)
            body["events"] = [public_event(e) for e in events if e["seq"] > since]
            return body

    def subscribe(self, sid: str, from_seq: int = 0):
        """(already-stored events after from_seq, queue of later events, unsubscribe).

        The snapshot and the subscription are taken under one lock, so an event cannot
        land between them and be missed.
        """
        with self._lock:
            pair = self._mem.get(sid)
            if pair is None:
                raise SessionMissing(sid)
            meta, events = pair
            q: queue.Queue = queue.Queue()
            self._subs.setdefault(sid, []).append(q)
            past = [public_event(e) for e in events if e["seq"] > from_seq]
            terminal = meta.get("status") in ("completed", "errored")

            def unsubscribe():
                with self._lock:
                    subs = self._subs.get(sid) or []
                    if q in subs:
                        subs.remove(q)

            return past, q, terminal, unsubscribe


def is_end(item) -> bool:
    return item is _END
