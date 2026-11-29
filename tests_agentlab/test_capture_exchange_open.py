"""Export keeps an open run open, and a later import refreshes a run that grew.

An open run used to leave with a row made up from its summary, so it arrived as a finished run; and
import skipped every run already present, so the copy that arrived first, however short, stayed
forever.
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

from test_capture_backfill import RESUME_TAIL, copy_fixture     # noqa: E402
from traceharness.capture import backfill, exchange, identity   # noqa: E402

STILL_OPEN = identity.parse_ts("2026-09-10T10:10:00Z")
CLOSED = identity.parse_ts("2026-09-11T00:00:00Z")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-xopen-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.src = os.path.join(self.tmp, "sessions")
        os.makedirs(self.src)
        self.session = copy_fixture(os.path.join(self.src, "sess-cap-1.jsonl"))
        self.a = os.path.join(self.tmp, "a", "runs")
        self.b = os.path.join(self.tmp, "b", "runs")
        self.n = 0

    def grow(self):
        with open(self.session, "a", encoding="utf-8") as f:
            for r in RESUME_TAIL:
                f.write(json.dumps(dict(r, sessionId="sess-cap-1")) + "\n")

    def export(self, runs):
        self.n += 1
        out = os.path.join(self.tmp, f"x{self.n}.zip")
        exchange.export_archive(runs, out)
        return out

    def rows(self, runs):
        with open(os.path.join(runs, "captured", "index.jsonl"), encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def ledger(self, runs, run_id):
        with open(os.path.join(runs, "captured", run_id, "ledger.jsonl"), "rb") as f:
            return f.read()


class TestOpenRunsTravelOpen(Base):
    def test_an_open_run_arrives_open(self):
        backfill.run([self.src], self.a, gap_s=1800, now=STILL_OPEN)
        exchange.import_archive(self.b, self.export(self.a))
        (row,) = self.rows(self.b)
        self.assertIs(row["open"], True)

    def test_a_run_with_no_row_gets_no_made_up_row(self):
        backfill.run([self.src], self.a, gap_s=1800, now=CLOSED)
        os.remove(os.path.join(self.a, "captured", "index.jsonl"))     # a folder the lab never recorded
        exchange.import_archive(self.b, self.export(self.a))
        self.assertFalse(os.path.exists(os.path.join(self.b, "captured", "index.jsonl"))
                         and self.rows(self.b))


class TestReimportRefreshesAGrownRun(Base):
    def test_a_run_that_grew_and_closed_is_refreshed(self):
        backfill.run([self.src], self.a, gap_s=1800, now=STILL_OPEN)
        first = self.export(self.a)
        exchange.import_archive(self.b, first)
        self.grow()
        backfill.run([self.src], self.a, gap_s=1800, now=CLOSED)
        rep = exchange.import_archive(self.b, self.export(self.a))
        (row,) = self.rows(self.b)
        self.assertEqual(rep["refreshed"], [row["run_id"]])
        self.assertEqual((row["steps"], row.get("open")), (7, None))
        self.assertEqual(self.ledger(self.b, row["run_id"]), self.ledger(self.a, row["run_id"]))

    def test_the_same_archive_twice_is_skipped(self):
        backfill.run([self.src], self.a, gap_s=1800, now=CLOSED)
        z = self.export(self.a)
        exchange.import_archive(self.b, z)
        rep = exchange.import_archive(self.b, z)
        self.assertEqual((rep["imported"], rep["refreshed"], len(rep["skipped"])), ([], [], 1))

    def test_a_shorter_copy_never_replaces_a_longer_one(self):
        backfill.run([self.src], self.a, gap_s=1800, now=CLOSED)
        short = self.export(self.a)
        self.grow()
        backfill.run([self.src], self.a, gap_s=1800, now=CLOSED)
        exchange.import_archive(self.b, self.export(self.a))
        rep = exchange.import_archive(self.b, short)
        self.assertEqual(rep["refreshed"], [])
        self.assertEqual(self.rows(self.b)[0]["steps"], 7)

    def test_the_cli_says_how_many_were_refreshed(self):
        import io
        from contextlib import redirect_stdout
        backfill.run([self.src], self.a, gap_s=1800, now=STILL_OPEN)
        exchange.import_archive(self.b, self.export(self.a))
        self.grow()
        backfill.run([self.src], self.a, gap_s=1800, now=CLOSED)
        out = io.StringIO()
        with redirect_stdout(out):
            code = exchange.import_path(self.export(self.a), self.b)
        self.assertEqual(code, 0)
        self.assertIn("refreshed 1", out.getvalue())


if __name__ == "__main__":
    unittest.main()
