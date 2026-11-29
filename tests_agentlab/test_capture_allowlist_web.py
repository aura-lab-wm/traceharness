"""What the console may change about capture, and who may ask.

The two capture writes (POST /api/capture/control and /api/capture/allowlist) take the same token gate
as the pause routes: when the server can be reached beyond loopback, they need this process's
X-Pause-Token. And the console may only add what an agent writes sessions into: an existing folder
inside the home folder that is an agent's session folder or below one, never a sensitive one. Broader
folders can still be added from a terminal, where a person types them. Every change is logged, old and
new, and the status shows the log.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-allow-web-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home = os.path.realpath(os.path.join(self.tmp, "home"))
        os.makedirs(self.home)
        self.cfg = os.path.join(self.home, ".traceharness", "capture.json")
        self.runs = os.path.join(self.tmp, "runs")
        env = mock.patch.dict(os.environ, {"HOME": self.home, "TRACEHARNESS_CAPTURE_CONFIG": self.cfg})
        env.start()
        self.addCleanup(env.stop)
        self.projects = os.path.join(self.home, ".claude", "projects")
        self.session_dir = os.path.join(self.projects, "-work-demo")
        os.makedirs(self.session_dir)

    def client(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from traceharness.backend.capture_api import capture_router
        app = FastAPI()
        app.include_router(capture_router(lambda: self.runs))
        return TestClient(app)

    def headers(self, token=None):
        from traceharness.backend.private_guard import OPT_IN_HEADER
        h = {OPT_IN_HEADER: "1"}
        if token is not None:
            h["X-Pause-Token"] = token
        return h

    def post(self, body, token=None):
        return self.client().post("/api/capture/allowlist", json=body, headers=self.headers(token))

    def listed(self):
        if not os.path.exists(self.cfg):
            return []
        with open(self.cfg, encoding="utf-8") as f:
            return json.load(f).get("paths")


class TestTheTokenGate(Base):
    def remote(self):
        p = mock.patch("traceharness.backend.pause_api.token_required", return_value=True)
        p.start()
        self.addCleanup(p.stop)

    def test_allowlist_without_the_token_is_refused_and_writes_nothing(self):
        self.remote()
        r = self.post({"add": [self.session_dir]})
        self.assertEqual(r.status_code, 403)
        self.assertFalse(os.path.exists(self.cfg))

    def test_control_without_the_token_is_refused_and_writes_nothing(self):
        self.remote()
        r = self.client().post("/api/capture/control", json={"action": "pause"}, headers=self.headers())
        self.assertEqual(r.status_code, 403)
        self.assertFalse(os.path.exists(os.path.join(self.runs, "captured", "control.json")))

    def test_a_wrong_token_is_refused(self):
        self.remote()
        self.assertEqual(self.post({"add": [self.session_dir]}, token="nope").status_code, 403)

    def test_the_right_token_works(self):
        from traceharness.backend import pause_api
        self.remote()
        r = self.post({"add": [self.session_dir]}, token=pause_api.PAUSE_TOKEN)
        self.assertEqual(r.status_code, 200, r.text)
        r = self.client().post("/api/capture/control", json={"action": "pause"},
                               headers=self.headers(pause_api.PAUSE_TOKEN))
        self.assertEqual(r.status_code, 200, r.text)

    def test_on_loopback_the_page_needs_no_token(self):
        self.assertEqual(self.post({"add": [self.session_dir]}).status_code, 200)
        r = self.client().post("/api/capture/control", json={"action": "nudge"}, headers=self.headers())
        self.assertEqual(r.status_code, 200)


class TestWhatTheConsoleMayAdd(Base):
    def refused(self, path, words):
        r = self.post({"add": [path]})
        self.assertEqual(r.status_code, 422, r.text)
        self.assertIn(words, r.json()["detail"])
        self.assertEqual(self.listed(), [])

    def test_an_agent_session_folder_and_a_folder_below_one(self):
        self.assertEqual(self.post({"add": [self.projects, self.session_dir]}).status_code, 200)
        self.assertEqual(len(self.listed()), 2)

    def test_the_root_folder(self):
        self.refused("/", "the root folder")

    def test_the_home_folder(self):
        self.refused(self.home, "your home folder")

    def test_a_parent_of_a_session_folder(self):
        self.refused(os.path.join(self.home, ".claude"), "holds an agent's session folder")

    def test_a_folder_outside_the_session_folders(self):
        other = os.path.join(self.home, "work")
        os.makedirs(other)
        self.refused(other, "not inside an agent's session folder")

    def test_a_folder_outside_the_home_folder(self):
        outside = os.path.join(self.tmp, "elsewhere")
        os.makedirs(outside)
        self.refused(outside, "outside your home folder")

    def test_a_missing_folder(self):
        self.refused(os.path.join(self.projects, "nope"), "does not exist")

    def test_a_link_inside_a_session_folder_that_leads_outside(self):
        outside = os.path.join(self.tmp, "elsewhere")
        os.makedirs(outside)
        link = os.path.join(self.projects, "escape")
        os.symlink(outside, link)
        self.refused(link, "outside your home folder")

    def test_sensitive_folders(self):
        for rel in (".ssh", ".gnupg", ".aws", os.path.join(".config", "gcloud"),
                    os.path.join("Library", "Keychains")):
            with self.subTest(rel=rel):
                os.makedirs(os.path.join(self.home, rel), exist_ok=True)
                self.refused(os.path.join(self.home, rel), "sensitive folder")

    def test_a_link_into_a_sensitive_folder(self):
        ssh = os.path.join(self.home, ".ssh")
        os.makedirs(ssh)
        link = os.path.join(self.projects, "keys")
        os.symlink(ssh, link)
        self.refused(link, "sensitive folder")

    def test_defaults_add_only_the_session_folders_that_exist(self):
        r = self.post({"defaults": True})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.listed(), ["~/.claude/projects"])

    def test_a_terminal_can_still_add_a_broader_folder(self):
        other = os.path.join(self.home, "work")
        os.makedirs(other)
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRACEHARNESS_")}
        env.update(HOME=self.home, TRACEHARNESS_CAPTURE_CONFIG=self.cfg)
        p = subprocess.run([sys.executable, "-B", "-m", "traceharness.capture", "--allow", other],
                           cwd=LAB, env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(self.listed(), [other])

    def test_the_console_may_remove_any_listed_entry(self):
        from traceharness.capture import allowlist
        other = os.path.join(self.tmp, "elsewhere")
        os.makedirs(other)
        allowlist.add([other])                                     # added at a terminal
        r = self.post({"remove": [other]})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.listed(), [])


class TestChangesAreLogged(Base):
    def test_the_status_shows_old_and_new(self):
        from traceharness.capture import allowlist
        allowlist.add([self.projects])
        self.post({"add": [self.session_dir]})
        st = self.client().get("/api/capture/status", headers=self.headers()).json()
        last = st["allowlist"]["changes"][-1]
        self.assertEqual((last["via"], last["old"], last["new"]),
                         ("console", ["~/.claude/projects"], ["~/.claude/projects", self.session_dir]))
        self.assertTrue(last["at"])
        self.assertEqual(st["allowlist"]["changes"][0]["via"], "cli")

    def test_a_request_that_changes_nothing_logs_nothing(self):
        self.post({"add": [self.session_dir]})
        self.post({"add": [self.session_dir]})
        from traceharness.capture import allowlist
        self.assertEqual(len(allowlist.describe()["changes"]), 1)


if __name__ == "__main__":
    unittest.main()
