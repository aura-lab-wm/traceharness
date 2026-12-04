"""One meaning of input_tokens across capture sources, so totals add like with like.

Claude Code and agy report the uncached prompt as input and the cache separately. Codex
(`last_token_usage.input_tokens`) and Qwen (`promptTokenCount`) report the whole prompt, cache
included. Captured ledgers use the first meaning everywhere: input + cache read + cache write is the
whole prompt, and each token is priced once.
"""
import json
import os
import shutil
import tempfile
import unittest

from traceharness.capture import regen
from traceharness.core import providers as P

FIXDIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "capture")

# whole prompt per model call, as the source file states it
CODEX_PROMPTS = [1840, 2100, 2400, 2600]
CODEX_OUTPUT = 96 + 120 + 40 + 24
QWEN_PROMPTS = [1200, 1400]
QWEN_OUTPUT = 100


def chats_and_end(fixture: str, adapter: str):
    out = tempfile.mkdtemp(prefix="hl-tokmeaning-")
    try:
        runs = regen.regenerate(os.path.join(FIXDIR, fixture), out, 1800, adapter=adapter)
        with open(os.path.join(out, runs[0].run_id, "ledger.jsonl"), encoding="utf-8") as f:
            spans = [json.loads(line) for line in f]
        return runs[0], [s for s in spans if s["span"] == "chat"], spans[-1]
    finally:
        shutil.rmtree(out, ignore_errors=True)


def whole_prompt(span: dict) -> int:
    return (span["gen_ai.usage.input_tokens"] + span["gen_ai.usage.cache_read_input_tokens"]
            + span["gen_ai.usage.cache_creation_input_tokens"])


class TestInputExcludesTheCache(unittest.TestCase):
    def test_codex_prompt_tokens_are_counted_once(self):
        run, chats, _ = chats_and_end("cx_rollout.jsonl", "codex")
        self.assertEqual([whole_prompt(s) for s in chats], CODEX_PROMPTS)
        self.assertEqual(run.summary.input_tokens + run.extras["cache_read_input_tokens"]
                         + run.extras["cache_creation_input_tokens"], sum(CODEX_PROMPTS))

    def test_codex_cost_bills_each_prompt_token_once(self):
        run, _, end = chats_and_end("cx_rollout.jsonl", "codex")
        pi, po = P.price_for(run.summary.model)
        # no cache discount is known for this provider, so every prompt token is billed at the input rate
        want = sum(CODEX_PROMPTS) / 1e6 * pi + CODEX_OUTPUT / 1e6 * po
        self.assertAlmostEqual(end["cost_usd"], want, places=9)
        self.assertAlmostEqual(run.summary.cost_usd, want, places=9)

    def test_qwen_prompt_tokens_are_counted_once(self):
        run, chats, end = chats_and_end("qwen_chat.jsonl", "qwen_code")
        self.assertEqual([whole_prompt(s) for s in chats], QWEN_PROMPTS)
        pi, po = P.price_for(run.summary.model)
        self.assertAlmostEqual(end["cost_usd"], sum(QWEN_PROMPTS) / 1e6 * pi + QWEN_OUTPUT / 1e6 * po, places=9)

    def test_claude_code_input_already_excludes_the_cache(self):
        run, chats, _ = chats_and_end("cc_session.jsonl", "claude_code")
        self.assertEqual(run.summary.input_tokens, 13)
        self.assertEqual(run.extras["cache_read_input_tokens"], 130000)

    def test_no_source_reports_negative_input(self):
        for fixture, adapter in (("cx_rollout.jsonl", "codex"), ("qwen_chat.jsonl", "qwen_code"),
                                 ("cc_session.jsonl", "claude_code")):
            with self.subTest(adapter=adapter):
                _, chats, _ = chats_and_end(fixture, adapter)
                self.assertTrue(all(s["gen_ai.usage.input_tokens"] >= 0 for s in chats))


class TestUsageMapping(unittest.TestCase):
    def test_codex_cached_count_larger_than_input_never_goes_negative(self):
        from traceharness.backend.importers import codex
        u = codex._usage_from_token_count({"info": {"last_token_usage": {
            "input_tokens": 100, "cached_input_tokens": 150, "output_tokens": 5}}})
        self.assertEqual(u["input_tokens"], 0)
        self.assertEqual(u["cache_read_input_tokens"], 150)

    def test_qwen_cached_content_is_taken_out_of_the_prompt(self):
        from traceharness.backend.importers import qwen_code
        u = qwen_code._usage({"usageMetadata": {"promptTokenCount": 1000, "cachedContentTokenCount": 800,
                                                "candidatesTokenCount": 7}})
        self.assertEqual((u["input_tokens"], u["cache_read_input_tokens"], u["output_tokens"]), (200, 800, 7))


if __name__ == "__main__":
    unittest.main()
