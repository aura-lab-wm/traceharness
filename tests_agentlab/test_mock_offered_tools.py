"""The mock model calls only the tools it is offered, as a real model must: with edit_file and no write_file
(Build a harness's default stack) it makes its change with edit_file, and the change lands."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.core.grader import load_task                   # noqa: E402
from traceharness.core.harness import HarnessConfig, run_task     # noqa: E402
from traceharness.core.providers import make_provider            # noqa: E402

DEFAULT_TOOLS = ["list_files", "read_file", "edit_file", "run_tests", "submit"]


def calls(out, run_id):
    with open(os.path.join(out, run_id, "ledger.jsonl")) as f:
        rows = [json.loads(line) for line in f if line.strip()]
    return [r.get("gen_ai.tool.name") for r in rows if r.get("span") == "execute_tool"]


class OfferedToolsTest(unittest.TestCase):
    def test_without_write_file_the_mock_edits_and_never_calls_a_tool_it_was_not_offered(self):
        task = load_task(os.path.join(LAB, "tasks", "t01_slugify"))
        passed, offered_only, edited = 0, True, 0
        for seed in range(20):
            out = tempfile.mkdtemp()
            s = run_task(task, HarnessConfig(tools=list(DEFAULT_TOOLS)), make_provider("mock", "mock", seed=seed), out, seed=seed)
            used = calls(out, s.run_id)
            offered_only &= all(t in DEFAULT_TOOLS for t in used if t)
            edited += "edit_file" in used
            passed += bool(s.hidden_pass)
        self.assertTrue(offered_only)
        self.assertGreaterEqual(edited, 15)
        self.assertGreater(passed, 0)


if __name__ == "__main__":
    unittest.main()
