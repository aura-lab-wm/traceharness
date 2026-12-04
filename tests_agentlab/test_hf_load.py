"""catalog.hf_load: a downloaded copy into the workspace -- streaming row files, trial trees, zips, resume,
duplicates across datasets, limits, missing optional readers (temp folders, no network)."""
import gzip
import json
import os
import shutil
import sys
import tempfile
import threading
import types
import unittest
import zipfile
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from tests_agentlab.hf_fake import msg_row                # noqa: E402
from tests_agentlab.test_hf_adapters import ATIF_STEPS, atif   # noqa: E402
from traceharness.backend import results_scope            # noqa: E402
from traceharness.catalog import hf_fetch as F            # noqa: E402
from traceharness.catalog import hf_load as L             # noqa: E402
from traceharness.catalog import hf_rows as R             # noqa: E402

SHA = "e" * 40


def row(i, text=None):
    r = msg_row(i, as_string=False)
    if text is not None:
        r["messages"][1]["content"] = [{"type": "text", "text": text}]
    return r


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="th-load-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.downloads = os.path.join(self.tmp, "downloads")
        self.runs = os.path.join(self.tmp, "runs")

    def copy(self, dataset="acme/traj", files=None, license="mit", complete=True):
        base = os.path.join(self.downloads, dataset.replace("/", "__"))
        for rel, data in (files or {}).items():
            p = os.path.join(base, "files", *rel.split("/"))
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(data if isinstance(data, bytes) else data.encode())
        os.makedirs(base, exist_ok=True)
        with open(os.path.join(base, "provenance.json"), "w") as f:
            json.dump({"source": "huggingface", "method": "download", "dataset": dataset, "revision": SHA, "license": license,
                       "redistributable": F.is_redistributable(license), "complete": complete,
                       "url": f"https://huggingface.co/datasets/{dataset}", "files": []}, f)
        return base

    def load(self, dataset="acme/traj", **kw):
        return L.load(dataset, root=self.downloads, runs_root=self.runs, **kw)

    def index(self, name):
        with open(os.path.join(self.runs, name, "index.jsonl"), encoding="utf-8") as f:
            return [json.loads(x) for x in f]


def jsonl(rows):
    return "".join(json.dumps(r) + "\n" for r in rows)


class Rows(Case):
    def test_every_row_of_every_row_file_becomes_a_run(self):
        self.copy(files={"data/a.jsonl": jsonl(row(i) for i in range(12)),
                         "data/b.json": json.dumps([row(i) for i in range(12, 20)]),
                         "data/c.jsonl.gz": gzip.compress(jsonl(row(i) for i in range(20, 25)).encode()),
                         "README.md": "# card"})
        res = self.load()
        self.assertEqual((res["imported"], res["skipped"], res["status"], res["adapter"], res["cluster"]),
                         (25, 0, "complete", "messages", "F1"))
        idx = self.index("hf_acme_traj")
        self.assertEqual(len({r["run_id"] for r in idx}), 25)
        prov = json.load(open(os.path.join(self.runs, "hf_acme_traj", "provenance.json")))
        self.assertEqual((prov["method"], prov["dataset"], prov["revision"], prov["license"], prov["complete"]),
                         ("download", "acme/traj", SHA, "mit", True))
        self.assertTrue(prov["lost"])
        self.assertEqual(os.stat(os.path.join(self.runs, "hf_acme_traj")).st_mode & 0o077, 0)

    def test_there_is_no_row_cap(self):
        self.copy(files={"data/a.jsonl": jsonl(row(i) for i in range(2100))})
        self.assertEqual(self.load()["imported"], 2100)

    def test_a_json_list_is_read_one_row_at_a_time(self):
        rows = [row(i, text="x" * 3000) for i in range(30)]
        self.copy(files={"data/big.json": json.dumps(rows)})
        with mock.patch.object(R, "CHUNK", 512):
            got = [r for r, _ in R.json_rows(os.path.join(self.downloads, "acme__traj", "files", "data", "big.json"))]
        self.assertEqual(got, rows)

    def test_a_bad_line_costs_that_line_with_its_reason(self):
        self.copy(files={"data/a.jsonl": jsonl([row(0)]) + "not json\n" + jsonl([dict(row(1), messages="[]"), row(2)])})
        res = self.load()
        self.assertEqual((res["imported"], res["skipped"]), (2, 2))
        self.assertEqual([x["ref"] for x in res["skipped_examples"]], ["files/data/a.jsonl:1", "files/data/a.jsonl:2"])

    def test_an_unknown_table_is_refused_with_its_columns(self):
        self.copy(files={"data/a.jsonl": jsonl({"text": "a", "label": 1} for _ in range(3))})
        with self.assertRaisesRegex(F.HFError, "label, text"):
            self.load()


class Resume(Case):
    def test_a_cancelled_load_continues_where_it_stopped_and_writes_no_run_twice(self):
        self.copy(files={"data/a.jsonl": jsonl(row(i) for i in range(30)), "data/b.jsonl": jsonl(row(i) for i in range(30, 45))})
        ev = threading.Event()

        def prog(done, total, unit, counts):
            if counts["imported"] >= 17:
                ev.set()
        with mock.patch.object(L, "CHECKPOINT", 5):
            with self.assertRaises(L.Cancelled):
                self.load(progress=prog, cancel=ev)
            first = len(self.index("hf_acme_traj"))
            self.assertEqual(first, 17)
            res = self.load()
        self.assertEqual((res["imported"], res["status"]), (45, "complete"))
        self.assertEqual(res["already_loaded"], 0)           # it went on from its position, re-reading nothing
        ids = [r["run_id"] for r in self.index("hf_acme_traj")]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(len(ids), 45)

    def test_a_lost_checkpoint_never_duplicates_runs(self):
        self.copy(files={"data/a.jsonl": jsonl(row(i) for i in range(10))})
        self.load()
        os.remove(os.path.join(self.runs, "hf_acme_traj", L.STATE))
        res = self.load()
        self.assertEqual((res["new_runs"], res["already_loaded"]), (0, 10))
        self.assertEqual(len(self.index("hf_acme_traj")), 10)

    def test_a_limit_stops_and_the_next_load_goes_on(self):
        self.copy(files={"data/a.jsonl": jsonl(row(i) for i in range(25))})
        res = self.load(limit=10)
        self.assertEqual((res["imported"], res["status"]), (10, "limit"))
        res = self.load()
        self.assertEqual((res["imported"], res["status"]), (25, "complete"))
        self.assertEqual(len(self.index("hf_acme_traj")), 25)


class Duplicates(Case):
    def test_a_trial_already_loaded_from_another_dataset_is_reported_not_written(self):
        self.copy("acme/one", files={"a.jsonl": jsonl(row(i) for i in range(10))})
        self.copy("copier/two", files={"a.jsonl": jsonl(row(i) for i in range(5, 15))})
        self.load("acme/one")
        res = self.load("copier/two")
        self.assertEqual((res["imported"], res["duplicates"]), (5, 5))
        same = res["duplicate_examples"][0]["same_as"]
        self.assertEqual((same["results_dir"], same["dataset"]), ("hf_acme_one", "acme/one"))
        self.assertEqual(len(self.index("hf_copier_two")), 5)

    def test_a_repeated_row_inside_one_dataset_is_a_duplicate(self):
        self.copy(files={"a.jsonl": jsonl([row(1), row(2), row(1)])})
        res = self.load()
        self.assertEqual((res["imported"], res["duplicates"]), (2, 1))


class Trees(Case):
    def test_harbor_trials_load_one_run_per_trajectory(self):
        files = {}
        for k, reward in enumerate((1.0, 0.0, 1.0)):
            t = f"jobs/j1/task-{k}__X{k}"
            files[f"{t}/agent/trajectory.json"] = json.dumps(atif(ATIF_STEPS))
            files[f"{t}/result.json"] = json.dumps({"task_name": f"task-{k}", "verifier_result": {"rewards": {"reward": reward}}})
            files[f"{t}/config.json"] = "{}"
        files["jobs/j1/config.json"] = "{}"
        self.copy("acme/harbor", files=files)
        res = self.load("acme/harbor")
        self.assertEqual((res["kind"], res["adapter"], res["imported"]), ("files", "atif", 1))
        self.assertEqual(res["duplicates"], 2)          # the three trials hold the same steps
        idx = self.index("hf_acme_harbor")
        self.assertEqual(idx[0]["task_id"], "task-0")

    def test_a_mixed_tree_reads_each_file_with_the_adapter_that_fits(self):
        # a run folder: the agent's Claude Code stream-json under prediction/, metadata.json above it, and the
        # exec event streams of the evaluation agents under evaluation/<workflow>/
        cc = os.path.join(LAB, "tests_agentlab", "fixtures", "importers", "claude_code_session.jsonl")
        stream = json.dumps({"type": "system", "subtype": "init", "session_id": "s-1", "model": "model-p"}) + "\n" + open(cc).read()
        events = [{"type": "thread.started", "thread_id": "t"},
                  {"type": "item.completed", "item": {"id": "i1", "type": "command_execution", "command": "ls", "aggregated_output": "a", "exit_code": 0}},
                  {"type": "item.completed", "item": {"id": "i2", "type": "agent_message", "text": "the workflow passes"}}]
        files = {}
        for k in range(2):
            run = f"run-{k}"
            files[f"{run}/metadata.json"] = json.dumps({"task_id": f"task-{k}", "model": "model-p", "overall": "pass" if k else "fail"})
            files[f"{run}/prediction/trajectory.jsonl"] = (stream.replace("s-1", f"s-{k}").replace("sess-abc", f"sess-{k}")
                                                           .replace("Fix it and run the tests.", f"Fix it (run {k})."))
            files[f"{run}/evaluation/check-a/trajectory.jsonl"] = jsonl(events).replace('"a"', f'"a{k}"')
        self.copy("acme/mixed", files=files)
        res = self.load("acme/mixed")
        self.assertEqual((res["imported"], res["skipped"]), (4, 0), res["skipped_examples"])
        self.assertEqual(res["by_adapter"], {"exec_events": 2, "cc_trial": 2})
        idx = {r["task_id"]: r for r in self.index("hf_acme_mixed")}
        self.assertEqual((idx["task-0"]["hidden_pass"], idx["task-1"]["hidden_pass"]), (False, True))
        self.assertEqual(idx["task-1"]["model"], "claude-sonnet-4-5")       # the transcript names its model

    def test_rows_inside_a_zip_are_unpacked_once_and_unsafe_members_refused(self):
        buf = os.path.join(self.tmp, "a.zip")
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("data/rows.jsonl", jsonl(row(i) for i in range(6)))
            z.writestr("../evil.jsonl", jsonl([row(99)]))
        with open(buf, "rb") as f:
            self.copy(files={"archive.zip": f.read()})
        res = self.load()
        self.assertEqual(res["imported"], 6)
        self.assertTrue(any("refused" in n for n in res["needs"]))
        self.assertFalse(os.path.exists(os.path.join(self.downloads, "acme__traj", "evil.jsonl")))


class Optional(Case):
    def test_parquet_without_pyarrow_says_what_to_install(self):
        if R.pyarrow_available():
            self.skipTest("pyarrow is installed here")
        self.copy(files={"data/train.parquet": b"PAR1...."})
        with self.assertRaisesRegex(F.HFError, "pip install pyarrow"):
            self.load()
        self.copy(files={"data/train.parquet": b"PAR1....", "data/extra.jsonl": jsonl([row(1)])})
        res = self.load()
        self.assertEqual(res["imported"], 1)
        self.assertTrue(any("pyarrow" in n for n in res["needs"]))

    def test_parquet_is_read_in_batches_through_pyarrow(self):
        rows = [row(i) for i in range(7)]

        class Batch:
            def __init__(self, rs):
                self.rs = rs

            def to_pylist(self):
                return self.rs

        class ParquetFile:
            def __init__(self, path):
                with open(path) as f:
                    self.rows = json.load(f)
                self.metadata = types.SimpleNamespace(num_rows=len(self.rows))

            def iter_batches(self, batch_size):
                for k in range(0, len(self.rows), 3):
                    yield Batch(self.rows[k:k + 3])
        pq = types.ModuleType("pyarrow.parquet")
        pq.ParquetFile = ParquetFile
        pa = types.ModuleType("pyarrow")
        pa.parquet = pq
        self.copy(files={"data/train.parquet": json.dumps(rows)})
        with mock.patch.dict(sys.modules, {"pyarrow": pa, "pyarrow.parquet": pq}):
            res = self.load()
        self.assertEqual(res["imported"], 7)


class Refusals(Case):
    def test_not_downloaded_or_unfinished_copies_are_refused(self):
        with self.assertRaisesRegex(F.HFError, "has not been downloaded"):
            self.load()
        self.copy(files={"a.jsonl": jsonl([row(1)])}, complete=False)
        with self.assertRaisesRegex(F.HFError, "did not finish"):
            self.load()

    def test_a_results_directory_that_is_not_this_download_is_never_touched(self):
        self.copy(files={"a.jsonl": jsonl([row(1)])})
        os.makedirs(os.path.join(self.runs, "mine"))
        with open(os.path.join(self.runs, "mine", "index.jsonl"), "w") as f:
            f.write('{"run_id": "keep"}\n')
        with self.assertRaisesRegex(F.HFError, "not loaded from this download"):
            self.load(name="mine")
        with self.assertRaises(F.HFError):
            self.load(name="../x")
        with self.assertRaises(F.HFError):
            self.load(limit=0)

    def test_a_non_permissive_licence_keeps_the_runs_out_of_exports(self):
        self.copy(files={"a.jsonl": jsonl([row(1)])}, license="other")
        self.load()
        self.assertFalse(results_scope.is_redistributable(self.runs, "hf_acme_traj"))
        prov = json.load(open(os.path.join(self.runs, "hf_acme_traj", "provenance.json")))
        self.assertEqual(prov["license"], "other")
        self.assertIn("keep this copy on this computer", prov["license_note"])


if __name__ == "__main__":
    unittest.main()
