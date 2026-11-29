"""A parquet dataset through Download -> Load into workspace with the real pyarrow (the optional `hf` extra):
written here, served by a fake Hub, read in record batches. Skipped where pyarrow is not installed. No network."""
import io
import json
import os
import sys
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from tests_agentlab.hf_fake import msg_row                        # noqa: E402
from tests_agentlab.test_hf_workspace_api import DS, Case         # noqa: E402
from traceharness.catalog import hf_rows as R                     # noqa: E402

N = 12


def parquet(rows, row_group_size=5) -> bytes:
    if not R.pyarrow_available():
        return b""                                 # the classes below are skipped
    import pyarrow as pa
    import pyarrow.parquet as pq
    buf = io.BytesIO()
    pq.write_table(pa.Table.from_pylist(rows), buf, row_group_size=row_group_size)
    return buf.getvalue()


def nested_rows():
    """messages as a list of structs, as most Hub parquet holds them: one type per field, so text content is a string,
    and a struct field a message lacks (tool_calls, tool_call_id) reads back as None."""
    out = []
    for i in range(N):
        r = msg_row(i, as_string=False)
        r["messages"] = [{**m, "content": m["content"] if isinstance(m["content"], str) else m["content"][0]["text"]} for m in r["messages"]]
        out.append(r)
    return out


def string_rows():
    """messages as one JSON string per row."""
    return [msg_row(i, as_string=True) for i in range(N)]


@unittest.skipUnless(R.pyarrow_available(), "pyarrow is not installed here (pip install -e '.[hf]')")
class NestedParquet(Case):
    files = {"README.md": b"# card", "data/train-00000-of-00001.parquet": parquet(nested_rows())}

    def test_download_then_load_reads_every_row_through_pyarrow(self):
        a = self.client.get(f"/api/hf/inspect?dataset={DS}").json()
        self.assertEqual(a["needs"], [])                                       # nothing missing here
        self.assertEqual(a["files"]["by_type"][".parquet"]["files"], 1)
        j = self.wait(self.client.post("/api/hf/download", json={"dataset": DS}).json()["id"])
        self.assertEqual(j["status"], "done", j)
        j = self.wait(self.client.post("/api/hf/load", json={"dataset": DS, "name": "pq_runs"}).json()["id"])
        self.assertEqual(j["status"], "done", j)
        res = j["result"]
        self.assertEqual((res["imported"], res["skipped"], res["adapter"]), (N, 0, "messages"), res)
        runs = self.client.get("/api/results/pq_runs/runs?limit=50").json()
        self.assertEqual(len(runs), N)
        self.assertEqual({r["hidden_pass"] for r in runs}, {True, False})       # resolved came through the batches


@unittest.skipUnless(R.pyarrow_available(), "pyarrow is not installed here (pip install -e '.[hf]')")
class StringParquet(NestedParquet):
    files = {"README.md": b"# card", "data/train-00000-of-00001.parquet": parquet(string_rows())}


@unittest.skipUnless(R.pyarrow_available(), "pyarrow is not installed here (pip install -e '.[hf]')")
class Batches(unittest.TestCase):
    def test_rows_come_back_in_order_across_row_groups(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "t.parquet")
            with open(p, "wb") as f:
                f.write(parquet(string_rows(), row_group_size=4))
            got = [r for r, _ in R.rows(p)]
        self.assertEqual([r["instance_id"] for r in got], [f"proj__lib-{i}" for i in range(N)])
        self.assertEqual(json.loads(got[0]["messages"])[1]["content"][0]["text"], "task 0")


if __name__ == "__main__":
    unittest.main()
