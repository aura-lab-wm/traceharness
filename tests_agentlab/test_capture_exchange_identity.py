"""Export keeps the lineage in identity.json: resumes, forks and subagent links travel with the runs.

Without it, the importing lab got a superseded run's folder with nothing saying what superseded it,
and a subagent run with no parent. An archive that carries lineage is format version 2 (a version 1
reader then asks for an update instead of refusing a member it does not know); one without stays 1.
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

from test_capture_backfill import RESUME_TAIL, copy_fixture     # noqa: E402
from test_capture_cc_subagents import session                    # noqa: E402
from test_capture_exchange import Base                           # noqa: E402
import test_capture_exchange_consistency as consistency          # noqa: E402
from traceharness.capture import backfill, exchange, identity    # noqa: E402

CLOSED = identity.parse_ts("2026-09-11T00:00:00Z")


def relations(runs):
    with open(os.path.join(runs, "captured", "identity.json"), encoding="utf-8") as f:
        return json.load(f)["relations"]


def rows(runs):
    with open(os.path.join(runs, "captured", "index.jsonl"), encoding="utf-8") as f:
        return sorted((json.loads(x) for x in f if x.strip()), key=lambda r: r["run_id"])


class TestLineageTravels(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-xident-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        src = os.path.join(self.tmp, "sessions", "proj")
        os.makedirs(src)
        copy_fixture(os.path.join(src, "sess-cap-1.jsonl"))
        copy_fixture(os.path.join(src, "sess-cap-2.jsonl"), RESUME_TAIL)          # a resume of it
        projects = os.path.join(self.tmp, "sessions", "projects")
        session(os.path.join(projects, "-w", "sess-parent.jsonl"), "sess-parent", 2)
        session(os.path.join(projects, "-w", "sess-parent", "subagents", "agent-abc.jsonl"),
                "sess-parent", 1, prefix="c-", side=True, agent="abc")
        self.a = os.path.join(self.tmp, "a", "runs")
        self.b = os.path.join(self.tmp, "b", "runs")
        backfill.run([src, projects], self.a, gap_s=1800, now=CLOSED)
        self.out = os.path.join(self.tmp, "x.zip")

    def test_the_archive_carries_it_and_says_version_2(self):
        exchange.export_archive(self.a, self.out)
        with zipfile.ZipFile(self.out) as z:
            self.assertIn("identity.json", z.namelist())
            self.assertEqual(json.loads(z.read("manifest.json"))["version"], 2)

    def test_the_importing_lab_has_the_same_lineage_and_rows(self):
        exchange.export_archive(self.a, self.out)
        exchange.import_archive(self.b, self.out)
        self.assertEqual(relations(self.b), relations(self.a))
        self.assertEqual(rows(self.b), rows(self.a))
        superseded = [r for r, v in relations(self.b).items() if v.get("superseded_by")]
        children = [r for r, v in relations(self.b).items() if v.get("parent_session_id")]
        self.assertEqual((len(superseded), len(children)), (1, 1))

    def test_a_partial_export_keeps_only_links_between_runs_it_holds(self):
        exchange.export_archive(self.a, self.out, sources=["claude_code"])
        with zipfile.ZipFile(self.out) as z:
            held = {n.split("/")[1] for n in z.namelist() if n.startswith("runs/")}
            rel = json.loads(z.read("identity.json"))["relations"]
        for rid, v in rel.items():
            self.assertIn(rid, held)
            for k in ("supersedes", "superseded_by", "subagents", "parent_runs"):
                self.assertTrue(set(v.get(k) or []) <= held)


class TestNoLineageStaysVersion1(Base):
    edited = consistency.Consistency.edited

    def setUp(self):
        super().setUp()
        self.export()
        self.cc = next(r for r in self.run_ids if r.startswith("imp-claude-code"))

    def test_plain_export(self):
        with zipfile.ZipFile(self.out) as z:
            self.assertNotIn("identity.json", z.namelist())
            self.assertEqual(json.loads(z.read("manifest.json"))["version"], 1)

    def test_identity_naming_a_run_the_archive_lacks_is_refused(self):
        def edit(m, manifest):
            m["identity.json"] = json.dumps({"relations": {self.cc: {
                "supersedes": ["imp-claude-code-000000000000"], "superseded_by": [], "forked_from": []}}}).encode()
            manifest["version"] = 2
        self.assertRefused(self.edited(edit), "identity.json")

    def test_a_malformed_identity_is_refused(self):
        for bad in ({"relations": []}, {"relations": {self.cc: {"superseded_by": "x"}}},
                    {"relations": {self.cc: {"forked_from": [{"run_id": self.cc, "shared_prefix_len": "2"}]}}}):
            with self.subTest(bad=bad):
                def edit(m, manifest, bad=bad):
                    m["identity.json"] = json.dumps(bad).encode()
                    manifest["version"] = 2
                self.assertRefused(self.edited(edit), "identity.json")


if __name__ == "__main__":
    unittest.main()
