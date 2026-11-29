"""importers.common.convert: a text-only turn inside a run, run-level token totals, and a cost nobody recorded."""
import json
import os
import shutil
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.backend.importers.common import Event, Session, convert   # noqa: E402

HARNESS = {"id": "h", "hash": "x"}


def sess(events, **kw):
    return Session(source="huggingface", session_id="s1", path="ds#0", model="m", events=events, **kw)


class Case(unittest.TestCase):
    def setUp(self):
        self.out = tempfile.mkdtemp(prefix="th-conv-")
        self.addCleanup(shutil.rmtree, self.out, True)

    def spans(self, summary):
        with open(os.path.join(self.out, summary.run_id, "ledger.jsonl"), encoding="utf-8") as f:
            return [json.loads(x) for x in f]

    def messages(self, summary):
        with open(os.path.join(self.out, summary.run_id, "messages.json"), encoding="utf-8") as f:
            return json.load(f)


class TurnEnd(Case):
    def test_a_text_turn_before_a_user_message_is_its_own_step_in_order(self):
        s = sess([Event("user", text="task"), Event("assistant", text="a plan"), Event("turn_end"),
                  Event("user", text="carry on"), Event("tool_call", call_id="c1", name="bash", args={"command": "ls"}),
                  Event("tool_result", call_id="c1", text="x.py"), Event("assistant", text="done")])
        summ = convert(s, self.out, "t", HARNESS, missing=frozenset({"usage", "timestamps"}))
        self.assertEqual(summ.steps, 3)
        chats = [sp for sp in self.spans(summ) if sp["span"] == "chat"]
        self.assertEqual([c["gen_ai.response.finish_reasons"] for c in chats], [["stop"], ["tool_calls"], ["stop"]])
        self.assertEqual([c["step"] for c in chats], [0, 1, 2])
        self.assertEqual([c["text"] for c in chats], ["a plan", "", "done"])
        roles = [(m["role"], m.get("content")) for m in self.messages(summ)]
        self.assertEqual(roles[:3], [("user", "task"), ("assistant", "a plan"), ("user", "carry on")])
        self.assertEqual(summ.exit_reason, "no_action")

    def test_turn_end_with_nothing_pending_writes_nothing(self):
        s = sess([Event("user", text="task"), Event("turn_end"), Event("tool_call", call_id="c1", name="bash", args={}),
                  Event("tool_result", call_id="c1", text="ok")])
        summ = convert(s, self.out, "t", HARNESS, missing=frozenset({"usage", "timestamps"}))
        self.assertEqual(summ.steps, 1)

    def test_without_turn_end_a_mid_text_turn_still_merges_into_the_next_call(self):
        s = sess([Event("user", text="task"), Event("assistant", text="a plan"), Event("user", text="carry on"),
                  Event("tool_call", call_id="c1", name="bash", args={}), Event("tool_result", call_id="c1", text="ok")])
        summ = convert(s, self.out, "t", HARNESS, missing=frozenset({"usage", "timestamps"}))
        self.assertEqual(summ.steps, 1)


class Totals(Case):
    def test_run_level_totals_set_the_summary_and_no_span_is_estimated(self):
        s = sess([Event("user", text="task"), Event("tool_call", call_id="c1", name="bash", args={}),
                  Event("tool_result", call_id="c1", text="ok"), Event("assistant", text="done " * 50)],
                 usage_totals={"input_tokens": 1000, "output_tokens": 70, "cache_read_input_tokens": 600})
        summ = convert(s, self.out, "t", HARNESS, missing=frozenset({"timestamps", "cost"}))
        self.assertEqual((summ.input_tokens, summ.output_tokens), (1000, 70))
        self.assertEqual(summ.cache_read_tokens, 600)
        self.assertIsNone(summ.cost_usd)
        for c in (sp for sp in self.spans(summ) if sp["span"] == "chat"):
            self.assertIsNone(c["gen_ai.usage.input_tokens"])
            self.assertIsNone(c["gen_ai.usage.output_tokens"])
            self.assertFalse(c["usage_estimated"])
            self.assertIsNone(c["cost_usd"])

    def test_a_recorded_cost_is_kept(self):
        s = sess([Event("user", text="task"), Event("assistant", text="done")],
                 usage_totals={"input_tokens": 10, "output_tokens": 2}, cost_usd=1.25)
        summ = convert(s, self.out, "t", HARNESS, missing=frozenset({"timestamps"}))
        self.assertEqual(summ.cost_usd, 1.25)
        end = [sp for sp in self.spans(summ) if sp["span"] == "invoke_agent"][-1]
        self.assertEqual(end["cost_usd"], 1.25)

    def test_cost_missing_with_measured_usage_is_unknown_not_zero(self):
        s = sess([Event("user", text="task"),
                  Event("tool_call", call_id="c1", name="bash", args={}, usage={"input_tokens": 5, "output_tokens": 3}),
                  Event("tool_result", call_id="c1", text="ok")])
        summ = convert(s, self.out, "t", HARNESS, missing=frozenset({"timestamps", "cost"}))
        self.assertEqual((summ.input_tokens, summ.output_tokens), (5, 3))
        self.assertIsNone(summ.cost_usd)
        end = [sp for sp in self.spans(summ) if sp["span"] == "invoke_agent"][-1]
        self.assertIsNone(end["cost_usd"])
        self.assertIn("cost_usd", end["unmeasured"])


if __name__ == "__main__":
    unittest.main()
