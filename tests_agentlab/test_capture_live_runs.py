"""A live session is in the run list while it is live, marked open.

index.jsonl, which the run list and the captured dataset read, used to get a run only once it had been
quiet for the segment gap (30 minutes by default). An open run now has a row from its first pass,
with "open": true and its last activity, rewritten as it grows; the row loses the mark when the run
closes. It is never listed twice.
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
from traceharness.capture import backfill, identity           # noqa: E402

STILL_OPEN = identity.parse_ts("2026-09-10T10:10:00Z")       # minutes after the fixture's last row
GREW_OPEN = identity.parse_ts("2026-09-10T10:09:00Z")
CLOSED = identity.parse_ts("2026-09-11T00:00:00Z")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-live-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.runs = os.path.join(self.tmp, "runs")
        self.src = os.path.join(self.tmp, "sessions")
        os.makedirs(self.src)
        self.session = copy_fixture(os.path.join(self.src, "sess-cap-1.jsonl"))

    def rows(self):
        with open(os.path.join(self.runs, "captured", "index.jsonl"), encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def grow(self):
        with open(self.session, "a", encoding="utf-8") as f:
            for r in RESUME_TAIL:
                f.write(json.dumps(dict(r, sessionId="sess-cap-1")) + "\n")


class TestOpenRunsAreListed(Base):
    def test_an_open_run_has_a_row_marked_open(self):
        rep = backfill.run([self.src], self.runs, gap_s=1800, now=STILL_OPEN)
        self.assertEqual(rep["open"], 1)
        (row,) = self.rows()
        self.assertIs(row["open"], True)
        self.assertTrue(row["last_ts"])
        self.assertEqual(row["steps"], 6)
        # still listed for the watcher's recheck
        with open(os.path.join(self.runs, "captured", "inflight.json"), encoding="utf-8") as f:
            self.assertEqual([r["run_id"] for r in json.load(f)["runs"]], [row["run_id"]])

    def test_the_row_follows_the_run_as_it_grows(self):
        backfill.run([self.src], self.runs, gap_s=1800, now=STILL_OPEN)
        self.grow()
        backfill.run([self.src], self.runs, gap_s=1800, now=GREW_OPEN + 60)
        (row,) = self.rows()
        self.assertIs(row["open"], True)
        self.assertEqual(row["steps"], 7)

    def test_closing_removes_the_mark_and_counts_as_newly_closed(self):
        backfill.run([self.src], self.runs, gap_s=1800, now=STILL_OPEN)
        rep = backfill.run([self.src], self.runs, gap_s=1800, now=CLOSED)
        (row,) = self.rows()
        self.assertNotIn("open", row)
        self.assertEqual((rep["closed_new"], rep["closed_updated"], rep["open"]), (1, 0, 0))

    def test_the_console_run_list_shows_it(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from traceharness.backend.capture_api import capture_router
        from traceharness.backend.private_guard import OPT_IN_HEADER
        backfill.run([self.src], self.runs, gap_s=1800, now=STILL_OPEN)
        app = FastAPI()
        app.include_router(capture_router(lambda: self.runs))
        got = TestClient(app).get("/api/capture/runs", headers={OPT_IN_HEADER: "1"}).json()
        self.assertEqual(got["total"], 1)
        self.assertIs(got["rows"][0]["open"], True)

    def test_the_dataset_reads_it(self):
        from traceharness.core.analysis import load_index
        backfill.run([self.src], self.runs, gap_s=1800, now=STILL_OPEN)
        self.assertEqual([r.get("open") for r in load_index(os.path.join(self.runs, "captured"))], [True])


if __name__ == "__main__":
    unittest.main()
