"""--backfill while a watcher or an import holds the lab says so in one line, not a traceback."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_backfill import copy_fixture          # noqa: E402
from traceharness.capture.lock import CaptureLock       # noqa: E402


class TestBackfillUnderTheLock(unittest.TestCase):
    def test_a_held_lock_is_a_clean_refusal(self):
        tmp = tempfile.mkdtemp(prefix="hl-lockmsg-")
        self.addCleanup(shutil.rmtree, tmp, True)
        src = os.path.join(tmp, "sessions")
        os.makedirs(src)
        copy_fixture(os.path.join(src, "sess-cap-1.jsonl"))
        lab = os.path.join(tmp, "lab")
        runs = os.path.join(lab, "data", "runs")
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRACEHARNESS_")}
        env.update(HOME=tmp, TRACEHARNESS_CAPTURE_CONFIG=os.path.join(tmp, "capture.json"))
        with CaptureLock(runs):
            p = subprocess.run([sys.executable, "-B", "-m", "traceharness.capture", "--backfill", "--yes",
                                "--no-archive", "--path", src, "--lab", lab],
                               cwd=LAB, env=env, capture_output=True, text=True, timeout=120,
                               stdin=subprocess.DEVNULL)
        self.assertEqual(p.returncode, 2, p.stderr)
        self.assertNotIn("Traceback", p.stderr)
        self.assertIn("another capture writer holds", p.stderr)
        self.assertIn("--pause", p.stderr)
        self.assertEqual(p.stdout, "")


if __name__ == "__main__":
    unittest.main()
