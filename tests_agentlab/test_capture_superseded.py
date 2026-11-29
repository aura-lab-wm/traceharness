"""A resumed session contains its parent, so the parent must not be counted again.

A resume copies the earlier conversation into a new file. Both files become runs; the shorter one is
superseded by the longer one (identity.relations). Only the superseding run is indexed, so the run
count, tokens and cost of the captured dataset count that work once. The superseded run's folder and
its lineage in identity.json stay.
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_backfill import RESUME_TAIL, copy_fixture   # noqa: E402
from traceharness.capture import backfill, identity, sniffer  # noqa: E402

CLOSED = identity.parse_ts("2026-09-11T00:00:00Z")
PARENT_IN, TAIL_IN = 13, 2          # the fixture's input tokens, and the resume tail's


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-superseded-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.runs = os.path.join(self.tmp, "runs")
        self.src = os.path.join(self.tmp, "sessions", "proj")
        os.makedirs(self.src)
        copy_fixture(os.path.join(self.src, "sess-cap-1.jsonl"))

    def resume(self):
        copy_fixture(os.path.join(self.src, "sess-cap-2.jsonl"), RESUME_TAIL)

    def rows(self):
        path = os.path.join(self.runs, "captured", "index.jsonl")
        if not os.path.exists(path):
            return []
        with open(path, encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def relations(self):
        with open(os.path.join(self.runs, "captured", "identity.json"), encoding="utf-8") as f:
            return json.load(f)["relations"]


class TestSupersededRunsAreNotSummed(Base):
    def test_only_the_superseding_run_is_indexed(self):
        self.resume()
        backfill.run([self.src], self.runs, gap_s=1800, now=CLOSED)
        rows = self.rows()
        self.assertEqual(len(rows), 1)
        (parent,) = [rid for rid, v in self.relations().items() if v["superseded_by"]]
        self.assertNotIn(parent, [r["run_id"] for r in rows])
        self.assertEqual(rows[0]["input_tokens"], PARENT_IN + TAIL_IN)
        # the superseded run is kept on disk, for its lineage
        self.assertTrue(os.path.isdir(os.path.join(self.runs, "captured", parent)))

    def test_the_report_counts_the_work_once(self):
        self.resume()
        rep = backfill.run([self.src], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual((rep["runs"], rep["superseded"]), (1, 1))
        self.assertEqual(rep["input_tokens"], PARENT_IN + TAIL_IN)
        self.assertEqual(rep["closed_new"], 1)

    def test_a_later_resume_takes_the_parent_out_of_the_index(self):
        backfill.run([self.src], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual(len(self.rows()), 1)
        self.resume()
        backfill.run([self.src], self.runs, gap_s=1800, now=CLOSED)
        rows = self.rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["input_tokens"], PARENT_IN + TAIL_IN)

    def test_the_watcher_totals_count_the_work_once(self):
        self.resume()
        backfill.run([self.src], self.runs, gap_s=1800, now=CLOSED)
        totals = sniffer._corpus_totals(self.runs, {})
        self.assertEqual((totals["runs_indexed"], totals["input_tokens"]), (1, PARENT_IN + TAIL_IN))

    def test_the_console_status_counts_the_work_once(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from traceharness.backend.capture_api import capture_router
        from traceharness.backend.private_guard import OPT_IN_HEADER
        self.resume()
        backfill.run([self.src], self.runs, gap_s=1800, now=CLOSED)
        app = FastAPI()
        app.include_router(capture_router(lambda: self.runs))
        st = TestClient(app).get("/api/capture/status", headers={OPT_IN_HEADER: "1"}).json()
        self.assertEqual((st["runs_indexed"], st["totals"]["input_tokens"]), (1, PARENT_IN + TAIL_IN))


class TestSeedingAdoptsASupersededSource(Base):
    def test_a_superseded_run_counts_as_recorded(self):
        self.resume()
        for name in os.listdir(self.src):              # quiet for an hour, so seeding may adopt them
            p = os.path.join(self.src, name)
            st = os.stat(p)
            os.utime(p, ns=(st.st_mtime_ns - 3600 * 10 ** 9,) * 2)
        backfill.run([self.src], self.runs, gap_s=1800, now=CLOSED)
        rep = sniffer.seed([self.src], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual((rep["seeded"], rep["unrecorded"]), (2, 0))


if __name__ == "__main__":
    unittest.main()
