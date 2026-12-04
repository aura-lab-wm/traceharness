"""Readers of an imported run's tokens follow the importer's meaning of input_tokens.

Codex and Qwen now store the uncached prompt as input (test_capture_token_meaning.py), like Claude
Code. The Tokens page, the run total and the step's cached share must add the cache back for them.
"""
import json
import os
import shutil
import tempfile
import unittest

from traceharness.capture import regen
from traceharness.core import tokens as T

FIXDIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "capture")
CODEX_PROMPTS = [1840, 2100, 2400, 2600]
CODEX_OUTPUT = 96 + 120 + 40 + 24
QWEN_PROMPTS = [1200, 1400]


def regenerated(fixture: str, adapter: str):
    out = tempfile.mkdtemp(prefix="hl-cacheread-")
    try:
        runs = regen.regenerate(os.path.join(FIXDIR, fixture), out, 1800, adapter=adapter)
        with open(os.path.join(out, runs[0].run_id, "ledger.jsonl"), encoding="utf-8") as f:
            spans = [json.loads(line) for line in f]
        return runs[0], spans
    finally:
        shutil.rmtree(out, ignore_errors=True)


class TestTokensPageAddsTheCacheBack(unittest.TestCase):
    def test_codex_and_qwen_prompts_are_the_whole_prompt(self):
        for fixture, adapter, want in (("cx_rollout.jsonl", "codex", CODEX_PROMPTS),
                                       ("qwen_chat.jsonl", "qwen_code", QWEN_PROMPTS)):
            with self.subTest(adapter=adapter):
                _, spans = regenerated(fixture, adapter)
                calls = T.run_profile(spans)["calls"]
                self.assertEqual([c["prompt"] for c in calls], want)

    def test_the_cached_share_never_passes_the_prompt(self):
        _, spans = regenerated("cx_rollout.jsonl", "codex")
        for c in T.run_profile(spans)["calls"]:
            self.assertLessEqual(c["cached"], c["prompt"])


class TestRunTotal(unittest.TestCase):
    def test_a_codex_run_total_counts_its_cache(self):
        run, _ = regenerated("cx_rollout.jsonl", "codex")
        row = json.loads(run.summary.to_json())
        self.assertEqual(T.run_total_tokens(row), sum(CODEX_PROMPTS) + CODEX_OUTPUT)

    def test_a_claude_code_run_total_counts_its_cache(self):
        row = {"import_source": "claude_code", "input_tokens": 13, "output_tokens": 7,
               "cache_read_tokens": 130000, "cache_write_tokens": 500}
        self.assertEqual(T.run_total_tokens(row), 13 + 7 + 130000 + 500)

    def test_a_source_that_counts_the_cache_inside_input_is_not_counted_twice(self):
        row = {"input_tokens": 900, "output_tokens": 50, "cache_read_tokens": 600}
        self.assertEqual(T.run_total_tokens(row), 950)

    def test_unrecorded_usage_stays_unknown(self):
        self.assertIsNone(T.run_total_tokens({"input_tokens": None, "output_tokens": 3}))

    def test_an_older_row_without_cache_counts_is_input_plus_output(self):
        self.assertEqual(T.run_total_tokens({"import_source": "claude_code", "input_tokens": 56,
                                             "output_tokens": 4970}), 5026)


class TestEveryRunTotalAgrees(unittest.TestCase):
    """The Runs list, the run's outcome and the analysis tables all show the same total."""

    def setUp(self):
        run, spans = regenerated("cx_rollout.jsonl", "codex")
        self.row, self.spans = json.loads(run.summary.to_json()), spans
        self.want = sum(CODEX_PROMPTS) + CODEX_OUTPUT

    def test_analysis_tokens_of(self):
        from traceharness.core.analysis import tokens_of
        self.assertEqual(tokens_of(self.row), self.want)
        self.assertIsNone(tokens_of({"input_tokens": None, "output_tokens": 4}))

    def test_the_console_run_features(self):
        from traceharness.core.console import run_features
        from traceharness.core.trajtest import Trajectory
        r = self.row
        t = Trajectory(r["run_id"], r["task_id"], r["harness_id"], r["model"], r, self.spans)
        self.assertEqual(run_features(t)["tokens"], self.want)

    def test_the_run_outcome(self):
        from traceharness.backend.fork import outcome_of
        self.assertEqual(outcome_of("unused", self.row["run_id"], self.spans, self.row)["tokens"], self.want)


class TestTheLedgerEndTotal(unittest.TestCase):
    """The run's own ledger says the same total in its end span ("Ended · N tokens")."""

    def test_a_captured_codex_run(self):
        _, spans = regenerated("cx_rollout.jsonl", "codex")
        end = [s for s in spans if s.get("span") == "invoke_agent" and s.get("status") == "end"][0]
        self.assertEqual(end["total_tokens"], sum(CODEX_PROMPTS) + CODEX_OUTPUT)

    def test_an_imported_claude_code_run(self):
        from traceharness.backend.importers.common import Event, Session, convert
        out = tempfile.mkdtemp(prefix="hl-endtotal-")
        self.addCleanup(shutil.rmtree, out, True)
        u = {"input_tokens": 3, "output_tokens": 40, "cache_read_input_tokens": 9000, "cache_creation_input_tokens": 500}
        ev = [Event("user", ts="2026-07-10T12:00:00.000Z", text="fix it"),
              Event("tool_call", ts="2026-07-10T12:00:03.000Z", call_id="a", name="Read",
                    args={"file_path": "/w/a.py"}, usage=dict(u), request_id="r1"),
              Event("tool_result", ts="2026-07-10T12:00:04.000Z", call_id="a", text="x", ok=True)]
        s = convert(Session(source="claude_code", session_id="s", events=ev), out, "t", {"id": "cc"})
        with open(os.path.join(out, s.run_id, "ledger.jsonl"), encoding="utf-8") as f:
            end = [json.loads(line) for line in f][-1]
        self.assertEqual(end["total_tokens"], 3 + 40 + 9000 + 500)


class TestTheBrowserListMatches(unittest.TestCase):
    def test_data_js_names_the_same_sources(self):
        import re
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(root, "traceharness", "frontend", "src", "rig", "data.js"), encoding="utf-8") as f:
            m = re.search(r"CACHE_OUTSIDE_INPUT = new Set\(\[([^\]]*)\]\)", f.read())
        self.assertIsNotNone(m)
        self.assertEqual(set(re.findall(r"'([^']+)'", m.group(1))), set(T.CACHE_OUTSIDE_INPUT))


class TestStepPrompt(unittest.TestCase):
    def test_a_codex_step_carries_its_whole_prompt(self):
        _, spans = regenerated("cx_rollout.jsonl", "codex")
        chats = [s for s in T.step_fields(spans) if s.get("span") == "chat"]
        self.assertEqual([s["prompt_tokens"] for s in chats], CODEX_PROMPTS)

    def test_a_lab_step_prompt_is_its_input(self):
        spans = [{"span": "invoke_agent", "status": "start"},
                 {"span": "chat", "gen_ai.usage.input_tokens": 400, "gen_ai.usage.output_tokens": 9,
                  "gen_ai.usage.cache_read_input_tokens": 100}]
        chat = [s for s in T.step_fields(spans) if s.get("span") == "chat"][0]
        self.assertEqual(chat["prompt_tokens"], 400)


if __name__ == "__main__":
    unittest.main()
