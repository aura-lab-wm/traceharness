"""The Record door's watcher passes every few seconds, so a pass has to be cheap and the wait exact.

An idle pass used to resolve every session file twice with a full realpath (an lstat per path
component) and parse index.jsonl twice; on 20,000 files that was 1.3 s of CPU, every pass.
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

from test_capture_backfill import copy_fixture       # noqa: E402
from traceharness.capture import adapters, backfill, sniffer   # noqa: E402


class TestOnePassIsCheap(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix="hl-watch-pass-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.root = os.path.join(self.tmp, "projects")
        os.makedirs(os.path.join(self.root, "-w"))
        for i in range(40):
            copy_fixture(os.path.join(self.root, "-w", f"s{i:02d}.jsonl"))

    def test_each_folder_is_resolved_once_not_each_file(self):
        real = os.path.realpath
        with mock.patch("os.path.realpath", side_effect=real) as rp:
            found, errors = adapters.discover([self.root], skip=lambda path, st: True)
        self.assertEqual((found, errors), ([], []))
        self.assertLess(rp.call_count, 10)

    def test_a_linked_file_is_still_resolved_and_kept_out(self):
        outside = os.path.join(self.tmp, "outside")
        os.makedirs(outside)
        copy_fixture(os.path.join(outside, "x.jsonl"))
        os.symlink(os.path.join(outside, "x.jsonl"), os.path.join(self.root, "-w", "link.jsonl"))
        seen = []
        adapters.discover([self.root], skip=lambda path, st: seen.append(path) or True)
        self.assertEqual(len(seen), 40)
        self.assertNotIn(os.path.join(outside, "x.jsonl"), seen)

    def test_the_index_is_read_once_per_pass(self):
        runs = os.path.join(self.tmp, "runs")
        backfill.run([self.root], runs, gap_s=1800)
        real = backfill._indexed_run_ids
        with mock.patch.object(backfill, "_indexed_run_ids", side_effect=real) as idx:
            backfill.run([self.root], runs, gap_s=1800, skip=lambda path, st: True)
        self.assertEqual(idx.call_count, 1)


class TestAnUnchangedIndexIsNotParsedAgain(unittest.TestCase):
    def setUp(self):
        import json
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix="hl-watch-index-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.runs = os.path.join(self.tmp, "runs")
        self.index = os.path.join(self.runs, "captured", "index.jsonl")
        os.makedirs(os.path.dirname(self.index))
        with open(self.index, "w", encoding="utf-8") as f:
            for i in range(3):
                f.write(json.dumps({"run_id": f"r{i}", "open": i == 2, "cost_usd": 0.5, "input_tokens": 10, "output_tokens": 2}) + "\n")

    def test_run_ids_and_totals_come_from_one_parse_while_the_index_stands_still(self):
        import json
        first = (backfill._indexed_run_ids(self.index), sniffer._corpus_totals(self.runs, {}))
        with mock.patch.object(json, "loads", side_effect=AssertionError("parsed again")):
            again = (backfill._indexed_run_ids(self.index), sniffer._corpus_totals(self.runs, {}))
        self.assertEqual(again, first)

    def test_a_rewritten_index_is_read_again(self):
        ids, _ = backfill._indexed_run_ids(self.index)
        with open(self.index, encoding="utf-8") as f:
            rows = f.readlines()
        tmp = self.index + ".tmp-test"
        with open(tmp, "w", encoding="utf-8") as f:
            f.writelines(rows[:1])
        os.replace(tmp, self.index)
        self.assertEqual(len(backfill._indexed_run_ids(self.index)[0]), 1)
        self.assertEqual(sniffer._corpus_totals(self.runs, {})["runs_indexed"], 1)
        self.assertEqual(len(ids), 3)

    def test_the_caller_may_change_what_it_gets(self):
        ids, _ = backfill._indexed_run_ids(self.index)
        ids.add("x")
        self.assertNotIn("x", backfill._indexed_run_ids(self.index)[0])


class TestTheWaitIsTheInterval(unittest.TestCase):
    def test_five_seconds_is_five_not_six(self):
        tmp = tempfile.mkdtemp(prefix="hl-watch-wait-")
        self.addCleanup(shutil.rmtree, tmp, True)
        slept = []
        sniffer._wait(tmp, 5.0, 0.0, slept.append, lambda: False)
        self.assertEqual(sum(slept), 5.0)
        self.assertTrue(all(0 < s <= 2.0 for s in slept), slept)


if __name__ == "__main__":
    unittest.main()
