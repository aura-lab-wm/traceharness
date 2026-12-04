"""Format detection from a dataset's files, when the Hub's row viewer shows a shape the files do not hold.

The Hub converts a tree of raw agent sessions into rows of its own (format:agent-traces): the viewer's columns
then name OpenAI-style messages while each file is a session log. Inspect and a load without a chosen format
judge the files from their first bytes. Fake Hub, no network, temp lab."""
import json
import os
import sys
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from tests_agentlab.test_hf_download import FakeFiles            # noqa: E402
from tests_agentlab.test_hf_workspace_api import DS, SHA, Case   # noqa: E402
from traceharness.catalog import hf_adapters as A                # noqa: E402
from traceharness.catalog import hf_fetch as F                   # noqa: E402
from traceharness.catalog import hf_sniff as S                   # noqa: E402

CC_SESSION = os.path.join(LAB, "tests_agentlab", "fixtures", "importers", "claude_code_session.jsonl")
CODEX = os.path.join(LAB, "tests_agentlab", "fixtures", "importers", "codex_rollout.jsonl")


def cc(k):
    """A Claude Code session JSONL, made distinct by its prompt (one trial each, not duplicates)."""
    with open(CC_SESSION, encoding="utf-8") as f:
        return f.read().replace("Fix it and run the tests.", f"Fix it and run the tests ({k}).").replace("sess-abc", f"sess-{k}").encode()


def pi(k):
    """A session log in a format no adapter here reads: a session record, then model and message records."""
    recs = [{"type": "session", "version": 3, "id": f"s{k}", "timestamp": "2026-01-01T00:00:00Z", "cwd": "/work"},
            {"type": "model_change", "id": "m1", "parentId": None, "timestamp": "2026-01-01T00:00:01Z", "provider": "p", "modelId": "model-x"},
            {"type": "message", "id": "u1", "parentId": "m1", "timestamp": "2026-01-01T00:00:02Z",
             "message": {"role": "user", "content": [{"type": "text", "text": f"What is in this folder ({k})?"}]}}]
    return "".join(json.dumps(r) + "\n" for r in recs).encode()


class SessionsBehindTheViewer(Case):
    files = {"README.md": b"# card", "claude-code.jsonl": cc(1), "intern.jsonl": cc(2), "pi-run.jsonl": pi(1)}

    def test_session_files_are_detected_from_their_bytes_not_from_the_viewers_columns(self):
        a = self.client.get(f"/api/hf/inspect?dataset={DS}").json()
        self.assertEqual((a["detected"]["adapter"], a["detected"]["kind"], a["detected"]["units"]), ("cc_trial", "files", 3), a)
        self.assertEqual(a["detected"]["sampled"], {"read": 2, "of": 3})
        # what the viewer shows stays named: the random sample reads those rows
        self.assertEqual(a["viewer"]["adapter"], "messages")
        # each sampled file read once, from its start
        self.assertEqual(sorted(p for p, start in self.fx.opened), ["claude-code.jsonl", "intern.jsonl", "pi-run.jsonl"])

    def test_a_load_without_a_chosen_format_reads_the_sessions_and_skips_the_other_file(self):
        j = self.wait(self.client.post("/api/hf/download", json={"dataset": DS}).json()["id"])
        self.assertEqual(j["status"], "done", j)
        j = self.wait(self.client.post("/api/hf/load", json={"dataset": DS, "name": "agent_traces"}).json()["id"])
        self.assertEqual(j["status"], "done", j)
        self.assertEqual((j["result"]["imported"], j["result"]["skipped"], j["result"]["adapter"]), (2, 1, "cc_trial"), j["result"])

    def test_read_it_as_still_wins(self):
        j = self.wait(self.client.post("/api/hf/download", json={"dataset": DS}).json()["id"])
        self.assertEqual(j["status"], "done", j)
        # a chosen format is used as chosen, even one that reads none of these lines
        j = self.wait(self.client.post("/api/hf/load", json={"dataset": DS, "name": "as_rows", "adapter": "messages"}).json()["id"])
        self.assertEqual((j["status"], j["result"]["adapter"], j["result"]["imported"]), ("done", "messages", 0), j)


class SessionsNothingHereReads(Case):
    files = {"README.md": b"# card", "a.jsonl": pi(1), "b.jsonl": pi(2)}

    def test_inspect_says_what_the_files_hold_and_offers_the_viewers_rows(self):
        a = self.client.get(f"/api/hf/inspect?dataset={DS}").json()
        self.assertIsNone(a["detected"], a["detected"])
        self.assertIn('"session"', a["refused"])
        # the random sample reads the viewer's rows instead: the page offers it from this field
        self.assertEqual((a["viewer"]["adapter"], a["viewer"]["sample"]["readable"]), ("messages", True))

    def test_a_load_says_what_the_files_are_instead_of_naming_columns(self):
        j = self.wait(self.client.post("/api/hf/download", json={"dataset": DS}).json()["id"])
        self.assertEqual(j["status"], "done", j)
        j = self.wait(self.client.post("/api/hf/load", json={"dataset": DS, "name": "pi"}).json()["id"])
        self.assertEqual(j["status"], "error", j)
        self.assertIn('"session"', j["error"])
        self.assertNotIn("not a shape this console reads", j["error"])


class CutFirstRows(SessionsNothingHereReads):
    """The viewer cut every first row (large sessions): one row is read whole from /rows to judge the sample."""

    def setUp(self):
        super().setUp()
        hub = self.hub
        def cut(url):
            got = hub(url)
            if "/first-rows?" in url:
                got = {**got, "rows": [{**r, "truncated_cells": ["messages"]} for r in got["rows"]]}
            return got
        cut.calls = hub.calls
        p = mock.patch.object(F, "http_fetch", cut)
        p.start()
        self.addCleanup(p.stop)

    def test_inspect_says_what_the_files_hold_and_offers_the_viewers_rows(self):
        super().test_inspect_says_what_the_files_hold_and_offers_the_viewers_rows()
        self.assertEqual(len([c for c in self.hub.calls if "/rows?" in c and "offset=0" in c and "length=1" in c]), 1)


class SideFilesBesideParquet(Case):
    """A tools.json beside the parquet the viewer reads: the viewer's rows are the data, the side file is not judged."""
    files = {"README.md": b"# card", "tools.json": json.dumps([{"type": "function", "function": {"name": "bash"}}]).encode(),
             "trajectories.parquet": b"PAR1...."}

    def test_the_viewer_format_stands(self):
        a = self.client.get(f"/api/hf/inspect?dataset={DS}").json()
        self.assertEqual((a["detected"] or {}).get("adapter"), "messages", a.get("refused"))
        self.assertNotIn("refused", a)
        self.assertEqual(self.fx.opened, [])


class RowsThatAreRows(Case):
    """The files hold the viewer's rows themselves: the rows detection stands, after one look at one file."""
    files = {**Case.files, "data/b.jsonl": Case.files["data/a.jsonl"]}

    def test_the_rows_detection_is_confirmed_by_one_file(self):
        a = self.client.get(f"/api/hf/inspect?dataset={DS}").json()
        self.assertEqual((a["detected"]["adapter"], a["detected"]["kind"]), ("messages", "rows"))
        self.assertEqual([p for p, _ in self.fx.opened], ["data/a.jsonl"])


class Judge(unittest.TestCase):
    def test_a_cut_sample_reads_only_its_whole_lines(self):
        data = cc(1)
        got = S.judge("x.jsonl", data[: len(data) // 2], complete=False)
        self.assertEqual((got["as"], got["adapter"]), ("files", "cc_trial"))

    def test_a_session_format_only_the_local_importers_read_is_named_with_the_way_to_import_it(self):
        with open(CODEX, "rb") as f:
            got = S.judge("rollout.jsonl", f.read(), complete=True)
        self.assertEqual((got["as"], got["local"]), (None, "codex"))
        self.assertIn("A file or folder", S.refusal([got]))

    def test_exec_event_streams_are_known_by_their_first_record(self):
        lines = [{"type": "thread.started", "thread_id": "t"}, {"type": "turn.started"}]
        got = S.judge("run.jsonl", "".join(json.dumps(x) + "\n" for x in lines).encode(), complete=True)
        self.assertEqual((got["as"], got["adapter"]), ("files", "exec_events"))
        self.assertIs(A.sniff_file, S.A.sniff_file)


if __name__ == "__main__":
    unittest.main()
