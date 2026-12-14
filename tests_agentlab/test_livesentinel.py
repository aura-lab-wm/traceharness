"""The live sentinel: record shapes, one watch pass, and the CLI's consent gate.

``pass_once`` is driven through a Forwarder whose opener is the live-sessions
API on a temp store, so the bytes on the wire are the bytes the server stores.
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import unittest
import unittest.mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi import FastAPI                     # noqa: E402
from fastapi.testclient import TestClient       # noqa: E402

import traceharness.backend.live_sessions_api as api   # noqa: E402
from traceharness.livesentinel.forward import Forwarder   # noqa: E402
from traceharness.livesentinel.normalize import events_from_record   # noqa: E402
from traceharness.livesentinel.watch import WatchState, pass_once, read_new   # noqa: E402
from traceharness.livesentinel.__main__ import main as sentinel_main   # noqa: E402


FIXTURES = os.path.join(LAB, "tests_agentlab", "fixtures", "capture")


class TestNormalize(unittest.TestCase):
    def test_shipped_fixtures_yield_the_kinds_each_source_records(self):
        expect = {
            ("cc_session.jsonl", "claude_code"): {"turn", "shell", "tool_call", "tool_result", "usage"},
            ("cx_rollout.jsonl", "codex"): {"status", "turn", "shell", "usage", "file_change"},
            ("cursor_transcript.jsonl", "cursor"): {"turn", "shell", "file_change", "tool_call", "status"},
            ("qwen_chat.jsonl", "qwen_code"): {"turn", "file_change", "usage"},
        }
        for (name, source), kinds in expect.items():
            found = set()
            with open(os.path.join(FIXTURES, name), encoding="utf-8") as f:
                for n, line in enumerate(f, 1):
                    if not line.strip():
                        continue
                    found.update(ev["kind"] for ev in events_from_record(source, json.loads(line), n))
            self.assertTrue(kinds <= found, f"{name} missing {kinds - found}")

    def test_a_known_secret_shape_is_left_for_the_server_but_text_is_clipped(self):
        long = "x" * 500
        ev = events_from_record("claude_code", {
            "type": "user", "timestamp": "2026-09-10T10:00:00Z",
            "message": {"role": "user", "content": long},
        }, 1)[0]
        self.assertLess(len(ev["summary"]), 500)
        self.assertEqual(ev["agent_seq"], 1000)
        self.assertEqual(events_from_record("claude_code", {"type": "permission-mode"}, 1), [])

    def test_cursor_does_not_invent_a_timestamp_or_a_token_count(self):
        evs = events_from_record("cursor", {
            "role": "assistant",
            "message": {"content": [{"type": "tool_use", "name": "Shell", "input": {"command": "ls"}}]},
        }, 3)
        self.assertEqual(evs[0]["kind"], "shell")
        self.assertNotIn("ts", evs[0])
        self.assertTrue(all(e["kind"] != "usage" for e in evs))


class TestQueuedPrompts(unittest.TestCase):
    """A prompt typed while the agent works is kept by Claude Code as a queued_command attachment, not a user line."""
    def _queued(self, prompt, human=True):
        return {"type": "attachment", "uuid": "q1", "timestamp": "2026-09-10T10:05:00Z", "cwd": "/work/demo",
                "attachment": {"type": "queued_command", "prompt": prompt, "commandMode": "prompt",
                               "origin": {"kind": "human" if human else "task"}, "humanTurn": human}}

    def test_a_prompt_typed_mid_turn_is_a_user_turn(self):
        events = events_from_record("claude_code", self._queued([{"type": "text", "text": "also make the list wider"}]), 7)
        self.assertEqual([(e["kind"], e["summary"], e["detail"]["role"]) for e in events], [("turn", "also make the list wider", "user")])
        self.assertEqual(events_from_record("claude_code", self._queued("plain text prompt"), 8)[0]["summary"], "plain text prompt")

    def test_a_queued_command_no_person_typed_and_other_attachments_stay_out(self):
        self.assertEqual(events_from_record("claude_code", self._queued([{"type": "text", "text": "task done"}], human=False), 9), [])
        self.assertEqual(events_from_record("claude_code", {"type": "attachment", "attachment": {"type": "hook_success"}}, 10), [])


PNG_1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="


class TestImages(unittest.TestCase):
    """A screenshot in a prompt or a tool result is named, never stored: its kind, pixel size and file size."""
    def _img(self):
        return {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": PNG_1x1}}

    def test_a_prompt_with_a_screenshot_says_so(self):
        rec = {"type": "user", "uuid": "u1", "timestamp": "2026-09-10T10:00:00Z", "cwd": "/w",
               "message": {"role": "user", "content": [{"type": "text", "text": "this page is broken"}, self._img()]}}
        ev = events_from_record("claude_code", rec, 3)
        self.assertEqual(ev[0]["kind"], "turn")
        self.assertIn("this page is broken", ev[0]["summary"])
        self.assertIn("1 image attached (PNG 1×1, under 1 KB)", ev[0]["summary"])
        self.assertEqual(ev[0]["detail"]["images"], 1)
        self.assertNotIn(PNG_1x1, json.dumps(ev))

    def test_a_prompt_that_is_only_a_screenshot_is_still_a_turn(self):
        rec = {"type": "user", "uuid": "u2", "message": {"role": "user", "content": [self._img(), self._img()]}}
        ev = events_from_record("claude_code", rec, 4)
        self.assertEqual([(e["kind"], e["summary"]) for e in ev], [("turn", "2 images attached (PNG 1×1, under 1 KB in all)")])

    def test_a_tool_that_returns_an_image_says_what_it_returned(self):
        rec = {"type": "user", "uuid": "u3", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "t1", "content": [self._img()]}]}}
        ev = events_from_record("claude_code", rec, 5)
        self.assertEqual((ev[0]["kind"], ev[0]["summary"], ev[0]["detail"]["images"]), ("tool_result", "1 image returned (PNG 1×1, under 1 KB)", 1))

    def test_the_note_claude_code_adds_about_a_shrunk_image_is_a_note_not_a_prompt(self):
        rec = {"type": "user", "uuid": "m1", "isMeta": True,
               "message": {"role": "user", "content": "[Image: original 2880x1800, displayed at 2420x1512. Multiply coordinates by 1.19]"}}
        ev = events_from_record("claude_code", rec, 7)
        self.assertEqual([(e["kind"], e["summary"][:40]) for e in ev], [("note", "[Image: original 2880x1800, displayed at")])

    def test_a_screenshot_in_a_prompt_typed_mid_turn_says_so(self):
        rec = {"type": "attachment", "uuid": "q2", "attachment": {"type": "queued_command", "humanTurn": True,
               "prompt": [{"type": "text", "text": "[Image #5] see this"}, self._img()]}}
        ev = events_from_record("claude_code", rec, 6)
        self.assertIn("1 image attached", ev[0]["summary"])


class TestHarnessFacts(unittest.TestCase):
    """What harness a session ran under: the app's version, branch, entry point and permission or approval mode."""
    def test_claude_code_lines_carry_version_branch_and_entry_point(self):
        rec = {"type": "user", "uuid": "u1", "version": "2.1.337", "gitBranch": "main", "entrypoint": "cli", "sessionKind": "bg",
               "message": {"role": "user", "content": "rename the tab"}}
        d = events_from_record("claude_code", rec, 1)[0]["detail"]
        self.assertEqual((d["harness_version"], d["git_branch"], d["entrypoint"], d["session_kind"]), ("2.1.337", "main", "cli", "bg"))

    def test_a_permission_mode_line_is_a_status_with_the_mode(self):
        ev = events_from_record("claude_code", {"type": "permission-mode", "permissionMode": "plan"}, 2)
        self.assertEqual([(e["kind"], e["summary"], e["detail"]["permission_mode"]) for e in ev], [("status", "permission mode: plan", "plan")])

    def test_codex_says_its_version_approval_sandbox_and_effort(self):
        meta = events_from_record("codex", {"type": "session_meta", "payload": {"cwd": "/w", "cli_version": "0.48.0"}}, 1)[0]["detail"]
        self.assertEqual(meta["harness_version"], "0.48.0")
        ctx = events_from_record("codex", {"type": "turn_context", "payload": {"model": "gpt-5-codex", "approval_policy": "on-request",
                                                                               "sandbox_policy": {"mode": "workspace-write"}, "effort": "high"}}, 2)[0]["detail"]
        self.assertEqual((ctx["approval_policy"], ctx["sandbox"], ctx["reasoning_effort"]), ("on-request", "workspace-write", "high"))


class TestWatch(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="th-sentinel-")
        self.sessions = tempfile.mkdtemp(prefix="th-sentinel-src-")
        self.addCleanup(shutil.rmtree, self.root, True)
        self.addCleanup(shutil.rmtree, self.sessions, True)
        self._prev_root = os.environ.get("TRACEHARNESS_LIVE_ROOT")
        self._prev_token = os.environ.get("TRACEHARNESS_LIVE_TOKEN")
        os.environ["TRACEHARNESS_LIVE_ROOT"] = self.root
        os.environ.pop("TRACEHARNESS_LIVE_TOKEN", None)
        api.reset_store()
        app = FastAPI()
        app.include_router(api.router)
        self.http = TestClient(app)

        def opener(method, path, body):
            r = self.http.request(method, path, json=body)
            try:
                parsed = r.json()
            except ValueError:
                parsed = {}
            return r.status_code, parsed

        self.forwarder = Forwarder("http://sentinel.test", opener=opener)
        self.state = WatchState()
        self.addCleanup(self._restore_env)

    def _restore_env(self):
        if self._prev_root is None:
            os.environ.pop("TRACEHARNESS_LIVE_ROOT", None)
        else:
            os.environ["TRACEHARNESS_LIVE_ROOT"] = self._prev_root
        if self._prev_token is None:
            os.environ.pop("TRACEHARNESS_LIVE_TOKEN", None)
        else:
            os.environ["TRACEHARNESS_LIVE_TOKEN"] = self._prev_token
        api.reset_store()

    def _write(self, name, lines, folder=None):
        folder = folder or self.sessions
        path = os.path.join(folder, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            for line in lines:
                f.write(line + "\n")
        return path

    def _claude(self, text="Fix the slug"):
        return json.dumps({
            "type": "user", "uuid": "u1", "parentUuid": None, "sessionId": "s1",
            "cwd": "/work/demo", "version": "2.1.3", "timestamp": "2026-09-10T10:00:00Z",
            "message": {"role": "user", "content": text},
        })

    def test_from_start_forwards_a_session_and_a_second_pass_does_not_repeat_it(self):
        self._write("s.jsonl", [self._claude()])
        first = pass_once(self.state, [self.sessions], self.forwarder, now=1000.0, from_start=True, quiet_s=120)
        self.assertEqual(first["opened"], 1)
        self.assertGreaterEqual(first["events"], 1)
        self.assertEqual(first["errors"], [])
        second = pass_once(self.state, [self.sessions], self.forwarder, now=1001.0, from_start=True, quiet_s=120)
        self.assertEqual(second["events"], 0)
        self.assertEqual(second["opened"], 0)
        rows = self.http.get("/api/live-sessions").json()["sessions"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["source"], "claude_code")
        self.assertEqual(rows[0]["title"], "Fix the slug")
        self.assertEqual(rows[0]["cwd"], "/work/demo")

    def test_tail_ignores_what_was_already_there_then_forwards_a_new_line(self):
        path = self._write("s.jsonl", [self._claude("already here")])
        first = pass_once(self.state, [self.sessions], self.forwarder, now=1000.0, from_start=False, quiet_s=120)
        self.assertEqual(first["opened"], 0)
        with open(path, "a", encoding="utf-8") as f:
            f.write(self._claude("a new turn") + "\n")
        second = pass_once(self.state, [self.sessions], self.forwarder, now=1002.0, from_start=False, quiet_s=120)
        self.assertEqual(second["opened"], 1)
        self.assertGreaterEqual(second["events"], 1)
        titles = [r["title"] for r in self.http.get("/api/live-sessions").json()["sessions"]]
        self.assertIn("a new turn", titles)
        self.assertNotIn("already here", titles)

    def test_a_partial_line_waits_for_its_newline(self):
        path = self._write("s.jsonl", [])
        with open(path, "ab") as f:
            f.write(b'{"type":"user"')
        lines, offset, truncated = read_new(path, 0)
        self.assertEqual(lines, [])
        self.assertEqual(offset, 0)
        self.assertFalse(truncated)
        with open(path, "ab") as f:
            f.write(b'}\n')
        lines, offset, _truncated = read_new(path, 0)
        self.assertEqual(len(lines), 1)
        self.assertGreater(offset, 0)

    def test_quiet_file_closes_the_session(self):
        self._write("s.jsonl", [self._claude()])
        pass_once(self.state, [self.sessions], self.forwarder, now=1000.0, from_start=True, quiet_s=30)
        closed = pass_once(self.state, [self.sessions], self.forwarder, now=1040.0, from_start=False, quiet_s=30)
        self.assertEqual(closed["closed"], 1)
        row = self.http.get("/api/live-sessions").json()["sessions"][0]
        self.assertEqual(row["status"], "completed")

    def test_one_conversation_stays_one_session_when_it_goes_quiet_and_resumes(self):
        path = self._write("conv.jsonl", [self._claude("first prompt")])
        pass_once(self.state, [self.sessions], self.forwarder, now=1000.0, from_start=True, quiet_s=30)
        pass_once(self.state, [self.sessions], self.forwarder, now=1040.0, from_start=False, quiet_s=30)
        with open(path, "a", encoding="utf-8") as f:
            f.write(self._claude("second prompt") + "\n")
        pass_once(self.state, [self.sessions], self.forwarder, now=1050.0, from_start=False, quiet_s=30)
        rows = self.http.get("/api/live-sessions").json()["sessions"]
        self.assertEqual(len(rows), 1, [r["title"] for r in rows])
        self.assertEqual(rows[0]["status"], "active")
        self.assertEqual(rows[0]["title"], "first prompt")
        events = self.http.get(f"/api/live-sessions/{rows[0]['id']}").json()["events"]
        self.assertEqual([e["summary"] for e in events if e["kind"] == "turn"], ["first prompt", "second prompt"])

    def test_a_restarted_watcher_adds_to_the_same_session_by_line_place_in_the_file(self):
        path = self._write("conv.jsonl", [self._claude("first prompt"), self._claude("second prompt")])
        pass_once(self.state, [self.sessions], self.forwarder, now=1000.0, from_start=True, quiet_s=30)
        pass_once(self.state, [self.sessions], self.forwarder, now=1040.0, from_start=False, quiet_s=30)
        restarted = WatchState()                       # a new watcher starts at the end of the file
        pass_once(restarted, [self.sessions], self.forwarder, now=2000.0, from_start=False, quiet_s=30)
        with open(path, "a", encoding="utf-8") as f:
            f.write(self._claude("third prompt") + "\n")
        pass_once(restarted, [self.sessions], self.forwarder, now=2001.0, from_start=False, quiet_s=30)
        rows = self.http.get("/api/live-sessions").json()["sessions"]
        self.assertEqual(len(rows), 1, [r["title"] for r in rows])
        events = self.http.get(f"/api/live-sessions/{rows[0]['id']}").json()["events"]
        self.assertEqual([e["summary"] for e in events if e["kind"] == "turn"], ["first prompt", "second prompt", "third prompt"])

    def test_a_session_whose_first_lines_hold_no_prompt_takes_its_title_from_the_first_prompt(self):
        reply = json.dumps({"type": "assistant", "uuid": "a1", "sessionId": "s1", "cwd": "/work/demo", "timestamp": "2026-09-10T10:00:00Z",
                            "message": {"role": "assistant", "model": "m", "content": [{"type": "text", "text": "working on it"}]}})
        path = self._write("conv.jsonl", [reply])
        pass_once(self.state, [self.sessions], self.forwarder, now=1000.0, from_start=True, quiet_s=30)
        with open(path, "a", encoding="utf-8") as f:
            f.write(self._claude("rename the tab") + "\n")
        pass_once(self.state, [self.sessions], self.forwarder, now=1001.0, from_start=False, quiet_s=30)
        rows = self.http.get("/api/live-sessions").json()["sessions"]
        self.assertEqual([r["title"] for r in rows], ["rename the tab"])

    def test_harness_facts_are_sent_once_and_again_only_when_they_change(self):
        def line(text, version):
            return json.dumps({"type": "user", "uuid": text, "parentUuid": None, "sessionId": "s1", "cwd": "/work/demo",
                               "timestamp": "2026-09-10T10:00:00Z", "version": version, "gitBranch": "main", "entrypoint": "cli",
                               "message": {"role": "user", "content": text}})
        mode = json.dumps({"type": "permission-mode", "permissionMode": "auto", "sessionId": "s1"})
        self._write("conv.jsonl", [line("one", "2.1.0"), mode, line("two", "2.1.0"), mode, line("three", "2.1.1")])
        pass_once(self.state, [self.sessions], self.forwarder, now=1000.0, from_start=True, quiet_s=30)
        row = self.http.get("/api/live-sessions").json()["sessions"][0]
        events = self.http.get(f"/api/live-sessions/{row['id']}").json()["events"]
        turns = [e for e in events if e["kind"] == "turn"]
        self.assertEqual([sorted(k for k in e["detail"] if k in ("harness_version", "git_branch", "entrypoint")) for e in turns],
                         [["entrypoint", "git_branch", "harness_version"], [], ["harness_version"]])
        self.assertEqual([e["summary"] for e in events if e["kind"] == "status"], ["permission mode: auto"])
        self.assertEqual(row["harness"], {"harness_version": "2.1.1", "git_branch": "main", "entrypoint": "cli", "permission_mode": "auto"})

    def test_subagent_files_are_not_a_second_session(self):
        self._write("parent.jsonl", [self._claude("parent")])
        self._write(os.path.join("subagents", "child.jsonl"), [self._claude("child")])
        report = pass_once(self.state, [self.sessions], self.forwarder, now=1000.0, from_start=True, quiet_s=120)
        self.assertEqual(report["opened"], 1)
        titles = [r["title"] for r in self.http.get("/api/live-sessions").json()["sessions"]]
        self.assertEqual(titles, ["parent"])


class TestCli(unittest.TestCase):
    def test_refuses_without_yes_when_there_is_no_terminal(self):
        folder = tempfile.mkdtemp(prefix="th-sentinel-cli-")
        self.addCleanup(shutil.rmtree, folder, True)
        with unittest.mock.patch("sys.stdin.isatty", return_value=False):
            code = sentinel_main(["--once", "--path", folder])
        self.assertEqual(code, 2)

    def test_once_posts_to_a_local_server(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        hits = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers.get("content-length") or 0)
                body = json.loads(self.rfile.read(n).decode() or "{}")
                hits.append((self.path, body, self.headers.get("authorization")))
                if self.path == "/api/live-sessions":
                    payload = {"id": "ls0123456789abcdef", "status": "active"}
                else:
                    payload = {"accepted": len(body.get("events") or []), "event_count": 1}
                raw = json.dumps(payload).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, *_a):
                return

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        port = httpd.server_address[1]
        import threading
        threading.Thread(target=httpd.serve_forever, daemon=True).start()

        def stop():
            httpd.shutdown()
            httpd.server_close()

        self.addCleanup(stop)
        folder = tempfile.mkdtemp(prefix="th-sentinel-http-")
        self.addCleanup(shutil.rmtree, folder, True)
        with open(os.path.join(folder, "s.jsonl"), "w", encoding="utf-8") as f:
            f.write(json.dumps({
                "type": "user", "uuid": "u1", "parentUuid": None, "sessionId": "s",
                "cwd": "/work", "version": "2.1.3", "timestamp": "2026-09-10T10:00:00Z",
                "message": {"role": "user", "content": "hello from cli"},
            }) + "\n")
        code = sentinel_main(["--once", "--yes", "--from-start", "--path", folder,
                              "--server", f"http://127.0.0.1:{port}", "--token", "t0k"])
        self.assertEqual(code, 0, hits)
        paths = [h[0] for h in hits]
        self.assertIn("/api/live-sessions", paths)
        self.assertTrue(any(p.endswith("/events") for p in paths))
        self.assertTrue(all(h[2] == "Bearer t0k" for h in hits))
