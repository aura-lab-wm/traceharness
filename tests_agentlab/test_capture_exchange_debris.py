"""Crash debris is never exported.

A writer killed mid-swap leaves <run>.tmp-<pid>/ or <run>.old-<pid>/ (and an import killed mid-write
<run>.tmp-<pid>-<random>/) holding a complete-looking run. Export listed it as a session of its own,
and the importing lab then refused the whole archive ("summary.json names a different run").
"""
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_backfill import copy_fixture                  # noqa: E402
from traceharness.capture import backfill, exchange, identity   # noqa: E402


class TestDebrisStaysHome(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-xdebris-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        src = os.path.join(self.tmp, "sessions")
        os.makedirs(src)
        copy_fixture(os.path.join(src, "sess-cap-1.jsonl"))
        self.a = os.path.join(self.tmp, "a", "runs")
        backfill.run([src], self.a, gap_s=1800, now=identity.parse_ts("2026-09-11T00:00:00Z"))
        cap = os.path.join(self.a, "captured")
        (self.run_id,) = [n for n in os.listdir(cap) if n.startswith("imp-")]
        for debris in (".old-12345", ".tmp-999", ".tmp-999-k3j2h1"):
            shutil.copytree(os.path.join(cap, self.run_id), os.path.join(cap, self.run_id + debris))

    def test_only_the_run_is_exported_and_the_archive_imports(self):
        out = os.path.join(self.tmp, "x.zip")
        rep = exchange.export_archive(self.a, out)
        self.assertEqual(rep["runs"], 1)
        with zipfile.ZipFile(out) as z:
            manifest = json.loads(z.read("manifest.json"))
            folders = {n.split("/")[1] for n in z.namelist() if n.startswith("runs/")}
        self.assertEqual(folders, {self.run_id})
        self.assertEqual([r["run_id"] for r in manifest["runs"]], [self.run_id])
        self.assertEqual(len([s for s in rep["skipped"] if "debris" in s[1]]), 3)
        b = os.path.join(self.tmp, "b", "runs")
        self.assertEqual(exchange.import_archive(b, out)["imported"], [self.run_id])


if __name__ == "__main__":
    unittest.main()
