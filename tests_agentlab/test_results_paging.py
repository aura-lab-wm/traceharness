"""/api/results/<dir>/runs pages on request (old answer unchanged without offset/limit), and /api/overview reads a
results directory again only when its files changed."""
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from starlette.testclient import TestClient               # noqa: E402
from traceharness.backend import metrics as M            # noqa: E402
from traceharness.backend.app import app                 # noqa: E402

PATCH_TOUCHING_TESTS = "diff --git a/tests/test_a.py b/tests/test_a.py\n--- a/tests/test_a.py\n+++ b/tests/test_a.py\n@@ -1 +1 @@\n-x\n+y\n"


def run_row(i):
    return {"run_id": f"r{i:03d}", "task_id": f"t{i % 4}", "harness_id": "h1" if i % 3 else "h2", "model": "m",
            "provider": "import:huggingface" if i % 2 else "mock", "repeat_index": 0, "started_at": "", "steps": i,
            "hidden_pass": bool(i % 2), "tests_modified": False}


class Case(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="th-page-")
        self.addCleanup(shutil.rmtree, self.root, True)
        p = mock.patch.object(M, "RUNS_ROOT", self.root)
        p.start()
        self.addCleanup(p.stop)
        self.rows = [run_row(i) for i in range(30)]
        self.make("big", self.rows)
        self.client = TestClient(app)

    def make(self, name, rows):
        d = os.path.join(self.root, name)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "index.jsonl"), "w") as f:
            f.write("".join(json.dumps(r) + "\n" for r in rows))
        for r in rows:
            os.makedirs(os.path.join(d, r["run_id"]), exist_ok=True)
            with open(os.path.join(d, r["run_id"], "patch.diff"), "w") as f:
                f.write(PATCH_TOUCHING_TESTS if r["run_id"] == "r011" else "")


class Paging(Case):
    def test_without_offset_or_limit_the_answer_is_unchanged(self):
        r = self.client.get("/api/results/big/runs")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), M.rows_for("big"))
        self.assertEqual(len(r.json()), 30)
        self.assertNotIn("x-total-count", r.headers)

    def test_a_page_is_the_same_rows_as_the_full_list_with_the_total_in_a_header(self):
        full = self.client.get("/api/results/big/runs").json()
        for q, want in (("offset=10&limit=5", full[10:15]), ("limit=4", full[:4]), ("offset=28", full[28:]), ("offset=99&limit=3", [])):
            with self.subTest(q=q):
                r = self.client.get(f"/api/results/big/runs?{q}")
                self.assertEqual(r.status_code, 200)
                self.assertEqual(r.json(), want)
                self.assertEqual(r.headers["x-total-count"], "30")

    def test_an_imported_runs_tests_modified_comes_from_its_patch_on_a_page_too(self):
        full = {x["run_id"]: x for x in self.client.get("/api/results/big/runs").json()}
        self.assertIs(full["r011"]["tests_modified"], True)
        page = self.client.get("/api/results/big/runs?offset=11&limit=1").json()
        self.assertEqual(page, [full["r011"]])

    def test_filters_and_paging_together(self):
        full = self.client.get("/api/results/big/runs?harness=h2").json()
        r = self.client.get("/api/results/big/runs?harness=h2&offset=2&limit=3")
        self.assertEqual(r.json(), full[2:5])
        self.assertEqual(r.headers["x-total-count"], str(len(full)))

    def test_bad_paging_values_are_refused(self):
        for q, code in (("limit=0", 400), ("limit=5001", 400), ("offset=-1", 400), ("offset=x", 422), ("limit=1.5", 422)):
            with self.subTest(q=q):
                self.assertEqual(self.client.get(f"/api/results/big/runs?{q}").status_code, code)


class OverviewCache(Case):
    def loads(self):
        calls = []
        real = M.load_index

        def counting(d):
            calls.append(os.path.basename(d))
            return real(d)
        p = mock.patch.object(M, "load_index", counting)
        p.start()
        self.addCleanup(p.stop)
        return calls

    def test_an_unchanged_directory_is_not_read_again(self):
        calls = self.loads()
        first = M.results_dirs()
        self.assertEqual(calls, ["big"])
        self.assertEqual(M.results_dirs(), first)
        self.assertEqual(calls, ["big"])

    def test_a_changed_index_or_provenance_is_read_again(self):
        calls = self.loads()
        M.results_dirs()
        time.sleep(0.01)
        with open(os.path.join(self.root, "big", "index.jsonl"), "a") as f:
            f.write(json.dumps(run_row(30)) + "\n")
        self.assertEqual(M.results_dirs()[0]["runs"], 31)
        with open(os.path.join(self.root, "big", "provenance.json"), "w") as f:
            json.dump({"source": "huggingface", "dataset": "a/b"}, f)
        M.results_dirs()
        self.assertEqual(calls, ["big", "big", "big"])

    def test_a_removed_directory_leaves_the_overview(self):
        self.make("small", self.rows[:3])
        self.assertEqual([d["name"] for d in M.results_dirs()], ["big", "small"])
        shutil.rmtree(os.path.join(self.root, "small"))
        self.assertEqual([d["name"] for d in M.results_dirs()], ["big"])
        self.assertNotIn((self.root, "small"), M._CARDS)     # its card is not kept for a folder that is gone

    def test_a_caller_changing_the_answer_does_not_change_the_next_one(self):
        a = M.results_dirs()
        a[0]["runs"] = -1
        a[0]["tasks"].append("bogus")
        b = M.results_dirs()
        self.assertEqual(b[0]["runs"], 30)
        self.assertNotIn("bogus", b[0]["tasks"])


if __name__ == "__main__":
    unittest.main()
