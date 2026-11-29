"""A timestamp in the future does not keep a run open until that date.

A session recorded on a machine with a wrong clock (or the agy fixture, dated 2027-01-15) used to stay
open, unindexed, and rechecked by nobody until then. A last activity more than FUTURE_TOLERANCE_S past
now is replaced by the source file's modification time: nothing in a file happened after the file was
last written, and unlike "now" that clock does not move, so the run closes one gap after its last write.
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.capture import backfill, cursors, identity, sniffer   # noqa: E402

FIX = os.path.join(LAB, "tests_agentlab", "fixtures", "capture")
NOW = identity.parse_ts("2026-11-27T12:00:00Z")
GAP = 1800


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-future-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.runs = os.path.join(self.tmp, "runs")
        self.src = os.path.join(self.tmp, "sessions")
        os.makedirs(self.src)
        with open(os.path.join(FIX, "cc_session.jsonl"), encoding="utf-8") as f:
            text = f.read().replace("2026-09-10T", "2027-09-10T")        # a clock ten months ahead
        self.session = os.path.join(self.src, "sess-future.jsonl")
        with open(self.session, "w", encoding="utf-8") as f:
            f.write(text)

    def written(self, at):
        os.utime(self.session, (at, at))

    def rows(self):
        with open(os.path.join(self.runs, "captured", "index.jsonl"), encoding="utf-8") as f:
            return [json.loads(x) for x in f if x.strip()]


class TestTheFileClockDecides(Base):
    def test_written_long_ago_it_is_closed(self):
        self.written(NOW - 2 * 3600)
        rep = backfill.run([self.src], self.runs, gap_s=GAP, now=NOW)
        self.assertEqual((rep["closed_new"], rep["open"], rep["future_timestamps"]), (1, 0, 1))
        self.assertNotIn("open", self.rows()[0])

    def test_written_just_now_it_is_open_then_closes_one_gap_later(self):
        self.written(NOW - 60)
        self.assertEqual(backfill.run([self.src], self.runs, gap_s=GAP, now=NOW)["open"], 1)
        rep = backfill.run([self.src], self.runs, gap_s=GAP, now=NOW + GAP)
        self.assertEqual((rep["open"], rep["closed_new"]), (0, 1))

    def test_a_timestamp_inside_the_tolerance_is_believed(self):
        with open(os.path.join(FIX, "cc_session.jsonl"), encoding="utf-8") as f:
            text = f.read()
        with open(self.session, "w", encoding="utf-8") as f:
            f.write(text)
        self.written(NOW - 2 * 3600)
        last = identity.parse_ts("2026-09-10T10:07:05Z")
        near = last - backfill.FUTURE_TOLERANCE_S + 60          # the clock 60 s inside the tolerance
        rep = backfill.run([self.src], self.runs, gap_s=GAP, now=near)
        self.assertEqual((rep["open"], rep["future_timestamps"]), (1, 0))

    def test_the_watcher_schedules_its_recheck_from_the_file_clock(self):
        self.written(NOW - 60)
        sniffer.tick([self.src], self.runs, GAP, now=NOW)
        (c,) = cursors.load(cursors.path_for(self.runs)).values()
        self.assertLessEqual(c["open_until"], NOW + GAP)
        self.assertGreater(c["open_until"], NOW)
        rep = sniffer.tick([self.src], self.runs, GAP, now=NOW + GAP + 1)
        self.assertEqual((rep["files"], rep["closed_new"]), (1, 1))


class TestTheShippedAgyFixture(unittest.TestCase):
    def test_it_closes_once_its_file_has_been_quiet(self):
        tmp = tempfile.mkdtemp(prefix="hl-future-agy-")
        self.addCleanup(shutil.rmtree, tmp, True)
        conv = os.path.join(tmp, "agy", "conversations")
        os.makedirs(conv)
        db = os.path.join(conv, "agy_conversation.db")
        shutil.copy(os.path.join(FIX, "agy_conversation.db"), db)
        os.utime(db, (NOW - 3600, NOW - 3600))
        rep = backfill.run([os.path.join(tmp, "agy")], os.path.join(tmp, "runs"), gap_s=GAP, now=NOW)
        self.assertEqual((rep["closed_new"], rep["open"]), (1, 0))


if __name__ == "__main__":
    unittest.main()
