"""OSWorld results importer: sniff, parse, task configs, repeats, import.

The fixture under tests_agentlab/fixtures/importers/osworld/ is invented and mirrors the folders OSWorld
writes (and the OSWorld-Verified zips keep): results_toy_a in the nested
<action_space>/<observation>/<model>/<domain>/<task> layout with an Anthropic-style computer tool,
results_toy_b and results_toy_c flat, one pyautogui agent run twice with the same settings. examples/
holds the task config in the OSWorld-Human shape (instruction plus a human reference path).
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.backend import importers as I                     # noqa: E402
from traceharness.backend.importers import osworld                  # noqa: E402

FIX = os.path.join(LAB, "tests_agentlab", "fixtures")
ROOT = os.path.join(FIX, "importers", "osworld")
TASK = "00000000-0000-4000-8000-00000000c0de"
TRAJ_A = os.path.join(ROOT, "results_toy_a", "toy_computer_use", "screenshot", "toy-model-1", "chrome", TASK,
                      "traj.jsonl")


def _others():
    out = []
    for base in (os.path.join(FIX, "importers"), os.path.join(FIX, "capture")):
        for dp, _dn, fn in os.walk(base):
            if os.path.join("importers", "osworld") in dp:
                continue
            out.extend(os.path.join(dp, f) for f in fn)
    return out


def by_set(sessions):
    return {s.run_extra["results_set"]: s for s in sessions}


class TestSniff(unittest.TestCase):
    def test_positive_on_traj_jsonl_only(self):
        self.assertGreaterEqual(osworld.sniff(TRAJ_A), 0.9)
        d = os.path.dirname(TRAJ_A)
        self.assertEqual(osworld.sniff(os.path.join(d, "result.txt")), 0.0)
        self.assertEqual(osworld.sniff(os.path.join(ROOT, "results_toy_b", "args.json")), 0.0)
        self.assertEqual(osworld.sniff(os.path.join(ROOT, "examples", "chrome", TASK + ".json")), 0.0)
        self.assertEqual(osworld.sniff(ROOT), 0.0)

    def test_zero_on_other_adapters_fixtures(self):
        others = _others()
        self.assertGreater(len(others), 10)
        for p in others:
            with self.subTest(p=os.path.relpath(p, FIX)):
                self.assertEqual(osworld.sniff(p), 0.0)

    def test_other_adapters_do_not_claim_it(self):
        scores = I._file_scores(TRAJ_A)
        self.assertEqual(I._file_winner(scores)[0], "osworld", scores)
        self.assertEqual(I.detect(ROOT), "osworld")


class TestParse(unittest.TestCase):
    def setUp(self):
        self.s = by_set(osworld.sessions(ROOT))

    def test_one_session_per_task_folder(self):
        self.assertEqual(sorted(self.s), ["results_toy_a", "results_toy_b", "results_toy_c"])
        for s in self.s.values():
            self.assertEqual(s.task_id_hint, f"chrome/{TASK}")

    def test_settings_come_from_args_json(self):
        a, b = self.s["results_toy_a"], self.s["results_toy_b"]
        self.assertEqual((a.model, a.agent, a.max_steps_declared), ("toy-model-1", "osworld-toy-computer-use", 15))
        self.assertEqual((b.model, b.agent, b.max_steps_declared), ("toy-model-2", "osworld-pyautogui", 50))

    def test_same_agent_model_and_budget_are_repeats(self):
        self.assertEqual(self.s["results_toy_a"].repeat_index, 0)
        self.assertEqual(self.s["results_toy_b"].repeat_index, 0)
        self.assertEqual(self.s["results_toy_c"].repeat_index, 1)

    def test_one_line_is_one_call_with_a_specific_name(self):
        names = [e.name for e in self.s["results_toy_a"].events if e.kind == "tool_call"]
        self.assertEqual(names, ["computer.left_click", "computer.type", "computer.key", "DONE"])
        b = [e for e in self.s["results_toy_b"].events if e.kind == "tool_call"]
        self.assertEqual([e.name for e in b], ["pyautogui.click", "pyautogui.scroll", "DONE"])
        self.assertIn("pyautogui.click(30, 40)", b[1].args["code"])

    def test_a_reply_shared_by_two_lines_is_written_once(self):
        texts = [e.text for e in self.s["results_toy_a"].events if e.kind == "assistant"]
        self.assertEqual(texts, ["Open the settings page.", "Search for the theme option.", "Dark mode is on."])

    def test_the_long_raw_response_is_not_kept_in_args(self):
        call = next(e for e in self.s["results_toy_a"].events if e.kind == "tool_call")
        self.assertNotIn("raw_response", call.args)
        self.assertEqual(call.args["coordinate"], [10, 20])

    def test_verdicts(self):
        self.assertIs(self.s["results_toy_a"].hidden_pass, True)
        self.assertIs(self.s["results_toy_b"].hidden_pass, True)
        c = self.s["results_toy_c"]
        self.assertIs(c.hidden_pass, False)
        self.assertEqual(c.run_extra["score"], 0.5)
        self.assertIn("partial", c.outcome_source)

    def test_clock_and_wall_time(self):
        a = self.s["results_toy_a"]
        self.assertEqual(a.events[1].ts, "2026-01-01T10:00:00.000Z")
        self.assertEqual(a.wall_seconds, 10.5)

    def test_instruction_and_human_path_from_the_task_config(self):
        a = self.s["results_toy_a"]
        self.assertEqual(a.events[0].kind, "user")
        self.assertEqual(a.events[0].text, "Turn on dark mode in the browser settings.")
        self.assertEqual((a.run_extra["human_steps"], a.run_extra["human_steps_grouped"]), (2, 1))

    def test_without_task_configs_nothing_is_invented(self):
        tmp = tempfile.mkdtemp(prefix="th-osw-")
        self.addCleanup(shutil.rmtree, tmp, True)
        shutil.copytree(os.path.join(ROOT, "results_toy_b"), os.path.join(tmp, "results_toy_b"))
        (s,) = list(osworld.sessions(os.path.join(tmp, "results_toy_b")))
        self.assertFalse([e for e in s.events if e.kind == "user"])
        self.assertNotIn("human_steps", s.run_extra)
        self.assertEqual(s.run_extra["results_set"], "results_toy_b")

    def test_without_args_json_the_nested_folders_name_the_setup(self):
        tmp = tempfile.mkdtemp(prefix="th-osw-")
        self.addCleanup(shutil.rmtree, tmp, True)
        shutil.copytree(os.path.join(ROOT, "results_toy_a"), os.path.join(tmp, "results_toy_a"))
        os.remove(os.path.join(tmp, "results_toy_a", "toy_computer_use", "screenshot", "toy-model-1", "args.json"))
        (s,) = list(osworld.sessions(tmp))
        self.assertEqual((s.model, s.agent, s.max_steps_declared), ("toy-model-1", "osworld-toy-computer-use", 0))

    def test_a_missing_result_is_an_unknown_outcome(self):
        tmp = tempfile.mkdtemp(prefix="th-osw-")
        self.addCleanup(shutil.rmtree, tmp, True)
        shutil.copytree(os.path.join(ROOT, "results_toy_b"), os.path.join(tmp, "results_toy_b"))
        os.remove(os.path.join(tmp, "results_toy_b", "chrome", TASK, "result.txt"))
        (s,) = list(osworld.sessions(tmp))
        self.assertIsNone(s.hidden_pass)


class TestImport(unittest.TestCase):
    def setUp(self):
        self.runs = tempfile.mkdtemp(prefix="th-osw-runs-")
        self.addCleanup(shutil.rmtree, self.runs, True)

    def test_import_directory_and_idempotence(self):
        r = I.import_path(ROOT, "d", runs_root=self.runs)
        self.assertEqual((r["source"], r["imported"], r["errors"]), ("osworld", 3, []))
        with open(os.path.join(self.runs, "d", "index.jsonl"), encoding="utf-8") as f:
            idx = [json.loads(l) for l in f if l.strip()]
        self.assertEqual({x["task_id"] for x in idx}, {f"chrome-{TASK}"})
        self.assertEqual(sorted(x["hidden_pass"] for x in idx), [False, True, True])
        # no token counts are recorded: unknown, never estimated
        self.assertTrue(all(x["input_tokens"] is None for x in idx))
        r2 = I.import_path(ROOT, "d", runs_root=self.runs)
        self.assertEqual((r2["imported"], r2["skipped"]), (0, 3))


if __name__ == "__main__":
    unittest.main()
