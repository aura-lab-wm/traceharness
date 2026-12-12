"""Live coding sessions over HTTP.

  POST /api/live-sessions                      open a session
  POST /api/live-sessions/{session_id}/events  append a batch
  POST /api/live-sessions/{session_id}/heartbeat
  POST /api/live-sessions/{session_id}/close   status completed or errored
  GET  /api/live-sessions                      list, active first
  GET  /api/live-sessions/{session_id}         one session and its events (?since=seq)
  GET  /api/live-sessions/{session_id}/stream  Server-Sent Events

Writes are the sentinel's. When TRACEHARNESS_LIVE_TOKEN is set, those POSTs must
send ``Authorization: Bearer <token>``. Reads stay on the same host allow-list as
the rest of the console: this server has no accounts. GETs are left out of the
static export (a frozen file has no live sentinel).
"""
from __future__ import annotations

import asyncio
import hmac
import json
import math
import os
import queue
import threading
from concurrent.futures import ThreadPoolExecutor

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from traceharness.backend import paths

from .live_sessions import IDLE_S, SessionClosed, SessionMissing, Store, is_end

router = APIRouter(prefix="/api")

POLL_S = 0.25
KEEPALIVE_S = 15.0
MAX_STREAMS = 16

_TAILERS = ThreadPoolExecutor(max_workers=MAX_STREAMS, thread_name_prefix="live-session")
_STORE = {"obj": None, "key": None}
_STORE_LOCK = threading.Lock()


class _StreamGate:
    def __init__(self, cap: int) -> None:
        self.cap = cap
        self._lock = threading.Lock()
        self._n = 0

    def acquire(self) -> bool:
        with self._lock:
            if self._n >= self.cap:
                return False
            self._n += 1
            return True

    def release(self) -> None:
        with self._lock:
            self._n = max(0, self._n - 1)


_STREAM_GATE = _StreamGate(MAX_STREAMS)


def live_root() -> str:
    override = os.environ.get("TRACEHARNESS_LIVE_ROOT")
    if override:
        return os.path.abspath(override)
    return os.path.join(paths.DATA_ROOT, "live_sessions")


def idle_s() -> float:
    raw = os.environ.get("TRACEHARNESS_LIVE_IDLE")
    if not raw:
        return IDLE_S
    try:
        value = float(raw)
    except ValueError:
        return IDLE_S
    return value if math.isfinite(value) and value > 0 else IDLE_S


def get_store() -> Store:
    key = os.path.realpath(live_root())
    with _STORE_LOCK:
        if _STORE["obj"] is None or _STORE["key"] != key:
            _STORE["obj"] = Store(key, idle_s=idle_s(), exclusive=True)
            _STORE["key"] = key
        else:
            _STORE["obj"].idle_s = idle_s()
        return _STORE["obj"]


def reset_store() -> None:
    """Tests point the root at a temp directory and drop the previous store."""
    with _STORE_LOCK:
        _STORE["obj"] = None
        _STORE["key"] = None


def _token() -> str:
    return os.environ.get("TRACEHARNESS_LIVE_TOKEN") or ""


def require_writer(request: Request) -> None:
    """POSTs from the sentinel. A token, when configured, is required; a missing
    token means the console is local and the host allow-list is the only gate,
    the same rule as every other write on this server."""
    expected = _token()
    if not expected:
        return
    header = request.headers.get("authorization") or ""
    offered = header[7:] if header.lower().startswith("bearer ") else ""
    if not offered or not hmac.compare_digest(offered.encode(), expected.encode()):
        raise HTTPException(401, "live session token required")


def _call(fn):
    try:
        return fn()
    except SessionMissing:
        raise HTTPException(404, "no such live session")
    except SessionClosed:
        raise HTTPException(409, "live session is closed")
    except BlockingIOError:
        raise HTTPException(409, "another server owns the live session store") from None
    except OSError:
        raise HTTPException(503, "live session storage unavailable") from None
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/live-sessions")
def open_session(body: dict, request: Request):
    require_writer(request)
    return _call(lambda: get_store().open(body))


@router.post("/live-sessions/{session_id}/events")
def post_events(session_id: str, body: dict, request: Request):
    require_writer(request)
    return _call(lambda: get_store().append(session_id, body.get("events")))


@router.post("/live-sessions/{session_id}/heartbeat")
def post_heartbeat(session_id: str, request: Request):
    require_writer(request)
    return _call(lambda: get_store().heartbeat(session_id))


@router.post("/live-sessions/{session_id}/close")
def post_close(session_id: str, body: dict, request: Request):
    require_writer(request)
    status = body.get("status", "completed")
    error = body.get("error")
    if error is not None and not isinstance(error, str):
        raise HTTPException(400, "error must be a string")
    return _call(lambda: get_store().close(session_id, status, error))


@router.get("/live-sessions")
def list_sessions(limit: int = 100, status: str | None = None):
    return {"sessions": _call(lambda: get_store().list(limit=limit, status=status))}


@router.get("/live-sessions/{session_id}")
def read_session(session_id: str, since: int = 0):
    return _call(lambda: get_store().get(session_id, since=max(0, since)))


_CLOSED = object()
_FOLLOW_DONE = object()


def _sse(rec: dict) -> str:
    seq = rec.get("seq")
    head = f"id: {seq}\n" if isinstance(seq, int) else ""
    return head + "data: " + json.dumps(rec, ensure_ascii=False) + "\n\n"


def _end_frame(store: Store, sid: str) -> str:
    fresh = store.get(sid)
    payload = {"status": fresh.get("status"), "error": fresh.get("error")}
    return "event: end\ndata: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


@router.get("/live-sessions/{session_id}/stream")
async def stream_session(session_id: str, request: Request):
    store = _call(get_store)
    last = (request.headers.get("last-event-id") or "").strip()
    from_seq = int(last) if last.isdecimal() and len(last) <= 20 else 0
    try:
        past, incoming, terminal, unsubscribe = store.subscribe(session_id, from_seq)
    except SessionMissing:
        raise HTTPException(404, "no such live session")
    if not _STREAM_GATE.acquire():
        unsubscribe()
        raise HTTPException(429, "too many open live session streams")

    # One queue the async generator reads. The thread copies history, then each
    # event the store publishes, then a close marker. History is already taken
    # under the store lock together with the subscription, so nothing is missed
    # and nothing is sent twice.
    out: queue.Queue = queue.Queue()
    stop = threading.Event()

    def follow():
        try:
            for rec in past:
                out.put(rec)
            if terminal:
                out.put(_CLOSED)
                return
            while not stop.is_set():
                try:
                    item = incoming.get(timeout=POLL_S)
                except queue.Empty:
                    continue
                if is_end(item):
                    out.put(_CLOSED)
                    return
                out.put(item)
        finally:
            out.put(_FOLLOW_DONE)

    _TAILERS.submit(follow)

    async def gen():
        import time as _time
        last_sent = _time.monotonic()
        try:
            while True:
                if await request.is_disconnected():
                    return
                try:
                    item = out.get_nowait()
                except queue.Empty:
                    if _time.monotonic() - last_sent >= KEEPALIVE_S:
                        yield ": keepalive\n\n"
                        last_sent = _time.monotonic()
                    await asyncio.sleep(0.05)
                    continue
                if item is _FOLLOW_DONE:
                    return
                if item is _CLOSED:
                    yield _end_frame(store, session_id)
                    return
                yield _sse(item)
                last_sent = _time.monotonic()
        finally:
            stop.set()
            unsubscribe()
            _STREAM_GATE.release()

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
