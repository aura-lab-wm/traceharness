"""Session capture end to end from a terminal: scripts/capture_e2e.py, offline, in a scratch HOME.

Backfill, a watcher following a live session, the console API, export and import into a second lab.
About 20 seconds: it waits out a 12-second segment gap to see a live run close.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(LAB, "scripts", "capture_e2e.py")


@unittest.skipUnless(os.path.isfile(SCRIPT), "requires the full checkout: scripts/capture_e2e.py")
class TestCaptureEndToEnd(unittest.TestCase):
    def test_every_check_passes(self):
        out = tempfile.mkdtemp(prefix="hl-capture-e2e-")
        self.addCleanup(shutil.rmtree, out, True)
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRACEHARNESS_")}
        p = subprocess.run([sys.executable, SCRIPT, "--out", out], cwd=LAB, env=env, capture_output=True,
                           text=True, timeout=600, stdin=subprocess.DEVNULL)
        try:
            report = json.loads(p.stdout)
        except ValueError:
            self.fail(f"no report (exit {p.returncode}): {p.stderr[-2000:]}")
        failed = [c for c in report["checks"] if not c["ok"]]
        self.assertEqual(failed, [], json.dumps(report["measured"], indent=1))
        self.assertEqual(p.returncode, 0)
        self.assertGreaterEqual(report["of"], 17)


if __name__ == "__main__":
    unittest.main()
