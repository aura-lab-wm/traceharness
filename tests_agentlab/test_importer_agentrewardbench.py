"""AgentRewardBench importer (McGill-NLP/agent-reward-bench): sniff, parse, labels, WebArena-Verified, import.

The fixture under tests_agentlab/fixtures/importers/agentrewardbench/ is invented and mirrors the hub's layout:
cleaned/webarena/<agent>/<agent>_on_webarena/<task>.json beside data/annotations.csv and a webarena-verified/
folder. webarena.7 passes with a final answer after one failed click and has two annotators (one name with a
stray space, as in the real file); webarena.9 runs out of steps, records no cost and has no labels for this agent.
"""
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest
import zlib

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.backend import importers as I                     # noqa: E402
from traceharness.backend.importers import agentrewardbench as arb  # noqa: E402

FIX = os.path.join(LAB, "tests_agentlab", "fixtures")
ROOT = os.path.join(FIX, "importers", "agentrewardbench")
EXP = os.path.join(ROOT, "cleaned", "webarena", "GenericAgent-toy-model-1", "GenericAgent-toy-model-1_on_webarena")
PASS = os.path.join(EXP, "webarena.7.json")
FAIL = os.path.join(EXP, "webarena.9.json")


def _rows(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]


def _others():
    out = []
    for base in (os.path.join(FIX, "importers"), os.path.join(FIX, "capture")):
        for dp, _dn, fn in os.walk(base):
            if os.path.join("importers", "agentrewardbench") in dp:
                continue
            out.extend(os.path.join(dp, f) for f in fn)
    return out


class TestSniff(unittest.TestCase):
    def test_positive_on_a_run_file_only(self):
        self.assertGreaterEqual(arb.sniff(PASS), 0.9)
        for p in (os.path.join(ROOT, "data", "annotations.csv"),
                  os.path.join(ROOT, "webarena-verified", "webarena-verified.json"), ROOT):
            self.assertEqual(arb.sniff(p), 0.0, p)

    def test_zero_on_other_adapters_fixtures(self):
        others = _others()
        self.assertGreater(len(others), 10)
        for p in others:
            with self.subTest(p=os.path.relpath(p, FIX)):
                self.assertEqual(arb.sniff(p), 0.0)

    def test_other_adapters_do_not_claim_it(self):
        scores = I._file_scores(PASS)
        self.assertEqual(I._file_winner(scores)[0], "agentrewardbench", scores)
        self.assertEqual(I.detect(ROOT), "agentrewardbench")

    def test_the_root_is_the_folder_above_cleaned(self):
        self.assertEqual(arb.dataset_root(PASS), ROOT)
        self.assertEqual(arb.dataset_root(EXP), ROOT)
        self.assertEqual(arb.dataset_root(ROOT), ROOT)


class TestParse(unittest.TestCase):
    def setUp(self):
        self.s = arb.parse_file(PASS)
        self.calls = [e for e in self.s.events if e.kind == "tool_call"]

    def test_run_facts(self):
        s = self.s
        self.assertEqual((s.source, s.session_id), ("agentrewardbench", "GenericAgent-toy-model-1_on_webarena/webarena.7"))
        self.assertEqual((s.model, s.agent, s.agent_version), ("toy-model-1", "genericagent", "0.9.1"))
        self.assertEqual((s.task_id_hint, s.temperature, s.wall_seconds), ("webarena.7", 0.0, 10.0))
        self.assertIs(s.hidden_pass, True)
        self.assertEqual(s.cost_usd, 0.007)
        self.assertEqual(s.exit_status, "submitted")

    def test_the_goal_is_the_first_user_message(self):
        self.assertEqual(self.s.events[0].kind, "user")
        self.assertEqual(self.s.events[0].text, "Find the opening hours of the toy store.")

    def test_one_call_per_step_named_after_its_action(self):
        self.assertEqual([e.name for e in self.calls], ["click", "click", "send_msg_to_user"])
        self.assertEqual(self.calls[0].args, {"code": "click('12')"})
        self.assertEqual(self.calls[2].args["message"], "Open 9am to 5pm, Monday to Friday.")

    def test_an_error_shows_on_the_step_after_the_action(self):
        results = {e.call_id: e for e in self.s.events if e.kind == "tool_result"}
        second = results[self.calls[1].call_id]
        self.assertIs(second.ok, False)
        self.assertIn("Element 99 is not visible", second.text)
        self.assertIs(results[self.calls[0].call_id].ok, True)
        self.assertEqual(results[self.calls[0].call_id].text, "http://shop.example/store")

    def test_step_usage_is_on_one_request(self):
        reasoning = [e for e in self.s.events if e.kind == "reasoning"]
        self.assertEqual([r.request_id for r in reasoning], [c.request_id for c in self.calls])
        self.assertEqual(self.calls[1].usage, {"input_tokens": 1100, "output_tokens": 30})

    def test_expert_labels_per_annotator(self):
        labels = self.s.run_extra["expert_labels"]
        self.assertEqual([x["annotator"] for x in labels], ["A", "B"])
        self.assertEqual(labels[0], {"annotator": "A", "success": "Successful", "side_effect": "No",
                                     "optimality": "4. Completely Optimal", "looping": "No"})

    def test_run_extra(self):
        x = self.s.run_extra
        self.assertEqual((x["benchmark"], x["reward"], x["benchmark_success"]), ("webarena", 1.0, True))
        self.assertEqual((x["llm_calls"], x["env_seconds"], x["agent_seconds"]), (3, 6.5, 3.5))
        self.assertEqual(x["observation"], ["ax_tree", "screenshot"])
        self.assertEqual(x["webarena_verified"], {"revision": 2, "hard": False})

    def test_a_failed_run(self):
        s = arb.parse_file(FAIL)
        self.assertIs(s.hidden_pass, False)
        self.assertEqual(s.exit_status, "max_steps")
        self.assertIsNone(s.cost_usd)
        self.assertEqual(s.extra["unmeasured"], ["cost"])
        self.assertEqual(s.run_extra["expert_labels"], [])
        self.assertEqual(s.run_extra["webarena_verified"], {"revision": 3, "hard": True})

    def test_without_the_side_files_nothing_is_invented(self):
        tmp = tempfile.mkdtemp(prefix="th-arb-")
        self.addCleanup(shutil.rmtree, tmp, True)
        shutil.copytree(os.path.join(ROOT, "cleaned"), os.path.join(tmp, "cleaned"))
        (s, _) = list(arb.sessions(tmp))
        self.assertEqual(s.run_extra["expert_labels"], [])
        self.assertNotIn("webarena_verified", s.run_extra)


def _png(path, w=8, h=6):
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IEND", b""))


class TestScreens(unittest.TestCase):
    """screenshots/ beside cleaned/ holds the page each step saw; step 2's picture is missing here."""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="th-arb-shots-")
        self.addCleanup(shutil.rmtree, self.root, True)
        shutil.copytree(ROOT, self.root, dirs_exist_ok=True)
        shots = os.path.join(self.root, "screenshots", "x")
        os.makedirs(shots)
        for n in (0, 1, 3):
            _png(os.path.join(shots, f"screenshot_step_{n}.png"))
        self.file = os.path.join(self.root, os.path.relpath(PASS, ROOT))

    def _calls(self, s):
        return [e for e in s.events if e.kind == "tool_call"]

    def test_each_call_shows_the_page_it_acted_on_and_the_page_after(self):
        s = arb.parse_file(self.file)
        screens = [c.raw["screen"] for c in self._calls(s)]
        self.assertEqual([(x["before"], x["after"]) for x in screens],
                         [("step0000.png", "step0001.png"), ("step0001.png", None), (None, "step0003.png")])
        self.assertEqual(screens[0]["image"], [8, 6])
        self.assertIsNone(screens[0]["click"])
        self.assertEqual(sorted(s.media), ["step0000.png", "step0001.png", "step0003.png"])
        self.assertEqual(os.path.realpath(s.media["step0003.png"]),
                         os.path.realpath(os.path.join(self.root, "screenshots", "x", "screenshot_step_3.png")))

    def test_the_directory_import_finds_them_too(self):
        (s, _) = list(arb.sessions(self.root))
        self.assertEqual(len(s.media), 3)

    def test_without_the_screenshots_folder_there_are_no_pictures(self):
        s = arb.parse_file(PASS)
        self.assertEqual(s.media, {})
        self.assertTrue(all("screen" not in (c.raw or {}) for c in self._calls(s)))

    def test_a_path_that_climbs_out_of_the_dataset_is_ignored(self):
        outside = tempfile.mkdtemp(prefix="th-arb-out-")
        self.addCleanup(shutil.rmtree, outside, True)
        _png(os.path.join(outside, "secret.png"))
        with open(self.file, encoding="utf-8") as f:
            d = json.load(f)
        self.assertEqual(os.path.dirname(outside), os.path.dirname(self.root))
        d["steps"][0]["screenshot_path"] = "trajectories/screenshots/../../" + os.path.basename(outside) + "/secret.png"
        with open(self.file, "w", encoding="utf-8") as f:
            json.dump(d, f)
        s = arb.parse_file(self.file)
        self.assertEqual(sorted(s.media), ["step0001.png", "step0003.png"])
        self.assertIsNone(self._calls(s)[0].raw["screen"]["before"])

    def test_the_import_keeps_the_pictures_with_the_run(self):
        runs = tempfile.mkdtemp(prefix="th-arb-shot-runs-")
        self.addCleanup(shutil.rmtree, runs, True)
        I.import_path(self.root, "d", runs_root=runs)
        run = {x["task_id"]: x for x in _rows(os.path.join(runs, "d", "index.jsonl"))}["webarena-7"]
        self.assertEqual(sorted(os.listdir(os.path.join(runs, "d", run["run_id"], "screens"))),
                         ["step0000.png", "step0001.png", "step0003.png"])


class TestImport(unittest.TestCase):
    def setUp(self):
        self.runs = tempfile.mkdtemp(prefix="th-arb-runs-")
        self.addCleanup(shutil.rmtree, self.runs, True)

    def _index(self):
        return {x["task_id"]: x for x in _rows(os.path.join(self.runs, "d", "index.jsonl"))}

    def test_import_directory_and_idempotence(self):
        r = I.import_path(ROOT, "d", runs_root=self.runs)
        self.assertEqual((r["source"], r["imported"], r["errors"]), ("agentrewardbench", 2, []))
        self.assertEqual(r["harness_ids"], ["genericagent@0.9.x"])
        idx = self._index()
        self.assertEqual(set(idx), {"webarena-7", "webarena-9"})
        self.assertEqual((idx["webarena-7"]["hidden_pass"], idx["webarena-9"]["hidden_pass"]), (True, False))
        r2 = I.import_path(ROOT, "d", runs_root=self.runs)
        self.assertEqual((r2["imported"], r2["skipped"]), (0, 2))

    def test_tokens_cost_and_exit(self):
        I.import_path(ROOT, "d", runs_root=self.runs)
        idx = self._index()
        ok, bad = idx["webarena-7"], idx["webarena-9"]
        self.assertEqual((ok["input_tokens"], ok["output_tokens"]), (3300, 120))
        self.assertEqual((bad["input_tokens"], bad["output_tokens"]), (1850, 45))
        self.assertEqual((ok["cost_usd"], bad["cost_usd"]), (0.007, None))
        self.assertEqual((ok["exit_reason"], bad["exit_reason"]), ("submitted", "max_steps"))
        self.assertEqual((ok["wall_ms"], ok["steps"]), (10000, 3))

    def _edited(self, change):
        tmp = tempfile.mkdtemp(prefix="th-arb-edit-")
        self.addCleanup(shutil.rmtree, tmp, True)
        with open(PASS, encoding="utf-8") as f:
            d = json.load(f)
        change(d)
        p = os.path.join(tmp, "webarena.7.json")
        with open(p, "w", encoding="utf-8") as f:
            json.dump(d, f)
        I.import_path(p, "d", runs_root=self.runs)
        return self._index()["webarena-7"]

    def test_a_reply_without_an_action_is_a_step_of_its_own(self):
        run = self._edited(lambda d: d["steps"][1].update(action=None))
        self.assertEqual((run["steps"], run["tool_calls"], run["input_tokens"]), (3, 2, 3300))

    def test_an_error_message_ends_the_run_as_an_error(self):
        run = self._edited(lambda d: d["summary_info"].update(err_msg="browser crashed", terminated=False))
        self.assertEqual(run["exit_reason"], "error")

    def test_labels_land_on_the_start_span(self):
        I.import_path(ROOT, "d", runs_root=self.runs)
        run = self._index()["webarena-7"]
        start = _rows(os.path.join(self.runs, "d", run["run_id"], "ledger.jsonl"))[0]
        self.assertEqual(len(start["import_extra"]["expert_labels"]), 2)
        self.assertEqual(start["import_extra"]["webarena_verified"]["hard"], False)


if __name__ == "__main__":
    unittest.main()
