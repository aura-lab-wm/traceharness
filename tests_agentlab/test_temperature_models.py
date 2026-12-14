"""Models whose API rejects a temperature are sent none: OpenAI's reasoning models, and the Claude models whose
migration guides say to omit it (Opus 5.5, Sonnet 5.5, Haiku 5.5)."""
from __future__ import annotations

import os
import sys
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.core.providers import accepts_temperature   # noqa: E402


class TemperatureModelsTest(unittest.TestCase):
    def test_models_that_reject_a_temperature_get_none(self):
        for m in ("claude-opus-5-5", "anthropic/claude-opus-5.5", "claude-sonnet-5-5", "anthropic/claude-sonnet-5.5",
                  "claude-haiku-5-5", "openai/gpt-5.6", "o3-mini"):
            self.assertFalse(accepts_temperature(m), m)

    def test_other_models_still_get_theirs(self):
        for m in ("anthropic/claude-sonnet-4.5", "qwen/qwen3-coder", "mock", "claude-opus-4-1"):
            self.assertTrue(accepts_temperature(m), m)


if __name__ == "__main__":
    unittest.main()
