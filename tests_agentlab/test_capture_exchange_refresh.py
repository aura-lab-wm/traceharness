"""Import replaces a run the lab already has only when the archive's copy strictly extends it.

A capture ledger grows by appending: the start span's last_uuid moves, new spans come before a new end
span, and every span in between stays byte for byte. The archive is untrusted, so the decision never
reads its summary.json: the step count is counted from the incoming ledger, and the lab's ledger body
must be a prefix of the incoming one. Anything else is skipped and said; --refresh replaces it anyway.
The lab's index row is never dropped because an archive left it out, and a replaced run's row is
rebuilt from what was written.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_backfill import RESUME_TAIL, copy_fixture     # noqa: E402
from traceharness.capture import backfill, exchange, identity   # noqa: E402

STILL_OPEN = identity.parse_ts("2026-09-10T10:10:00Z")
CLOSED = identity.parse_ts("2026-09-11T00:00:00Z")


def rewrite(src_zip, out_zip, edit):
    """Copy an archive, let `edit(members, manifest)` change it, and re-sign every member."""
    import hashlib
    with zipfile.ZipFile(src_zip) as z:
        members = {i.filename: z.read(i.filename) for i in z.infolist()}
    manifest = json.loads(members.pop("manifest.json"))
    edit(members, manifest)
    manifest["files"] = [{"path": p, "sha256": hashlib.sha256(d).hexdigest(), "size": len(d)}
                         for p, d in sorted(members.items())]
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(manifest))
        for p, d in sorted(members.items()):
            z.writestr(p, d)
    return out_zip


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-xrefresh-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.src = os.path.join(self.tmp, "sessions")
        os.makedirs(self.src)
        self.session = copy_fixture(os.path.join(self.src, "sess-cap-1.jsonl"))
        self.a = os.path.join(self.tmp, "a", "runs")
        self.b = os.path.join(self.tmp, "b", "data", "runs")      # RUNS_ROOT of the lab tmp/b
        self.n = 0

    def grow(self):
        with open(self.session, "a", encoding="utf-8") as f:
            for r in RESUME_TAIL:
                f.write(json.dumps(dict(r, sessionId="sess-cap-1")) + "\n")

    def export(self, runs=None):
        self.n += 1
        out = os.path.join(self.tmp, f"x{self.n}.zip")
        exchange.export_archive(runs or self.a, out)
        return out

    def rows(self, runs):
        with open(os.path.join(runs, "captured", "index.jsonl"), encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def ledger(self, runs, run_id):
        with open(os.path.join(runs, "captured", run_id, "ledger.jsonl"), "rb") as f:
            return f.read()

    def seeded(self):
        """Lab B holds the run as it was while open; lab A then grew it and closed it."""
        backfill.run([self.src], self.a, gap_s=1800, now=STILL_OPEN)
        self.first = self.export()
        exchange.import_archive(self.b, self.first)
        (row,) = self.rows(self.b)
        self.run_id = row["run_id"]
        self.before = (self.ledger(self.b, self.run_id), self.rows(self.b))
        self.grow()
        backfill.run([self.src], self.a, gap_s=1800, now=CLOSED)
        return self.export()

    def cli(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRACEHARNESS_")}
        env["HOME"] = self.tmp
        return subprocess.run([sys.executable, "-B", "-m", "traceharness", *args,
                               "--lab", os.path.join(self.tmp, "b")],
                              cwd=LAB, env=env, capture_output=True, text=True, timeout=120)

    def refused_or_differs(self, path):
        """An inconsistent archive may be refused whole (summary vs ledger) or per run; both write nothing."""
        try:
            rep = exchange.import_archive(self.b, path)
        except exchange.ExchangeError:
            return
        self.assertEqual((rep["refreshed"], rep["differs"]), ([], [self.run_id]))

    def assertUntouched(self):
        self.assertEqual((self.ledger(self.b, self.run_id), self.rows(self.b)), self.before)


class TestAnHonestGrownRun(Base):
    def test_is_refreshed_and_its_row_rebuilt(self):
        rep = exchange.import_archive(self.b, self.seeded())
        self.assertEqual(rep["refreshed"], [self.run_id])
        self.assertEqual(self.ledger(self.b, self.run_id), self.ledger(self.a, self.run_id))
        (row,) = self.rows(self.b)
        self.assertEqual((row["steps"], row.get("open")), (7, None))

    def test_an_open_run_that_closed_without_growing_loses_its_mark(self):
        backfill.run([self.src], self.a, gap_s=1800, now=STILL_OPEN)
        exchange.import_archive(self.b, self.export())
        backfill.run([self.src], self.a, gap_s=1800, now=CLOSED)
        rep = exchange.import_archive(self.b, self.export())
        self.assertEqual(len(rep["refreshed"]), 1)
        self.assertNotIn("open", self.rows(self.b)[0])


class TestACraftedArchiveIsRefused(Base):
    def test_an_inflated_summary_with_a_different_ledger(self):
        def edit(m, _):
            key = f"runs/{self.run_id}/summary.json"
            s = json.loads(m[key])
            s["steps"] = 999
            m[key] = json.dumps(s).encode()
            led = m[f"runs/{self.run_id}/ledger.jsonl"].split(b"\n")
            led[2] = led[2].replace(b'"step": ', b'"step":  ', 1)        # a different body
            m[f"runs/{self.run_id}/ledger.jsonl"] = b"\n".join(led)
        self.refused_or_differs(rewrite(self.seeded(), os.path.join(self.tmp, "bad.zip"), edit))
        self.assertUntouched()

    def test_an_inflated_summary_over_the_same_ledger(self):
        backfill.run([self.src], self.a, gap_s=1800, now=STILL_OPEN)
        z = self.export()
        exchange.import_archive(self.b, z)
        (row,) = self.rows(self.b)
        self.run_id = row["run_id"]
        self.before = (self.ledger(self.b, self.run_id), self.rows(self.b))

        def edit(m, _):
            key = f"runs/{self.run_id}/summary.json"
            s = json.loads(m[key])
            s["steps"] = 999
            m[key] = json.dumps(s).encode()
        self.refused_or_differs(rewrite(z, os.path.join(self.tmp, "bad.zip"), edit))
        self.assertUntouched()

    def test_an_honest_extension_with_an_inflated_summary_never_reaches_the_index(self):
        def edit(m, _):
            key = f"runs/{self.run_id}/summary.json"
            s = json.loads(m[key])
            s["steps"] = 999
            m[key] = json.dumps(s).encode()
            m["index.jsonl"] = b"\n".join(
                json.dumps(dict(json.loads(x), steps=999)).encode() for x in m["index.jsonl"].splitlines() if x.strip())
        try:
            exchange.import_archive(self.b, rewrite(self.seeded(), os.path.join(self.tmp, "big.zip"), edit))
        except exchange.ExchangeError:
            self.assertUntouched()
            return
        (row,) = self.rows(self.b)
        self.assertEqual(row["steps"], 7)

    def test_same_length_different_bytes(self):
        def edit(m, _):
            key = f"runs/{self.run_id}/ledger.jsonl"
            m[key] = self.before[0].replace(b'"step": 1', b'"step":  1', 1)
            self.assertEqual(len(m[key].split(b"\n")), len(self.before[0].split(b"\n")))
        self.seeded()
        bad = rewrite(self.first, os.path.join(self.tmp, "bad.zip"), edit)
        rep = exchange.import_archive(self.b, bad)
        self.assertEqual((rep["refreshed"], rep["differs"]), ([], [self.run_id]))
        self.assertUntouched()

    def test_a_shorter_copy(self):
        backfill.run([self.src], self.a, gap_s=1800, now=STILL_OPEN)
        short = self.export()
        self.grow()
        backfill.run([self.src], self.a, gap_s=1800, now=CLOSED)
        exchange.import_archive(self.b, self.export())
        (row,) = self.rows(self.b)
        self.run_id = row["run_id"]
        self.before = (self.ledger(self.b, self.run_id), self.rows(self.b))
        rep = exchange.import_archive(self.b, short)
        self.assertEqual(rep["refreshed"], [])
        self.assertUntouched()

    def test_an_archive_without_the_row_keeps_the_labs_row(self):
        def edit(m, manifest):
            m.pop("index.jsonl", None)
        rep = exchange.import_archive(self.b, rewrite(self.seeded(), os.path.join(self.tmp, "norow.zip"), edit))
        self.assertEqual(rep["refreshed"], [self.run_id])
        (row,) = self.rows(self.b)
        self.assertEqual((row["run_id"], row["steps"]), (self.run_id, 7))

    def test_the_cli_says_it_differs(self):
        def edit(m, _):
            key = f"runs/{self.run_id}/ledger.jsonl"
            m[key] = self.before[0].replace(b'"step": 1', b'"step":  1', 1)
        self.seeded()
        bad = rewrite(self.first, os.path.join(self.tmp, "bad.zip"), edit)
        p = self.cli("capture", "import", bad)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("differs from the run in this lab; not replaced", p.stdout + p.stderr)
        self.assertUntouched()



class TestRefreshOnRequest(Base):
    def test_refresh_replaces_and_says_so(self):
        def edit(m, _):
            key = f"runs/{self.run_id}/ledger.jsonl"
            m[key] = self.before[0].replace(b'"step": 1', b'"step":  1', 1)
        self.seeded()
        bad = rewrite(self.first, os.path.join(self.tmp, "bad.zip"), edit)
        p = self.cli("capture", "import", bad, "--refresh")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("replaced 1", p.stdout)
        self.assertIn(b'"step":  1', self.ledger(self.b, self.run_id))

    def test_refresh_through_traceharness_import(self):
        def edit(m, _):
            key = f"runs/{self.run_id}/ledger.jsonl"
            m[key] = self.before[0].replace(b'"step": 1', b'"step":  1', 1)
        self.seeded()
        bad = rewrite(self.first, os.path.join(self.tmp, "bad.zip"), edit)
        p = self.cli("import", bad)
        self.assertIn("not replaced", p.stderr)
        self.assertUntouched()
        p = self.cli("import", bad, "--refresh")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("replaced 1", p.stdout)

    def test_refresh_through_the_library(self):
        def edit(m, _):
            key = f"runs/{self.run_id}/ledger.jsonl"
            m[key] = self.before[0].replace(b'"step": 1', b'"step":  1', 1)
        self.seeded()
        bad = rewrite(self.first, os.path.join(self.tmp, "bad.zip"), edit)
        rep = exchange.import_archive(self.b, bad, refresh=True)
        self.assertEqual(rep["replaced"], [self.run_id])


if __name__ == "__main__":
    unittest.main()
