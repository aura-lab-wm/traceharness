"""H Company trajectory bundle importer (Hcompany/trajectories): sniff, parse, usage, import.

The fixture under tests_agentlab/fixtures/importers/hcompany/ is invented and mirrors the real bundle:
data/index.json beside data/t/<id>.json, one file per run. Two runs of one task both pass; the second
takes a detour through a shell and a scroll before doing what the first did. The OSWorld-Human tests put the
osworld fixture's task config (same instruction, a two-step human path) beside a copy of the bundle.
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
from traceharness.backend.importers import hcompany                 # noqa: E402

FIX = os.path.join(LAB, "tests_agentlab", "fixtures")
ROOT = os.path.join(FIX, "importers", "hcompany")
SHORT = os.path.join(ROOT, "data", "t", "chrome-7-aaaa1111.json")
LONG = os.path.join(ROOT, "data", "t", "chrome-7-bbbb2222.json")
HUMAN = os.path.join(FIX, "importers", "osworld", "examples")
HUMAN_ID = "00000000-0000-4000-8000-00000000c0de"


def _rows(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]


def _others():
    out = []
    for base in (os.path.join(FIX, "importers"), os.path.join(FIX, "capture")):
        for dp, _dn, fn in os.walk(base):
            if os.path.join("importers", "hcompany") in dp:
                continue
            out.extend(os.path.join(dp, f) for f in fn)
    return out


class TestSniff(unittest.TestCase):
    def test_positive_on_a_run_file(self):
        self.assertGreaterEqual(hcompany.sniff(SHORT), 0.9)

    def test_zero_on_the_index_and_on_directories(self):
        self.assertEqual(hcompany.sniff(os.path.join(ROOT, "data", "index.json")), 0.0)
        self.assertEqual(hcompany.sniff(ROOT), 0.0)

    def test_zero_on_other_adapters_fixtures(self):
        others = _others()
        self.assertGreater(len(others), 10)
        for p in others:
            with self.subTest(p=os.path.relpath(p, FIX)):
                self.assertEqual(hcompany.sniff(p), 0.0)

    def test_other_adapters_do_not_claim_it(self):
        scores = I._file_scores(SHORT)
        self.assertEqual(I._file_winner(scores)[0], "hcompany", scores)
        self.assertEqual(I.detect(ROOT), "hcompany")

    def test_the_registry_names_its_hub_dataset(self):
        hubs = {s["name"]: s["hub"] for s in I.list_sources() if "hub" in s}
        self.assertEqual(hubs, {"hcompany": "Hcompany/trajectories", "agentrewardbench": "McGill-NLP/agent-reward-bench"})


class TestParse(unittest.TestCase):
    def setUp(self):
        self.s = hcompany.parse_file(LONG)

    def test_run_facts(self):
        s = self.s
        self.assertEqual((s.source, s.session_id, s.model), ("hcompany", "chrome-7-bbbb2222", "Toy Model 1B"))
        self.assertEqual(s.task_id_hint, "OSWorld/chrome_7")
        self.assertEqual(s.repeat_index, 1)
        self.assertIs(s.hidden_pass, True)
        self.assertEqual(s.wall_seconds, 42.5)
        self.assertEqual(s.system_prompt, "You are a toy computer-use agent.")
        self.assertEqual(s.run_extra["benchmark"], "OSWorld")
        self.assertEqual(s.run_extra["score"], 1.0)

    def test_the_task_is_the_first_user_message(self):
        users = [e for e in self.s.events if e.kind == "user"]
        self.assertEqual([e.text for e in users], ["Turn on dark mode in the browser settings."])
        self.assertEqual(self.s.events[0].kind, "user")

    def test_calls_keep_their_native_names_in_order(self):
        names = [e.name for e in self.s.events if e.kind == "tool_call"]
        self.assertEqual(names, ["shell", "scroll_desktop", "wait_desktop", "click_desktop", "answer"])

    def test_every_call_gets_a_result_even_without_text(self):
        calls = [e.call_id for e in self.s.events if e.kind == "tool_call"]
        results = [e.call_id for e in self.s.events if e.kind == "tool_result"]
        self.assertEqual(calls, results)
        self.assertEqual(len(set(calls)), len(calls))
        first = next(e for e in self.s.events if e.kind == "tool_result")
        self.assertEqual(first.text, "hi\n")

    def test_step_usage_is_on_one_request(self):
        """Two calls from one step share the step's model call: its usage must count once."""
        calls = [e for e in self.s.events if e.kind == "tool_call"]
        self.assertEqual(calls[1].request_id, calls[2].request_id)
        self.assertNotEqual(calls[0].request_id, calls[1].request_id)
        self.assertEqual(calls[1].usage, {"input_tokens": 1300, "output_tokens": 25, "cache_read_input_tokens": 1000})

    def test_a_failed_run_is_a_known_failure(self):
        tmp = tempfile.mkdtemp(prefix="th-hco-")
        self.addCleanup(shutil.rmtree, tmp, True)
        with open(SHORT, encoding="utf-8") as f:
            d = json.load(f)
        d.update(success=False, score=0.0)
        p = os.path.join(tmp, "x.json")
        with open(p, "w", encoding="utf-8") as f:
            json.dump(d, f)
        self.assertIs(hcompany.parse_file(p).hidden_pass, False)


class TestImport(unittest.TestCase):
    def setUp(self):
        self.runs = tempfile.mkdtemp(prefix="th-hco-runs-")
        self.addCleanup(shutil.rmtree, self.runs, True)

    def _index(self):
        return _rows(os.path.join(self.runs, "d", "index.jsonl"))

    def test_import_directory_and_idempotence(self):
        r = I.import_path(ROOT, "d", runs_root=self.runs)
        self.assertEqual((r["source"], r["imported"], r["errors"]), ("hcompany", 2, []))
        idx = self._index()
        self.assertEqual({x["task_id"] for x in idx}, {"osworld-chrome-7"})
        self.assertEqual(sorted(x["repeat_index"] for x in idx), [0, 1])
        self.assertTrue(all(x["hidden_pass"] is True for x in idx))
        r2 = I.import_path(ROOT, "d", runs_root=self.runs)
        self.assertEqual((r2["imported"], r2["skipped"]), (0, 2))

    def test_tokens_add_up_to_the_bundle_totals(self):
        I.import_path(ROOT, "d", runs_root=self.runs)
        by = {x["repeat_index"]: x for x in self._index()}
        self.assertEqual((by[0]["input_tokens"], by[0]["output_tokens"]), (3600, 65))
        self.assertEqual((by[1]["input_tokens"], by[1]["output_tokens"]), (5500, 110))

    def test_answer_ends_the_run_as_a_submission(self):
        I.import_path(ROOT, "d", runs_root=self.runs)
        for x in self._index():
            self.assertEqual(x["exit_reason"], "submitted", x["run_id"])

    def test_the_detour_is_visible_as_native_tools(self):
        I.import_path(ROOT, "d", runs_root=self.runs)
        run = next(x for x in self._index() if x["repeat_index"] == 1)
        led = _rows(os.path.join(self.runs, "d", run["run_id"], "ledger.jsonl"))
        native = [s.get("native_tool") for s in led if s.get("span") == "execute_tool"]
        self.assertEqual(native[:3], ["shell", "scroll_desktop", "wait_desktop"])


class TestHumanPath(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.mkdtemp(prefix="th-hco-human-")
        self.addCleanup(shutil.rmtree, tmp, True)
        self.bundle = os.path.join(tmp, "bundle")
        shutil.copytree(ROOT, self.bundle)
        shutil.copytree(HUMAN, os.path.join(self.bundle, "examples"))
        self.runs = os.path.join(tmp, "runs")

    def _config(self, name, **fields):
        with open(os.path.join(HUMAN, "chrome", HUMAN_ID + ".json"), encoding="utf-8") as f:
            c = json.load(f)
        c.update(fields)
        with open(os.path.join(self.bundle, "examples", "chrome", name + ".json"), "w", encoding="utf-8") as f:
            json.dump(c, f)

    def _extra(self, path=None):
        return [s.run_extra for s in hcompany.sessions(path or self.bundle)]

    def test_the_bundle_task_id_is_not_osworlds_so_the_instruction_matches(self):
        for x in self._extra():
            self.assertEqual((x["human_steps"], x["human_steps_grouped"]), (2, 1))
            self.assertEqual((x["osworld_task_id"], x["human_matched_by"]), (HUMAN_ID, "instruction"))

    def test_one_file_finds_the_configs_beside_its_bundle(self):
        (x,) = self._extra(os.path.join(self.bundle, "data", "t", "chrome-7-aaaa1111.json"))
        self.assertEqual(x["human_steps"], 2)

    def test_surrounding_whitespace_in_the_config_does_not_block_a_match(self):
        self._config(HUMAN_ID, instruction="Turn on dark mode in the browser settings. ")
        self.assertTrue(all(x.get("human_steps") == 2 for x in self._extra()))

    def test_a_config_named_by_the_task_id_wins(self):
        self._config("chrome_7", id="chrome_7", instruction="Something else.",
                     **{"human-ground-truth": {"single-action": ["a", "b", "c"], "grouped-action": [["a", "b", "c"]]}})
        for x in self._extra():
            self.assertEqual((x["human_steps"], x["osworld_task_id"], x["human_matched_by"]), (3, "chrome_7", "task id"))

    def test_an_instruction_two_configs_share_matches_neither(self):
        self._config("11111111-0000-4000-8000-000000000001", id="11111111-0000-4000-8000-000000000001")
        self.assertTrue(all("human_steps" not in x for x in self._extra()))

    def test_without_configs_or_outside_osworld_nothing_is_attached(self):
        self.assertTrue(all("human_steps" not in x for x in self._extra(ROOT)))
        p = os.path.join(self.bundle, "data", "t", "chrome-7-aaaa1111.json")
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        d["benchmark"] = "AndroidWorld"
        with open(p, "w", encoding="utf-8") as f:
            json.dump(d, f)
        self.assertNotIn("human_steps", hcompany.parse_file(p).run_extra)

    def test_import_keeps_the_run_ids_and_puts_the_path_on_the_start_span(self):
        plain = I.import_path(ROOT, "plain", runs_root=self.runs)
        human = I.import_path(self.bundle, "human", runs_root=self.runs)
        self.assertEqual((human["imported"], human["errors"]), (2, []))
        ids = {d: {x["run_id"] for x in _rows(os.path.join(self.runs, d, "index.jsonl"))} for d in ("plain", "human")}
        self.assertEqual(ids["plain"], ids["human"])
        self.assertEqual(plain["harness_ids"], human["harness_ids"])
        for rid in ids["human"]:
            start = _rows(os.path.join(self.runs, "human", rid, "ledger.jsonl"))[0]
            self.assertEqual(start["import_extra"]["human_steps"], 2)


if __name__ == "__main__":
    unittest.main()
