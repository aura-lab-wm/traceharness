"""A workspace on the captured store asks for its dataset row by name.

The pages decide "no such dataset" from the row, and the rows came only from /api/results, which never
lists `captured`. GET /api/results/<name> answers one row; the private guard keeps `captured` behind the
opt-in, and every list still leaves it out, opt-in or not.
"""
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_scope import make_dir   # noqa: E402

OPT_IN = {"X-Traceharness-Private": "1"}


class TestOneDatasetRow(unittest.TestCase):
    def setUp(self):
        from fastapi.testclient import TestClient
        from traceharness.backend import metrics as M
        from traceharness.backend.app import app
        self.root = tempfile.mkdtemp(prefix="hl-card-")
        self.addCleanup(shutil.rmtree, self.root, True)
        make_dir(self.root, "demo_mock", "t01", model="m")
        make_dir(self.root, "captured", "myproj-secret-prompt-text-deadbeef", model="secret-model")
        patch = mock.patch.object(M, "RUNS_ROOT", self.root)
        patch.start()
        self.addCleanup(patch.stop)
        self.c = TestClient(app)

    def test_a_public_row_is_the_row_the_list_gives(self):
        listed = {d["name"]: d for d in self.c.get("/api/results").json()}
        r = self.c.get("/api/results/demo_mock")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), listed["demo_mock"])

    def test_the_captured_row_needs_the_opt_in(self):
        hidden = self.c.get("/api/results/captured")
        self.assertEqual(hidden.status_code, 404)
        self.assertNotIn("secret", hidden.text)
        for spelling in ("Captured", "CAPTURED"):
            self.assertEqual(self.c.get(f"/api/results/{spelling}").status_code, 404)
        r = self.c.get("/api/results/captured", headers=OPT_IN)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["name"], r.json()["runs"], r.json()["models"]), ("captured", 1, ["secret-model"]))

    def test_the_lists_leave_it_out_even_with_the_opt_in(self):
        for path in ("/api/results", "/api/overview"):
            with self.subTest(path=path):
                r = self.c.get(path, headers=OPT_IN)
                body = r.json()
                rows = body if isinstance(body, list) else body["results"]
                self.assertEqual([d["name"] for d in rows], ["demo_mock"])
                self.assertNotIn("secret-prompt", r.text)
                self.assertNotIn("secret-model", r.text)

    def test_an_unknown_name_is_404(self):
        self.assertEqual(self.c.get("/api/results/nope").status_code, 404)


if __name__ == "__main__":
    unittest.main()
