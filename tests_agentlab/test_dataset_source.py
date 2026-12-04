"""How each dataset got onto this computer: recorded, imported or captured.

`dataset_meta.source_of` reads it from the files already on disk (the runs' providers, an import's
provenance.json, the captured store) and /api/overview carries it on every row as `source_kind` and
`source_origin`, so a badge can show it anywhere. The temp-folder fixtures are invented.
"""
import json
import os
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.backend import dataset_meta as DM          # noqa: E402
from traceharness.backend.paths import RUNS_ROOT            # noqa: E402
from traceharness.core.analysis import load_index            # noqa: E402


def _rows(name):
    return load_index(os.path.join(RUNS_ROOT, name))


STUDY = os.path.join(RUNS_ROOT, "study_v04", "index.jsonl")
FULL = "requires the full checkout: data/runs/study_v04 is not in the school package"


@unittest.skipUnless(os.path.isfile(STUDY), FULL)
class RepoDatasetsTest(unittest.TestCase):
    def test_study_v04_was_recorded_by_the_runner(self):
        src = DM.source_of(RUNS_ROOT, "study_v04", _rows("study_v04"))
        self.assertEqual(src["kind"], "recorded")
        self.assertEqual(src["via"], "runner")

    def test_swe_agent_500_was_imported_from_its_hugging_face_dataset(self):
        src = DM.source_of(RUNS_ROOT, "real_swe_agent_500", _rows("real_swe_agent_500"))
        self.assertEqual(src["kind"], "imported")
        self.assertEqual(src["via"], "huggingface")
        self.assertEqual(src["dataset"], "nebius/SWE-agent-trajectories")

    def test_the_claude_code_session_was_captured(self):
        src = DM.source_of(RUNS_ROOT, "captured_claude_code", _rows("captured_claude_code"))
        self.assertEqual(src["kind"], "captured")
        self.assertEqual(src["agent"], "claude_code")

    def test_mock_datasets_count_as_recorded(self):
        src = DM.source_of(RUNS_ROOT, "demo_mock", _rows("demo_mock"))
        self.assertEqual((src["kind"], src.get("mock")), ("recorded", True))

    def test_every_repo_dataset_gets_one_of_three_kinds(self):
        for name in sorted(os.listdir(RUNS_ROOT)):
            if not os.path.exists(os.path.join(RUNS_ROOT, name, "index.jsonl")):
                continue
            with self.subTest(name=name):
                self.assertIn(DM.source_of(RUNS_ROOT, name, _rows(name))["kind"], DM.SOURCE_KINDS)


class OnDiskSignalsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def _dir(self, name, provider="openai", files=None):
        d = os.path.join(self.root, name)
        os.makedirs(d)
        rows = [{"run_id": "r1", "task_id": "t1", "harness_id": "h", "model": "m", "provider": provider}]
        with open(os.path.join(d, "index.jsonl"), "w") as f:
            f.write("".join(json.dumps(r) + "\n" for r in rows))
        for fn, doc in (files or {}).items():
            with open(os.path.join(d, fn), "w") as f:
                json.dump(doc, f)
        return rows

    def test_a_hugging_face_provenance_file_makes_it_imported_and_names_the_source(self):
        rows = self._dir("hf_x", provider="import:huggingface", files={"provenance.json": {
            "source": "huggingface", "dataset": "acme/agent-runs", "url": "https://huggingface.co/datasets/acme/agent-runs",
            "license": "mit", "fetched_at": "2026-01-01T00:00:00Z"}})
        src = DM.source_of(self.root, "hf_x", rows)
        self.assertEqual((src["kind"], src["via"], src["dataset"], src["license"]),
                         ("imported", "huggingface", "acme/agent-runs", "mit"))
        self.assertEqual(src["url"], "https://huggingface.co/datasets/acme/agent-runs")

    def test_a_file_import_names_its_adapter(self):
        rows = self._dir("imp_x", provider="import:openhands")
        src = DM.source_of(self.root, "imp_x", rows)
        self.assertEqual((src["kind"], src["via"], src["adapter"]), ("imported", "file", "openhands"))

    def test_the_captured_store_is_captured_whatever_its_runs_say(self):
        rows = self._dir("captured", provider="openai")
        self.assertEqual(DM.source_of(self.root, "captured", rows)["kind"], "captured")

    def test_a_provenance_file_that_is_not_an_object_is_ignored(self):
        d = os.path.join(self.root, "odd")
        rows = self._dir("odd")
        with open(os.path.join(d, "provenance.json"), "w") as f:
            f.write("[1, 2]")
        self.assertEqual(DM.source_of(self.root, "odd", rows)["kind"], "recorded")

    def test_origin_values_are_short_plain_text(self):
        rows = self._dir("hf_long", provider="import:huggingface", files={"provenance.json": {
            "source": "huggingface", "dataset": "x" * 5000, "license": {"not": "text"}}})
        src = DM.source_of(self.root, "hf_long", rows)
        self.assertLessEqual(len(src["dataset"]), DM.MAX_TEXT)
        self.assertNotIn("license", src)


@unittest.skipUnless(os.path.isfile(STUDY), FULL)
class OverviewRowsTest(unittest.TestCase):
    def test_every_overview_row_carries_its_source(self):
        from traceharness.backend import metrics
        rows = {r["name"]: r for r in metrics.results_dirs()}
        self.assertEqual(rows["study_v04"]["source_kind"], "recorded")
        self.assertEqual(rows["real_swe_agent_500"]["source_kind"], "imported")
        self.assertEqual(rows["real_swe_agent_500"]["source_origin"]["dataset"], "nebius/SWE-agent-trajectories")
        self.assertEqual(rows["captured_claude_code"]["source_kind"], "captured")
        for r in rows.values():
            self.assertIn(r["source_kind"], ("recorded", "imported", "captured"))
            self.assertIsInstance(r["source_origin"], dict)


if __name__ == "__main__":
    unittest.main()
