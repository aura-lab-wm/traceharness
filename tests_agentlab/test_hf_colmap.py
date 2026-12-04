"""A column map for a table in an unfamiliar shape (catalog/hf_colmap): checking it, remapping rows, and its use by
inspect, a load of a downloaded copy and a random-sample import (temp folders, fake Hub, no network)."""
import json
import os
import sys
import time
import unittest
import urllib.parse
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from tests_agentlab.hf_fake import FakeHub                              # noqa: E402
from tests_agentlab.test_hf_load import Case as LoadCase, jsonl         # noqa: E402
from tests_agentlab.test_hf_workspace_api import DS, SHA, Case          # noqa: E402
from traceharness.backend import paths                                   # noqa: E402
from traceharness.catalog import hf_adapters as A                        # noqa: E402
from traceharness.catalog import hf_colmap as C                          # noqa: E402
from traceharness.catalog import hf_fetch as F                           # noqa: E402

MAP = {"steps": "chat", "outcome": "is_correct"}
CHAT_FEATURES = [{"name": n, "type": {"dtype": d, "_type": "Value"}} for n, d in
                 (("qid", "string"), ("chat", "string"), ("is_correct", "bool"))]


def chat_row(i):
    """An OpenAI-style conversation under `chat`, its verdict under `is_correct`: no format here reads it as is."""
    return {"qid": f"q-{i}", "is_correct": bool(i % 2),
            "chat": [{"role": "system", "content": "sys"},
                     {"role": "user", "content": f"task {i}"},
                     {"role": "assistant", "content": "look", "tool_calls": [
                         {"id": "c1", "type": "function", "function": {"name": "bash", "arguments": '{"command": "ls"}'}}]},
                     {"role": "tool", "tool_call_id": "c1", "content": "a.py"},
                     {"role": "assistant", "content": "done"}]}


ROWS = [chat_row(i) for i in range(6)]


class Check(unittest.TestCase):
    def test_a_good_map_is_kept_in_key_order(self):
        self.assertEqual(C.check({"outcome": "ok", "steps": "chat", "task": "qid", "run": "rid"}),
                         {"steps": "chat", "task": "qid", "run": "rid", "outcome": "ok"})

    def test_bad_maps_are_refused(self):
        for bad in ({"steps": "chat", "model": "m"}, {"outcome": "ok"}, {"steps": 3}, {"steps": ""},
                    {"steps": "x" * 129}, {"steps": ["chat"]}, ["steps", "chat"], "chat", None):
            with self.assertRaises(F.HFError, msg=repr(bad)):
                C.check(bad)

    def test_a_missing_column_is_refused_only_when_the_columns_are_known(self):
        with self.assertRaisesRegex(F.HFError, "no column is_correct"):
            C.check_columns(MAP, ["qid", "chat"])
        C.check_columns(MAP, [])
        C.check_columns(MAP, ["qid", "chat", "is_correct"])


class Remap(unittest.TestCase):
    def test_not_detected_without_a_map_and_detected_with_it(self):
        cols = sorted(ROWS[0])
        self.assertIsNone(A.choose_table(cols, ROWS))
        m = C.choose(MAP, cols, ROWS)
        self.assertEqual((m.NAME, m.CLUSTER), ("messages", "F1"))

    def test_the_source_row_is_not_changed_and_the_outcome_names_its_column(self):
        row = chat_row(1)
        before = json.dumps(row, sort_keys=True)
        sess = C.choose(MAP, sorted(row), [row]).session(row, "0", "acme/chat")
        self.assertEqual(json.dumps(row, sort_keys=True), before)
        self.assertEqual((sess.hidden_pass, sess.outcome_source), (True, "dataset column is_correct"))
        self.assertEqual(sess.extra["expected_steps"], 2)

    def test_an_adapter_without_an_outcome_column_gets_the_mapped_outcome(self):
        conv = [{"from": "human", "value": "hi"}, {"from": "gpt", "value": "hello"}]
        row = {"dialog": conv, "label": "false"}
        m = C.choose({"steps": "dialog", "outcome": "label"}, sorted(row), [row])
        self.assertEqual(m.NAME, "sharegpt")
        sess = m.session(row, "0", "acme/chat")
        self.assertEqual((sess.hidden_pass, sess.outcome_source), (False, "dataset column label"))

    def test_a_chosen_adapter_is_used_and_a_file_adapter_refused(self):
        self.assertEqual(C.choose(MAP, sorted(ROWS[0]), ROWS, adapter="messages").NAME, "messages")
        with self.assertRaisesRegex(F.HFError, "row tables"):
            C.choose(MAP, sorted(ROWS[0]), ROWS, adapter="atif")


class Load(LoadCase):
    def test_a_copy_loads_with_the_map_and_the_outcome_lands_in_the_runs(self):
        self.copy(files={"data/train.jsonl": jsonl(ROWS)})
        with self.assertRaisesRegex(F.HFError, "not rows or session logs this console reads"):
            self.load(name="plain")
        res = self.load(name="mapped", columns=MAP)
        self.assertEqual((res["adapter"], res["imported"], res["skipped"], res["columns"]), ("messages", 6, 0, MAP), res)
        self.assertEqual(sorted(r["hidden_pass"] for r in self.index("mapped")), [False] * 3 + [True] * 3)
        with open(os.path.join(self.runs, "mapped", "provenance.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["columns"], MAP)

    def test_a_missing_column_or_another_map_on_the_same_folder_is_refused(self):
        self.copy(files={"data/train.jsonl": jsonl(ROWS)})
        with self.assertRaisesRegex(F.HFError, "no column verdict"):
            self.load(name="m", columns={"steps": "chat", "outcome": "verdict"})
        self.assertFalse(os.path.exists(os.path.join(self.runs, "m")))
        self.load(name="m", columns=MAP)
        with self.assertRaisesRegex(F.HFError, "another column map"):
            self.load(name="m", columns={"steps": "chat"})


class HubCase(Case):
    files = {"README.md": b"# card", "data/train.jsonl": jsonl(ROWS).encode()}

    def setUp(self):
        super().setUp()
        self.hub = FakeHub(dataset=DS, sha=SHA, rows=ROWS, features=CHAT_FEATURES)
        p = mock.patch.object(F, "http_fetch", self.hub)
        p.start()
        self.addCleanup(p.stop)

    def inspect(self, columns=None):
        q = {"dataset": DS} if columns is None else {"dataset": DS, "columns": columns}
        return self.client.get("/api/hf/inspect?" + urllib.parse.urlencode(q))

    def download(self):
        j = self.wait(self.client.post("/api/hf/download", json={"dataset": DS}).json()["id"])
        self.assertEqual(j["status"], "done", j)


class Api(HubCase):
    def test_inspect_judges_the_rows_remapped_and_echoes_the_map(self):
        a = self.inspect().json()
        self.assertIsNone(a["detected"])
        r = self.inspect(json.dumps(MAP))
        self.assertEqual(r.status_code, 200, r.text)
        a = r.json()
        self.assertEqual((a["detected"]["adapter"], a["detected"]["kind"], a["columns"]), ("messages", "rows", MAP))
        self.assertEqual((a["detected"]["sample"]["readable"], a["detected"]["sample"]["outcome_known"]), (True, True))
        self.assertNotIn("refused", a)

    def test_inspect_refuses_a_bad_map(self):
        for bad in ('{"steps": "chat", "label": "x"}', '{"steps": 1}', '{"steps": "chat", "outcome": "verdict"}',
                    "not json", '["chat"]', "x" * 3000):
            self.assertEqual(self.inspect(bad).status_code, 400, bad)

    def test_a_load_with_the_map(self):
        self.download()
        r = self.client.post("/api/hf/load", json={"dataset": DS, "name": "chat_runs", "columns": MAP})
        self.assertEqual(r.status_code, 200, r.text)
        j = self.wait(r.json()["id"])
        self.assertEqual((j["status"], j["result"]["imported"], j["result"]["columns"]), ("done", 6, MAP), j)
        runs = self.client.get("/api/results/chat_runs/runs?limit=10").json()
        self.assertEqual(sorted(x["hidden_pass"] for x in runs), [False] * 3 + [True] * 3)

    def test_a_load_with_a_bad_map_is_refused_before_a_job_starts(self):
        self.download()
        n = len(self.client.get("/api/hf/jobs").json()["jobs"])
        for cols in ({"steps": "chat", "label": "x"}, {"steps": 1}, {"outcome": "is_correct"}, "chat",
                     {"steps": "chat", "outcome": "verdict"}):
            r = self.client.post("/api/hf/load", json={"dataset": DS, "columns": cols})
            self.assertEqual(r.status_code, 400, cols)
        r = self.client.post("/api/hf/load", json={"dataset": DS, "columns": MAP, "adapter": "atif"})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(len(self.client.get("/api/hf/jobs").json()["jobs"]), n)


class Import(HubCase):
    """POST /api/hf/import: a random sample of the Hub's rows, read with the map."""

    def setUp(self):
        super().setUp()
        p = mock.patch.dict(os.environ, {"TRACEHARNESS_HF_PAUSE": "0"})
        p.start()
        self.addCleanup(p.stop)

    def post(self, body):
        return self.client.post("/api/hf/import", json={"dataset": DS, "n": len(ROWS), **body})

    def status(self):
        for _ in range(200):
            st = self.client.get("/api/import/status").json()
            if st["status"] != "running":
                return st
            time.sleep(0.05)
        self.fail("the import did not finish")

    def test_an_import_with_the_map(self):
        r = self.post({"name": "sampled", "columns": MAP})
        self.assertEqual(r.status_code, 200, r.text)
        st = self.status()
        self.assertEqual((st["status"], st["result"]["imported"], st["result"]["adapter"]), ("done", 6, "messages"), st)
        with open(os.path.join(paths.RUNS_ROOT, "sampled", "provenance.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["columns"], MAP)
        runs = self.client.get("/api/results/sampled/runs?limit=10").json()
        self.assertEqual(sorted(x["hidden_pass"] for x in runs), [False] * 3 + [True] * 3)

    def test_a_bad_map_is_refused_before_any_request_and_a_missing_column_writes_nothing(self):
        for cols in ({"steps": "chat", "label": "x"}, {"steps": 1}, {"task": "qid"}):
            self.assertEqual(self.post({"columns": cols}).status_code, 400, cols)
        self.assertEqual(self.hub.calls, [])
        self.assertEqual(self.post({"name": "nope", "columns": {"steps": "chat", "outcome": "verdict"}}).status_code, 200)
        st = self.status()
        self.assertEqual(st["status"], "error")
        self.assertIn("no column verdict", st["error"])
        self.assertFalse(os.path.exists(os.path.join(paths.RUNS_ROOT, "nope")))


if __name__ == "__main__":
    unittest.main()
