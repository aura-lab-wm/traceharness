"""A dataset whose data is one pretty-printed JSON list larger than the sample read from it.

The first bytes of such a file are "[" and a cut object, so no line parses: the first record is the list's first
element, read whole from the cut sample. Inspect then names the row format and Load works. Fake Hub, no network,
temp lab."""
import json
import os
import sys
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from tests_agentlab.hf_fake import msg_row                      # noqa: E402
from tests_agentlab.test_hf_workspace_api import DS, Case       # noqa: E402
from traceharness.catalog import hf_sniff as S                  # noqa: E402

ROWS = 240
BIG = json.dumps([msg_row(i, as_string=False) for i in range(ROWS)], indent=2).encode()


class FirstRecord(unittest.TestCase):
    def test_the_sample_is_cut_inside_the_list(self):
        self.assertGreater(len(BIG), S.SAMPLE_BYTES)

    def test_the_first_element_of_a_cut_json_list_is_judged(self):
        got = S.judge("set_1k.json", BIG[: S.SAMPLE_BYTES], complete=False)
        self.assertEqual((got["as"], got["adapter"]), ("rows", "messages"), got)

    def test_a_list_whose_first_element_is_cut_is_still_not_judged(self):
        self.assertIsNone(S._first_record(b'[\n  {"messages": [{"role": "user", "content": "hi', complete=False))

    def test_json_lines_are_read_as_before(self):
        lines = b"".join(json.dumps(msg_row(i, as_string=False)).encode() + b"\n" for i in range(3))
        self.assertEqual(S._first_record(lines, complete=True), msg_row(0, as_string=False))


class OneBigJsonList(Case):
    files = {"README.md": b"# card", "set_1k.json": BIG}

    def test_inspect_names_the_format_and_refuses_nothing(self):
        a = self.client.get(f"/api/hf/inspect?dataset={DS}").json()
        self.assertEqual(((a["detected"] or {}).get("adapter"), (a["detected"] or {}).get("kind")), ("messages", "rows"), a.get("refused"))
        self.assertNotIn("refused", a)

    def test_load_into_a_workspace_reads_every_row(self):
        r = self.client.post("/api/hf/download", json={"dataset": DS})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.wait(r.json()["id"])["status"], "done")
        r = self.client.post("/api/hf/load", json={"dataset": DS, "name": "big_list"})
        self.assertEqual(r.status_code, 200, r.text)
        j = self.wait(r.json()["id"])
        self.assertEqual((j["status"], j["result"]["imported"], j["result"]["adapter"]), ("done", ROWS, "messages"), j)


if __name__ == "__main__":
    unittest.main()
