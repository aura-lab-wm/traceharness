"""A dataset's summary says which model ran under which harness, with the run count of each pair, so the console
never opens on (or offers) a model and harness that were never run together."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from traceharness.backend import metrics, store


class ConditionRuns(unittest.TestCase):
    def test_both_overviews_count_runs_per_model_and_harness(self):
        # Transport/aggregation fixtures only; these are never added to the corpus.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "sparse"
            target.mkdir()
            pairs = [("alpha", "h-short"), ("alpha", "h-short"), ("alpha", "h-long"), ("beta", "h-wide")]
            rows = [{"run_id": f"fixture-{i}", "task_id": "fixture-task", "harness_id": h, "model": m,
                     "hidden_pass": True} for i, (m, h) in enumerate(pairs)]
            (target / "index.jsonl").write_text("\n".join(json.dumps(row) for row in rows) + "\n")
            with patch.object(metrics, "RUNS_ROOT", str(root)):
                plain = metrics.results_dirs()
            cached = store.overview(runs_root=str(root), db_path=str(root / "index.sqlite"))
            self.assertEqual(plain, cached)
            row = plain[0]
            self.assertEqual(row["condition_runs"], [["alpha", "h-long", 1], ["alpha", "h-short", 2], ["beta", "h-wide", 1]])


if __name__ == "__main__":
    unittest.main()
