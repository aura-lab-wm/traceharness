"""Two settings the runtime already had, now set from blocks: re-prompts when a reply calls no tool (the stop block's
no_action_retries) and asking a person before an action (the policy block's pause). Left out, a harness is as before."""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import threading
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.core.blocks import compile_blocks               # noqa: E402
from traceharness.core.grader import load_task                     # noqa: E402
from traceharness.core.harness import HarnessConfig, content_hash, run_task   # noqa: E402
from traceharness.core.providers import make_provider              # noqa: E402

BASE = [{"type": "prompt", "text": "Fix it."}, {"type": "tools", "names": ["read_file", "edit_file", "bash", "submit"]}]


def compile_with(stop=None, policy=None):
    blocks = BASE + [{"type": "stop", "max_steps": 10, **(stop or {})}, {"type": "policy", "mode": "strict", **(policy or {})}]
    return compile_blocks(blocks)


class RetriesTest(unittest.TestCase):
    def test_the_stop_block_sets_re_prompts(self):
        out = compile_with(stop={"no_action_retries": 2})
        self.assertTrue(out["ok"], out["errors"])
        self.assertEqual(out["harness"]["no_action_retries"], 2)

    def test_left_out_it_ends_the_run_as_before(self):
        self.assertEqual(compile_with()["harness"]["no_action_retries"], 0)

    def test_bad_counts_are_refused(self):
        for bad in ("2", -1, 11, True, 1.5):
            self.assertFalse(compile_with(stop={"no_action_retries": bad})["ok"], bad)


class PauseTest(unittest.TestCase):
    def test_the_policy_block_sets_where_to_ask(self):
        out = compile_with(policy={"pause": {"before_tools": ["bash"], "on_first_edit": True, "timeout_s": 300, "on_timeout": "deny"}})
        self.assertTrue(out["ok"], out["errors"])
        self.assertEqual(out["harness"]["pause"], {"before_tools": ["bash"], "on_first_edit": True, "timeout_s": 300.0, "on_timeout": "deny"})

    def test_only_what_differs_from_the_defaults_is_kept(self):
        out = compile_with(policy={"pause": {"before_tools": ["bash"], "timeout_s": 900, "on_timeout": "abort", "at_step": []}})
        self.assertEqual(out["harness"]["pause"], {"before_tools": ["bash"]})

    def test_a_pause_that_can_never_match_is_no_pause(self):
        plain = compile_with()
        for empty in ({}, {"timeout_s": 60, "on_timeout": "approve"}, {"before_tools": []}):
            out = compile_with(policy={"pause": empty})
            self.assertEqual(out["harness"]["pause"], {}, empty)
            self.assertEqual(out["hash"], plain["hash"], empty)

    def test_bad_pauses_are_refused(self):
        for bad in ({"before": ["bash"]}, {"before_tools": "bash"}, {"timeout_s": 0, "on_first_edit": True},
                    {"on_timeout": "later", "on_first_edit": True}, "bash"):
            self.assertFalse(compile_with(policy={"pause": bad})["ok"], bad)

    def test_asking_before_a_tool_that_is_not_offered_is_a_warning(self):
        out = compile_with(policy={"pause": {"before_tools": ["write_file"]}})
        self.assertTrue(out["ok"])
        self.assertTrue(any("write_file" in w for w in out["warnings"]), out["warnings"])

    def test_the_default_harness_hash_is_unchanged(self):
        self.assertEqual(content_hash(HarnessConfig()), "e2fb4042aa89")


class RunTest(unittest.TestCase):
    def test_a_compiled_pause_stops_the_run_until_its_timeout_answers(self):
        out = compile_with(policy={"pause": {"before_tools": ["submit"], "timeout_s": 0.5, "on_timeout": "approve"}})
        cfg = HarnessConfig(**{k: v for k, v in out["harness"].items()})
        cfg.tools = ["list_files", "read_file", "edit_file", "run_tests", "submit"]
        task = load_task(os.path.join(LAB, "tasks", "t01_slugify"))
        runs = tempfile.mkdtemp()
        done = {}
        t = threading.Thread(target=lambda: done.setdefault("s", run_task(task, cfg, make_provider("mock", "mock", seed=1), runs, seed=1)))
        t.start()
        t.join(60)
        self.assertFalse(t.is_alive())
        with open(os.path.join(runs, done["s"].run_id, "ledger.jsonl")) as f:
            spans = [json.loads(line).get("span") for line in f if line.strip()]
        shutil.rmtree(runs, ignore_errors=True)
        self.assertIn("pause", spans)
        self.assertIn("intervention", spans)


if __name__ == "__main__":
    unittest.main()
