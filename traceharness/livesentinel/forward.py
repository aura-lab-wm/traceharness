"""HTTP client the sentinel uses to reach a TraceHarness server.

Stdlib only. ``opener`` replaces the socket in tests: ``(method, path, body) -> (status, parsed)``.
A 409 means the server already closed the session; the watcher opens another.
"""
from __future__ import annotations

import json
import urllib.error
import urllib.request


class ForwardError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail or f"HTTP {status}")
        self.status = status
        self.detail = detail


class ForwardClosed(ForwardError):
    pass


class Forwarder:
    def __init__(self, base: str, token: str = "", timeout: float = 10.0, opener=None):
        self.base = base.rstrip("/")
        self.token = token or ""
        self.timeout = timeout
        self.opener = opener

    def open(self, meta: dict) -> str:
        body = self._send("POST", "/api/live-sessions", meta)
        sid = body.get("id") if isinstance(body, dict) else None
        if not isinstance(sid, str) or not sid:
            raise ForwardError(200, "server did not return a session id")
        return sid

    def events(self, sid: str, events: list) -> dict:
        return self._send("POST", f"/api/live-sessions/{sid}/events", {"events": events})

    def heartbeat(self, sid: str) -> dict:
        return self._send("POST", f"/api/live-sessions/{sid}/heartbeat", {})

    def close(self, sid: str, status: str = "completed", error: str | None = None) -> dict:
        body = {"status": status}
        if error:
            body["error"] = error
        return self._send("POST", f"/api/live-sessions/{sid}/close", body)

    def _send(self, method: str, path: str, body: dict) -> dict:
        if self.opener is not None:
            status, parsed = self.opener(method, path, body)
            return self._accept(status, parsed)
        data = json.dumps(body).encode("utf-8")
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("content-type", "application/json")
        req.add_header("accept", "application/json")
        if self.token:
            req.add_header("authorization", "Bearer " + self.token)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                status = getattr(resp, "status", 200)
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", "replace")
            status = e.code
        except urllib.error.URLError as e:
            raise ForwardError(0, str(e.reason)) from e
        try:
            parsed = json.loads(raw) if raw else {}
        except ValueError:
            parsed = {"detail": raw[:300]}
        return self._accept(status, parsed if isinstance(parsed, dict) else {})

    @staticmethod
    def _accept(status: int, parsed: dict) -> dict:
        if status == 409:
            detail = parsed.get("detail") if isinstance(parsed, dict) else ""
            raise ForwardClosed(status, str(detail or "closed"))
        if status < 200 or status >= 300:
            detail = parsed.get("detail") if isinstance(parsed, dict) else ""
            raise ForwardError(status, str(detail or f"HTTP {status}"))
        return parsed
