"""A downloaded copy read by a local session importer (local:<NAME>, catalog/hf_local): the load, its provenance,
a reload, zips, refusals, and inspect naming the importer (temp folders, fake Hub, no network)."""
import io
import json
import os
import sys
import unittest
import zipfile

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from tests_agentlab.test_hf_load import SHA, Case                       # noqa: E402
from tests_agentlab.test_hf_load import row as msg_row                   # noqa: E402
from tests_agentlab.test_hf_workspace_api import DS, Case as ApiCase     # noqa: E402
from traceharness.backend import importers, paths                        # noqa: E402
from traceharness.catalog import hf_fetch as F                           # noqa: E402
from traceharness.catalog import hf_sniff as S                           # noqa: E402

FIX = os.path.join(LAB, "tests_agentlab", "fixtures", "importers")


def tree(name) -> dict:
    """Every file of an importer fixture, relative path -> bytes."""
    top, out = os.path.join(FIX, name), {}
    for d, _dirs, files in os.walk(top):
        for fn in files:
            p = os.path.join(d, fn)
            with open(p, "rb") as f:
                out[os.path.relpath(p, top).replace(os.sep, "/")] = f.read()
    return out


def zipped(files: dict) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for rel, data in files.items():
            z.writestr(rel, data)
    return buf.getvalue()


class Load(Case):
    def prov(self, name):
        with open(os.path.join(self.runs, name, "provenance.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_an_hcompany_bundle_loads_with_its_provenance(self):
        self.copy(files={**tree("hcompany"), "README.md": "# card"})
        res = self.load(adapter="local:hcompany", name="holo")
        self.assertEqual((res["adapter"], res["cluster"], res["kind"], res["imported"], res["new_runs"], res["skipped"]),
                         ("local:hcompany", "local", "files", 2, 2, 0), res)
        idx = self.index("holo")
        self.assertEqual(len(idx), 2)
        self.assertEqual([r["hidden_pass"] for r in idx], [True, True])       # the bundle's success flags
        prov = self.prov("holo")
        self.assertEqual((prov["source"], prov["method"], prov["dataset"], prov["revision"], prov["adapter"],
                          prov["cluster"], prov["kind"], prov["complete"], prov["n_imported"], prov["license"]),
                         ("huggingface", "download", "acme/traj", SHA, "local:hcompany", "local", "files", True, 2, "mit"))
        self.assertTrue(prov["redistributable"])
        for k in ("url", "lost", "units", "needs", "status", "n_skipped", "duplicates", "skipped", "warnings",
                  "duplicate_examples", "loaded_at"):
            self.assertIn(k, prov)

    def test_an_osworld_results_tree_loads_and_a_reload_adds_nothing(self):
        self.copy(files=tree("osworld"))
        res = self.load(adapter="local:osworld", name="osw")
        self.assertEqual((res["imported"], res["skipped"], res["outcomes_known"]), (3, 0, 3), res)
        idx = self.index("osw")
        self.assertEqual(sorted(r["hidden_pass"] for r in idx), [False, True, True])
        self.assertTrue(all(r["input_tokens"] is None for r in idx))      # osworld records no tokens: unknown
        self.assertEqual(self.prov("osw")["lost"], res["lost"])
        self.assertIn("input_tokens", res["lost"][0])
        again = self.load(adapter="local:osworld", name="osw")
        self.assertEqual((again["imported"], again["new_runs"], again["already_loaded"]), (3, 0, 3))
        self.assertEqual(len(self.index("osw")), 3)

    def test_a_zipped_bundle_is_read_from_where_it_was_unpacked(self):
        self.copy(files={"bundle.zip": zipped(tree("hcompany"))})
        res = self.load(adapter="local:hcompany", name="zipped")
        self.assertEqual(res["imported"], 2, res)

    def test_files_only_a_local_importer_reads_load_without_a_chosen_format(self):
        self.copy(files={**tree("hcompany"), "README.md": "# card"})
        res = self.load(name="auto")
        self.assertEqual((res["adapter"], res["imported"]), ("local:hcompany", 2), res)

    def test_limit_does_not_apply_and_says_so(self):
        self.copy(files=tree("hcompany"))
        res = self.load(adapter="local:hcompany", name="lim", limit=1)
        self.assertEqual(res["imported"], 2)
        self.assertTrue(any("limit does not apply" in w for w in res["warnings"]))

    def test_bad_names_and_mixed_loads_are_refused(self):
        self.copy(files={**tree("hcompany"), "data/rows.jsonl": json.dumps(msg_row(1)) + "\n"})
        for bad in ("local:nope", "local:", "local:../hcompany"):
            with self.assertRaisesRegex(F.HFError, "unknown local importer"):
                self.load(adapter=bad, name="bad")
        self.assertFalse(os.path.exists(os.path.join(self.runs, "bad")))
        with self.assertRaisesRegex(F.HFError, "column map"):
            self.load(adapter="local:hcompany", name="bad", columns={"steps": "messages"})
        self.load(adapter="local:hcompany", name="one")
        with self.assertRaisesRegex(F.HFError, "local:hcompany adapter"):
            self.load(adapter="messages", name="one")
        self.load(adapter="messages", name="two")
        with self.assertRaisesRegex(F.HFError, "messages adapter"):
            self.load(adapter="local:hcompany", name="two")


class Api(ApiCase):
    files = {**tree("hcompany"), "README.md": b"# card"}

    def test_inspect_names_the_local_importer_and_keeps_the_old_sentence_as_a_note(self):
        a = self.client.get(f"/api/hf/inspect?dataset={DS}").json()
        d = a["detected"]
        self.assertEqual((d["adapter"], d["cluster"], d["kind"], d["title"]),
                         ("local:hcompany", "local", "files", importers.hcompany.DESCRIPTION), a)
        self.assertEqual(d["sampled"]["read"], 2)
        self.assertIn("A file or folder", d["note"])
        self.assertNotIn("refused", a)

    def test_download_then_load_with_a_local_importer(self):
        j = self.wait(self.client.post("/api/hf/download", json={"dataset": DS}).json()["id"])
        self.assertEqual(j["status"], "done", j)
        r = self.client.post("/api/hf/load", json={"dataset": DS, "name": "holo", "adapter": "local:hcompany"})
        self.assertEqual(r.status_code, 200, r.text)
        j = self.wait(r.json()["id"])
        self.assertEqual((j["status"], j["result"]["adapter"], j["result"]["imported"], j["result"]["skipped"]),
                         ("done", "local:hcompany", 2, 0), j)
        with open(os.path.join(paths.RUNS_ROOT, "holo", "provenance.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["adapter"], "local:hcompany")
        self.assertEqual(self.client.get("/api/results/holo/runs?limit=5").headers["x-total-count"], "2")

    def test_an_unknown_local_importer_is_refused_before_a_job_starts(self):
        j = self.wait(self.client.post("/api/hf/download", json={"dataset": DS}).json()["id"])
        self.assertEqual(j["status"], "done", j)
        n = len(self.client.get("/api/hf/jobs").json()["jobs"])
        for bad in ("local:nope", "local:", "Local:hcompany"):
            r = self.client.post("/api/hf/load", json={"dataset": DS, "adapter": bad})
            self.assertEqual(r.status_code, 400, bad)
        r = self.client.post("/api/hf/load", json={"dataset": DS, "adapter": "local:hcompany", "columns": {"steps": "x"}})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(len(self.client.get("/api/hf/jobs").json()["jobs"]), n)




def padded_run(pad: int) -> bytes:
    """An hcompany run file made bigger than one sample head, the way real Holo4 run files are (about 90 KB)."""
    d = json.loads(tree("hcompany")["data/t/chrome-7-aaaa1111.json"])
    d["system"] = d.get("system", "") + " " + "x" * pad
    return json.dumps(d).encode()


class ApiBigFiles(ApiCase):
    """A .json run file bigger than the 64 KB head is still judged: it is read whole when the listing says it is small."""
    files = {"data/index.json": tree("hcompany")["data/index.json"], "data/t/big-1.json": padded_run(90_000),
             "data/t/big-2.json": padded_run(120_000), "README.md": b"# card"}

    def test_inspect_reads_a_run_file_bigger_than_one_head_whole(self):
        self.assertGreater(len(self.files["data/t/big-1.json"]), S.SAMPLE_BYTES)
        d = self.client.get(f"/api/hf/inspect?dataset={DS}").json()["detected"]
        self.assertEqual(d["adapter"], "local:hcompany", d)
        self.assertEqual(d["sampled"]["read"], 2)

    def test_the_whole_file_rule_has_a_ceiling(self):
        self.assertEqual(S._limit("data/t/a.json", 90_000), 90_000)
        self.assertEqual(S._limit("data/t/a.json", 10), S.SAMPLE_BYTES)
        self.assertEqual(S._limit("data/t/a.json", S.WHOLE_JSON + 1), S.SAMPLE_BYTES)
        self.assertEqual(S._limit("data/rows.jsonl", 90_000), S.SAMPLE_BYTES)
        self.assertEqual(S._limit("data/t/a.json", None), S.SAMPLE_BYTES)
        self.assertEqual(S._limit("data/t/a.json", True), S.SAMPLE_BYTES)

if __name__ == "__main__":
    unittest.main()
