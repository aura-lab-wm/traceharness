"""What the record door needs from the allow-list route: every agent's usual session folder, whether it is
on this computer and whether it is listed, and the Python, lab and folder a terminal command must use to
write into this console's lab with this console's code."""
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)


class TestAllowlistDefaults(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-allow-defaults-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home = os.path.realpath(os.path.join(self.tmp, "home"))
        os.makedirs(os.path.join(self.home, ".claude", "projects"))
        self.cfg = os.path.join(self.home, ".traceharness", "capture.json")
        self.lab = os.path.join(self.tmp, "lab")
        self.runs = os.path.join(self.lab, "data", "runs")
        env = mock.patch.dict(os.environ, {"HOME": self.home, "TRACEHARNESS_CAPTURE_CONFIG": self.cfg})
        env.start()
        self.addCleanup(env.stop)

    def client(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from traceharness.backend.capture_api import capture_router
        app = FastAPI()
        app.include_router(capture_router(lambda: self.runs))
        return TestClient(app)

    def get(self, path="/api/capture/allowlist"):
        from traceharness.backend.private_guard import OPT_IN_HEADER
        r = self.client().get(path, headers={OPT_IN_HEADER: "1"})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def test_every_default_folder_is_named_with_its_agent_and_whether_it_exists(self):
        doc = self.get()
        by = {d["path"]: d for d in doc["defaults"]}
        self.assertEqual(by["~/.claude/projects"], {"source": "claude_code", "path": "~/.claude/projects", "exists": True, "listed": False})
        self.assertEqual(by["~/.codex/sessions"]["exists"], False)
        self.assertEqual(by["~/.codex/sessions"]["source"], "codex")
        self.assertEqual({d["source"] for d in doc["defaults"]}, {"claude_code", "codex", "qwen_code", "agy", "cursor"})

    def test_a_listed_default_says_so(self):
        from traceharness.backend.private_guard import OPT_IN_HEADER
        r = self.client().post("/api/capture/allowlist", json={"add": ["~/.claude/projects"]}, headers={OPT_IN_HEADER: "1"})
        self.assertEqual(r.status_code, 200, r.text)
        by = {d["path"]: d for d in r.json()["defaults"]}
        self.assertTrue(by["~/.claude/projects"]["listed"])
        self.assertFalse(by["~/.codex/sessions"]["listed"])

    def test_the_terminal_command_is_given_this_python_and_this_lab(self):
        import traceharness
        doc = self.get()
        here = os.path.dirname(os.path.dirname(os.path.abspath(traceharness.__file__)))     # tests run from a checkout
        self.assertEqual(doc["terminal"], {"python": sys.executable, "lab": self.lab, "cwd": here})

    def test_an_installed_package_needs_no_folder_to_start_in(self):
        import traceharness
        from traceharness.backend import capture_api
        for f in ("/venv/lib/python3.12/site-packages/traceharness/__init__.py",
                  "/usr/lib/python3/dist-packages/traceharness/__init__.py"):
            with mock.patch.object(traceharness, "__file__", f):
                self.assertIsNone(capture_api._code_dir())

    def test_the_status_carries_the_same_allowlist(self):
        doc = self.get("/api/capture/status")
        self.assertIn("defaults", doc["allowlist"])
        self.assertEqual(doc["allowlist"]["terminal"]["lab"], self.lab)


if __name__ == "__main__":
    unittest.main()
