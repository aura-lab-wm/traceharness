"""Live coding sessions: the store, the HTTP API, and the SSE stream.

The router is mounted on a bare FastAPI app with the store pointed at a temp
directory, the same way test_live_api.py tests the run stream.
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi import FastAPI                     # noqa: E402
from fastapi.testclient import TestClient       # noqa: E402

import traceharness.backend.live_sessions_api as api   # noqa: E402
from traceharness.backend.live_sessions import Store   # noqa: E402


def frames(text: str) -> list:
    out = []
    for block in text.split("\n\n"):
        fr = {"id": None, "event": "message", "data": None}
        for line in block.splitlines():
            if line.startswith("id: "):
                fr["id"] = line[4:]
            elif line.startswith("event: "):
                fr["event"] = line[7:]
            elif line.startswith("data: "):
                fr["data"] = line[6:]
        if fr["data"] is not None:
            out.append(fr)
    return out


class _Api(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="th-live-sess-")
        self.addCleanup(shutil.rmtree, self.root, True)
        self._env = os.environ.get("TRACEHARNESS_LIVE_ROOT")
        self._tok = os.environ.get("TRACEHARNESS_LIVE_TOKEN")
        self._idle = os.environ.get("TRACEHARNESS_LIVE_IDLE")
        os.environ["TRACEHARNESS_LIVE_ROOT"] = self.root
        os.environ.pop("TRACEHARNESS_LIVE_TOKEN", None)
        os.environ.pop("TRACEHARNESS_LIVE_IDLE", None)
        api.reset_store()
        self.addCleanup(self._restore)
        app = FastAPI()
        app.include_router(api.router)
        self.client = TestClient(app)

    def _restore(self):
        for key, prev in (("TRACEHARNESS_LIVE_ROOT", self._env), ("TRACEHARNESS_LIVE_TOKEN", self._tok),
                          ("TRACEHARNESS_LIVE_IDLE", self._idle)):
            if prev is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = prev
        api.reset_store()

    def _open(self, **extra):
        body = {"source": "claude_code", "title": "Fix the slug", "host": "laptop", "cwd": "/work/demo"}
        body.update(extra)
        r = self.client.post("/api/live-sessions", json=body)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def test_open_append_list_and_get(self):
        opened = self._open()
        sid = opened["id"]
        self.assertTrue(sid.startswith("ls"))
        self.assertEqual(opened["status"], "active")
        posted = self.client.post(f"/api/live-sessions/{sid}/events", json={"events": [
            {"kind": "turn", "summary": "Fix the slug", "detail": {"role": "user"}, "ts": "2026-09-10T10:00:00Z", "agent_seq": 1000},
            {"kind": "shell", "summary": "pytest -q", "detail": {"command": "pytest -q"}, "agent_seq": 2000},
            {"kind": "usage", "summary": "3 in · 4 out", "detail": {"input_tokens": 3, "output_tokens": 4}, "agent_seq": 2001},
        ]})
        self.assertEqual(posted.status_code, 200, posted.text)
        self.assertEqual(posted.json()["accepted"], 3)
        self.assertEqual(posted.json()["session"]["input_tokens"], 3)
        self.assertEqual(posted.json()["session"]["tool_calls"], 1)
        self.assertEqual(posted.json()["session"]["title"], "Fix the slug")
        again = self.client.post(f"/api/live-sessions/{sid}/events", json={"events": [
            {"kind": "turn", "summary": "again", "agent_seq": 1000},
        ]})
        self.assertEqual(again.json()["accepted"], 0)
        listed = self.client.get("/api/live-sessions").json()["sessions"]
        self.assertEqual([row["id"] for row in listed], [sid])
        got = self.client.get(f"/api/live-sessions/{sid}").json()
        self.assertEqual([e["kind"] for e in got["events"]], ["turn", "shell", "usage"])
        self.assertEqual(self.client.get(f"/api/live-sessions/{sid}?since=1").json()["events"][0]["seq"], 2)

    def test_close_completed_and_errored_and_reject_further_events(self):
        sid = self._open()["id"]
        closed = self.client.post(f"/api/live-sessions/{sid}/close", json={"status": "completed"})
        self.assertEqual(closed.status_code, 200)
        self.assertEqual(closed.json()["status"], "completed")
        self.assertEqual(self.client.post(f"/api/live-sessions/{sid}/events", json={"events": [{"kind": "note", "summary": "x", "agent_seq": 1}]}).status_code, 409)
        other = self._open(title="broken")["id"]
        err = self.client.post(f"/api/live-sessions/{other}/close", json={"status": "errored", "error": "watcher lost the file"})
        self.assertEqual(err.json()["status"], "errored")
        self.assertIn("lost the file", err.json()["error"])
        rows = self.client.get("/api/live-sessions").json()["sessions"]
        self.assertEqual(rows[0]["status"], "errored")   # active first, then errored, then completed — both are closed; errored sorts before completed

    def test_open_with_a_known_key_reopens_that_session_after_it_went_quiet(self):
        first = self._open(key="conv-1")
        self.client.post(f"/api/live-sessions/{first['id']}/events", json={"events": [{"kind": "turn", "summary": "one", "agent_seq": 1000}]})
        self.client.post(f"/api/live-sessions/{first['id']}/close", json={"status": "completed"})
        again = self._open(key="conv-1", title="a later prompt")
        self.assertEqual(again["id"], first["id"])
        self.assertEqual(again["status"], "active")
        self.assertEqual(again["title"], "Fix the slug")          # the conversation keeps its first title
        r = self.client.post(f"/api/live-sessions/{first['id']}/events", json={"events": [{"kind": "turn", "summary": "two", "agent_seq": 2000}]})
        self.assertEqual(r.status_code, 200, r.text)
        rows = self.client.get("/api/live-sessions").json()["sessions"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["event_count"], 2)
        # another conversation, or the same name on another machine, is a session of its own
        self.assertNotEqual(self._open(key="conv-2")["id"], first["id"])
        self.assertNotEqual(self._open(key="conv-1", host="other-laptop")["id"], first["id"])
        self.assertNotEqual(self._open()["id"], first["id"])       # no key: always a new session

    def test_a_session_named_after_its_file_takes_the_first_prompt_as_its_title(self):
        sid = self._open(key="conv-9", title="conv-9.jsonl")["id"]
        self.client.post(f"/api/live-sessions/{sid}/events", json={"events": [
            {"kind": "turn", "summary": "make the sidebar wider", "detail": {"role": "user"}, "agent_seq": 1000}]})
        self.assertEqual(self.client.get(f"/api/live-sessions/{sid}").json()["title"], "make the sidebar wider")

    def test_a_session_keeps_the_latest_harness_facts_its_events_carry(self):
        sid = self._open(key="conv-h")["id"]
        self.client.post(f"/api/live-sessions/{sid}/events", json={"events": [
            {"kind": "turn", "summary": "go", "detail": {"role": "user", "harness_version": "2.1.332", "git_branch": "main", "entrypoint": "cli"}, "agent_seq": 1000},
            {"kind": "status", "summary": "permission mode: auto", "detail": {"permission_mode": "auto"}, "agent_seq": 2000},
            {"kind": "turn", "summary": "more", "detail": {"role": "user", "harness_version": "2.1.337"}, "agent_seq": 3000}]})
        row = self.client.get(f"/api/live-sessions/{sid}").json()
        self.assertEqual(row["harness"], {"harness_version": "2.1.337", "git_branch": "main", "entrypoint": "cli", "permission_mode": "auto"})
        listed = self.client.get("/api/live-sessions").json()["sessions"][0]
        self.assertEqual(listed["harness"]["permission_mode"], "auto")

    def test_a_key_that_is_not_a_short_plain_name_is_refused(self):
        for key in ("", "a b", "../x", "x" * 300, 7):
            r = self.client.post("/api/live-sessions", json={"source": "claude_code", "key": key})
            self.assertEqual(r.status_code, 400, (key, r.text))

    def test_heartbeat_unknown_id_and_bad_source(self):
        sid = self._open()["id"]
        beat = self.client.post(f"/api/live-sessions/{sid}/heartbeat", json={})
        self.assertEqual(beat.status_code, 200)
        self.assertEqual(beat.json()["status"], "active")
        self.assertEqual(self.client.get("/api/live-sessions/lsnot-a-real-id").status_code, 404)
        self.assertEqual(self.client.post("/api/live-sessions", json={"source": "Not A Source"}).status_code, 400)

    def test_token_required_only_when_set(self):
        os.environ["TRACEHARNESS_LIVE_TOKEN"] = "s3cret-token"
        self.assertEqual(self.client.post("/api/live-sessions", json={"source": "codex"}).status_code, 401)
        ok = self.client.post("/api/live-sessions", json={"source": "codex"},
                              headers={"Authorization": "Bearer s3cret-token"})
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(self.client.get("/api/live-sessions").status_code, 200)   # reads stay open

    def test_redacts_secrets_and_reloads_from_disk(self):
        sid = self._open()["id"]
        self.client.post(f"/api/live-sessions/{sid}/events", json={"events": [{
            "kind": "turn", "agent_seq": 1,
            "summary": "my key is sk-ant-abcdefghijklmnopqrstuvwxyz",
            "detail": {"password": "hunter2hunter2", "note": "plain"},
        }]})
        got = self.client.get(f"/api/live-sessions/{sid}").json()
        self.assertNotIn("sk-ant-", got["events"][0]["summary"])
        self.assertIn("[redacted:", got["events"][0]["summary"])
        self.assertEqual(got["events"][0]["detail"]["password"], "[redacted]")
        self.assertEqual(got["events"][0]["detail"]["note"], "plain")
        api.reset_store()
        again = self.client.get(f"/api/live-sessions/{sid}").json()
        self.assertEqual(again["event_count"], 1)
        self.assertEqual(again["events"][0]["summary"], got["events"][0]["summary"])

    def test_idle_session_is_errored_and_a_later_event_revives_it(self):
        os.environ["TRACEHARNESS_LIVE_IDLE"] = "0.05"
        api.reset_store()
        sid = self._open()["id"]
        time.sleep(0.08)
        row = self.client.get("/api/live-sessions").json()["sessions"][0]
        self.assertEqual(row["status"], "errored")
        self.assertEqual(row["error"], "no heartbeat")
        revived = self.client.post(f"/api/live-sessions/{sid}/events", json={"events": [
            {"kind": "note", "summary": "still here", "agent_seq": 5},
        ]})
        self.assertEqual(revived.status_code, 200, revived.text)
        self.assertEqual(revived.json()["session"]["status"], "active")

    def test_stream_replays_then_follows_until_close(self):
        sid = self._open()["id"]
        self.client.post(f"/api/live-sessions/{sid}/events", json={"events": [
            {"kind": "turn", "summary": "first", "agent_seq": 1},
        ]})

        store = api.get_store()

        def more():
            time.sleep(0.1)
            store.append(sid, [{"kind": "shell", "summary": "pytest -q", "agent_seq": 2}])
            store.close(sid, "completed")

        threading.Thread(target=more, daemon=True).start()
        r = self.client.get(f"/api/live-sessions/{sid}/stream")
        self.assertEqual(r.status_code, 200)
        self.assertIn("text/event-stream", r.headers["content-type"])
        fr = frames(r.text)
        self.assertEqual([json.loads(f["data"])["summary"] for f in fr if f["event"] == "message"], ["first", "pytest -q"])
        self.assertEqual(fr[-1]["event"], "end")
        self.assertEqual(json.loads(fr[-1]["data"])["status"], "completed")

    def test_resume_with_last_event_id_replays_only_the_tail_and_end(self):
        sid = self._open()["id"]
        path = f"/api/live-sessions/{sid}"
        self.client.post(path + "/events", json={"events": [
            {"kind": "turn", "summary": "first"},
            {"kind": "note", "summary": "next"},
        ]})
        self.client.post(path + "/close", json={"status": "completed"})
        resumed = frames(self.client.get(path + "/stream", headers={"Last-Event-ID": "1"}).text)
        self.assertEqual([frame["id"] for frame in resumed], ["2", None])
        self.assertEqual(json.loads(resumed[0]["data"])["summary"], "next")
        self.assertEqual(resumed[1]["event"], "end")
        caught_up = frames(self.client.get(path + "/stream", headers={"Last-Event-ID": "2"}).text)
        self.assertEqual([frame["event"] for frame in caught_up], ["end"])

    def test_a_closed_session_stream_ends_at_once(self):
        sid = self._open()["id"]
        self.client.post(f"/api/live-sessions/{sid}/events", json={"events": [
            {"kind": "status", "summary": "done", "agent_seq": 1},
        ]})
        self.client.post(f"/api/live-sessions/{sid}/close", json={"status": "completed"})
        t0 = time.monotonic()
        fr = frames(self.client.get(f"/api/live-sessions/{sid}/stream").text)
        self.assertLess(time.monotonic() - t0, 2.0)
        self.assertEqual(fr[-1]["event"], "end")
        self.assertEqual(json.loads(fr[0]["data"])["summary"], "done")


class TestStoreDirect(unittest.TestCase):
    def test_event_cap_and_batch_cap(self):
        root = tempfile.mkdtemp(prefix="th-live-cap-")
        self.addCleanup(shutil.rmtree, root, True)
        store = Store(root)
        sid = store.open({"source": "cursor"})["id"]
        with self.assertRaises(ValueError):
            store.append(sid, [{"kind": "note", "summary": "x"}] * 201)
