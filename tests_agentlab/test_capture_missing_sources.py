"""A source that is missing or cannot be read is said out loud, never reported as an empty success.

A typo in --path, a folder blocked by macOS privacy settings, and a corrupt agy database all used to
look exactly like "no sessions here": exit 0 and no error. Only one case stays quiet on purpose: a
source's default folder that its tool never created, because that is simply a tool this machine
does not use.
"""
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_backfill import copy_fixture             # noqa: E402
from traceharness.capture import backfill, presence, sniffer  # noqa: E402

CLOSED = 1.8e9
AS_ROOT = hasattr(os, "geteuid") and os.geteuid() == 0     # root reads a chmod 000 folder anyway


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-missing-")
        self.addCleanup(self._cleanup)
        self.runs = os.path.join(self.tmp, "lab", "data", "runs")
        self.home = os.path.join(self.tmp, "home")
        os.makedirs(self.home)

    def _cleanup(self):
        for dp, dn, _ in os.walk(self.tmp):
            for d in dn:
                try:
                    os.chmod(os.path.join(dp, d), 0o755)
                except OSError:
                    pass
        shutil.rmtree(self.tmp, True)

    def locked_root(self):
        root = os.path.join(self.tmp, "locked")
        os.makedirs(root)
        copy_fixture(os.path.join(root, "sess-cap-1.jsonl"))
        os.chmod(root, 0)
        return root

    def cli(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRACEHARNESS_")}
        env.update(HOME=self.home, TRACEHARNESS_CAPTURE_CONFIG=os.path.join(self.home, "capture.json"))
        return subprocess.run([sys.executable, "-B", "-m", "traceharness.capture", *args,
                               "--lab", os.path.join(self.tmp, "lab"), "--no-archive"],
                              cwd=LAB, env=env, capture_output=True, text=True, timeout=60,
                              stdin=subprocess.DEVNULL)


class TestAMissingPathIsRefused(Base):
    def test_backfill_with_a_missing_path_exits_non_zero_and_names_it(self):
        missing = os.path.join(self.tmp, "does-not-exist")
        p = self.cli("--backfill", "--yes", "--path", missing)
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertIn(missing, p.stderr)
        self.assertIn("does not exist", p.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.runs, "captured", "index.jsonl")))

    def test_watch_with_a_missing_path_does_not_start(self):
        p = self.cli("--watch", "--yes", "--interval", "1", "--path", os.path.join(self.tmp, "nope"))
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertNotIn("watching", p.stderr)

    def test_one_missing_path_among_good_ones_still_refuses(self):
        good = os.path.join(self.tmp, "good")
        os.makedirs(good)
        p = self.cli("--backfill", "--yes", "--path", good, "--path", os.path.join(self.tmp, "nope"))
        self.assertEqual(p.returncode, 2)


@unittest.skipIf(AS_ROOT, "root can read a chmod 000 folder")
class TestAnUnreadableRootIsAnError(Base):
    def test_backfill_reports_the_root(self):
        root = self.locked_root()
        rep = backfill.run([root], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual([e["path"] for e in rep["errors"]], [os.path.realpath(root)])
        self.assertIn("PermissionError", rep["errors"][0]["error"])

    def test_the_cli_exits_1(self):
        p = self.cli("--backfill", "--yes", "--path", self.locked_root())
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)

    def test_the_watcher_status_counts_it(self):
        root = self.locked_root()
        sniffer.tick([root], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual(presence.read(self.runs)["errors"], 1)

    def test_the_watcher_log_names_it_once(self):
        import io
        from contextlib import redirect_stderr
        root = self.locked_root()
        passes = iter([False, False, True])
        err = io.StringIO()
        with redirect_stderr(err):
            sniffer.loop([root], self.runs, gap_s=1800, interval_s=0, stop=lambda: next(passes, True),
                         sleep=lambda _s: None, full_sweep_s=0)
        lines = [x for x in err.getvalue().splitlines() if os.path.realpath(root) in x]
        self.assertEqual(len(lines), 1, err.getvalue())

    def test_a_locked_subfolder_is_counted_but_is_not_a_failure(self):
        root = os.path.join(self.tmp, "home-like")
        ok, locked = os.path.join(root, "ok"), os.path.join(root, "locked")
        os.makedirs(ok)
        os.makedirs(locked)
        copy_fixture(os.path.join(ok, "sess-cap-1.jsonl"))
        os.chmod(locked, 0)
        rep = backfill.run([root], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual((rep["errors"], rep["runs"], rep["unreadable_folders"]), ([], 1, 1))


class TestAllowListedRoots(Base):
    def test_a_default_root_its_tool_never_created_stays_quiet(self):
        with mock.patch.dict(os.environ, {"HOME": self.home}):
            default = os.path.join(self.home, ".codex", "sessions")
            rep = backfill.run([default], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual((rep["errors"], rep["files"]), ([], 0))

    def test_any_other_missing_root_is_an_error(self):
        with mock.patch.dict(os.environ, {"HOME": self.home}):
            gone = os.path.join(self.tmp, "moved-away")
            rep = backfill.run([gone], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual(len(rep["errors"]), 1)
        self.assertEqual(rep["errors"][0]["path"], os.path.realpath(gone))
        self.assertIn("does not exist", rep["errors"][0]["error"])


class TestACorruptAgyDatabaseIsAnError(Base):
    def conversations(self):
        d = os.path.join(self.tmp, "agy", "conversations")
        os.makedirs(d)
        return d

    def test_a_truncated_database(self):
        d = self.conversations()
        good = os.path.join(LAB, "tests_agentlab", "fixtures", "capture", "agy_conversation.db")
        with open(good, "rb") as f:
            head = f.read(2048)                   # the SQLite header survives, the pages do not
        with open(os.path.join(d, "bad.db"), "wb") as f:
            f.write(head)
        rep = backfill.run([os.path.dirname(d)], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual([os.path.basename(e["path"]) for e in rep["errors"]], ["bad.db"])

    def test_a_database_with_another_schema(self):
        d = self.conversations()
        con = sqlite3.connect(os.path.join(d, "other.db"))
        con.execute("create table t (x)")
        con.commit()
        con.close()
        rep = backfill.run([os.path.dirname(d)], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual([os.path.basename(e["path"]) for e in rep["errors"]], ["other.db"])

    def test_a_good_database_is_still_captured(self):
        d = self.conversations()
        shutil.copy(os.path.join(LAB, "tests_agentlab", "fixtures", "capture", "agy_conversation.db"),
                    os.path.join(d, "good.db"))
        rep = backfill.run([os.path.dirname(d)], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual((rep["errors"], rep["by_source"]), ([], {"agy": 1}))


if __name__ == "__main__":
    unittest.main()
