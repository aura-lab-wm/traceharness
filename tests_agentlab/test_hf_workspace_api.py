"""/api/hf search, inspect, download, load, jobs and cancel, against a fake Hub (no network, temp lab)."""
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi.testclient import TestClient                          # noqa: E402
from tests_agentlab.hf_fake import MSG_FEATURES, FakeHub, msg_row  # noqa: E402
from tests_agentlab.test_hf_adapters import ATIF_STEPS, atif       # noqa: E402
from tests_agentlab.test_hf_download import FakeFiles              # noqa: E402
from traceharness.backend import hf_jobs, hf_workspace_api as W, metrics, paths   # noqa: E402
from traceharness.backend.app import app                           # noqa: E402
from traceharness.catalog import hf_download, hf_fetch as F, hf_rows   # noqa: E402

DS = "acme/traj"
SHA = "c" * 40
SEARCH = [{"id": "acme/traj", "downloads": 120, "likes": 3, "tags": ["license:mit", "format:parquet", "size_categories:1K<n<10K"],
           "gated": False, "private": False, "lastModified": "2026-01-02T03:04:05.000Z"},
          {"id": "bad id with spaces"}, {"id": "other/set", "downloads": 7, "tags": [], "gated": "auto"}]


def jsonl(rows):
    return ("".join(json.dumps(r) + "\n" for r in rows)).encode()


class Case(unittest.TestCase):
    files = {"README.md": b"# card", "data/a.jsonl": jsonl(msg_row(i, as_string=False) for i in range(12))}

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="th-ws-api-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        data, runs = os.path.join(self.tmp, "data"), os.path.join(self.tmp, "data", "runs")
        os.makedirs(runs)
        self.hub = FakeHub(dataset=DS, sha=SHA, rows=[msg_row(i, as_string=False) for i in range(12)], features=MSG_FEATURES)
        self.fx = FakeFiles(self.files, lfs=())
        self.pages = []
        for p in (mock.patch.object(paths, "DATA_ROOT", data), mock.patch.object(paths, "RUNS_ROOT", runs),
                  mock.patch.object(metrics, "RUNS_ROOT", runs), mock.patch.object(F, "http_fetch", self.hub),
                  mock.patch.object(F, "http_page", self.page), mock.patch.object(F, "http_open", self.fx.open)):
            p.start()
            self.addCleanup(p.stop)
        W._CACHE.clear()
        hf_jobs._JOBS.clear()
        self.client = TestClient(app)

    def page(self, url):
        self.pages.append(url)
        if urllib.parse.urlsplit(url).path == "/api/datasets":
            return SEARCH, None
        return self.fx.page(url)

    def wait(self, job_id, timeout=10):
        end = time.time() + timeout
        while time.time() < end:
            j = self.client.get(f"/api/hf/jobs/{job_id}").json()
            if j["status"] != "running":
                return j
            time.sleep(0.02)
        self.fail("the job did not finish")


class Search(Case):
    def test_the_hubs_answer_mapped_and_unsafe_ids_dropped(self):
        r = self.client.get("/api/hf/search?q=agent%20traces&limit=5")
        self.assertEqual(r.status_code, 200)
        got = r.json()["datasets"]
        self.assertEqual([d["id"] for d in got], ["acme/traj", "other/set"])
        self.assertEqual((got[0]["license"], got[0]["redistributable"], got[0]["formats"]), ("mit", True, ["parquet"]))
        self.assertTrue(got[1]["gated"])
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(self.pages[0]).query))
        self.assertEqual((q["search"], q["sort"], q["limit"]), ("agent traces", "downloads", "5"))

    def test_a_second_search_within_a_minute_is_served_from_memory(self):
        self.client.get("/api/hf/search?q=x")
        self.client.get("/api/hf/search?q=x")
        self.assertEqual(len(self.pages), 1)

    def test_bad_queries_and_cross_site_callers_are_refused_before_any_request(self):
        for q in ("q=a%3Bb", "q=" + "a" * 81, "limit=0", "limit=51", "limit=x"):
            self.assertIn(self.client.get(f"/api/hf/search?{q}").status_code, (400, 422), q)
        self.assertEqual(self.client.get("/api/hf/search", headers={"Origin": "https://evil.example"}).status_code, 403)
        self.assertEqual(self.pages, [])


class Inspect(Case):
    def test_rows_licence_size_columns_cluster_and_what_is_lost(self):
        r = self.client.get(f"/api/hf/inspect?dataset={DS}")
        self.assertEqual(r.status_code, 200, r.text)
        a = r.json()
        self.assertEqual((a["license"], a["redistributable"], a["revision"]), ("cc-by-4.0", True, SHA))
        self.assertEqual((a["rows"]["available"], a["rows"]["total"]), (True, 12))
        self.assertIn("messages", [c["name"] for c in a["rows"]["columns"]])
        self.assertEqual(len(a["rows"]["first_rows"]), 5)
        self.assertEqual(a["files"]["total_bytes"], sum(len(v) for v in self.files.values()))
        self.assertEqual((a["detected"]["adapter"], a["detected"]["cluster"], a["detected"]["kind"]), ("messages", "F1", "rows"))
        self.assertTrue(a["detected"]["lost"])
        sample = a["detected"]["sample"]
        self.assertTrue(sample["readable"])
        self.assertEqual((sample["steps"], sample["tool_calls"], sample["outcome_known"]), (2, 1, True))
        self.assertIn("input_tokens", sample["unknown_fields"])
        self.assertEqual(a["local"]["downloaded"], False)
        self.assertEqual(a["default_name"], "hf_acme_traj")

    def test_a_tree_of_trials_is_a_file_cluster(self):
        self.fx = FakeFiles({"jobs/j/t__a/agent/trajectory.json": json.dumps(atif(ATIF_STEPS)).encode(),
                             "jobs/j/t__a/result.json": b"{}"}, lfs=())
        self.hub = FakeHub(dataset=DS, sha=SHA, rows=[], features=MSG_FEATURES)
        with mock.patch.object(F, "http_fetch", self.hub):
            a = self.client.get(f"/api/hf/inspect?dataset={DS}").json()
        self.assertEqual((a["detected"]["adapter"], a["detected"]["kind"], a["detected"]["units"]), ("atif", "files", 1))

    def test_parquet_only_says_what_this_computer_lacks(self):
        if hf_rows.pyarrow_available():
            self.skipTest("pyarrow is installed here")
        self.fx = FakeFiles({"data/train.parquet": b"PAR1", "README.md": b"#"}, lfs=())
        a = self.client.get(f"/api/hf/inspect?dataset={DS}").json()
        self.assertTrue(any("pip install pyarrow" in n and "cannot be loaded" in n for n in a["needs"]))

    def test_bad_ids_gated_sets_and_cross_site_callers_are_refused(self):
        self.assertEqual(self.client.get("/api/hf/inspect?dataset=a/../b").status_code, 400)
        self.assertEqual(self.client.get(f"/api/hf/inspect?dataset={DS}", headers={"Sec-Fetch-Site": "cross-site"}).status_code, 403)
        with mock.patch.object(F, "http_fetch", FakeHub(dataset=DS, gated="manual")):
            r = self.client.get(f"/api/hf/inspect?dataset={DS}")
        self.assertEqual(r.status_code, 400)
        self.assertIn("gated", r.json()["detail"])


class DownloadAndLoad(Case):
    def test_download_then_load_with_progress_and_the_runs_are_in_the_workspace(self):
        r = self.client.post("/api/hf/download", json={"dataset": DS})
        self.assertEqual(r.status_code, 200, r.text)
        j = self.wait(r.json()["id"])
        self.assertEqual(j["status"], "done", j)
        self.assertEqual(j["progress"]["done"], j["progress"]["total"])
        self.assertEqual(j["result"]["n_files"], 2)
        self.assertEqual([d["dataset"] for d in self.client.get("/api/hf/downloads").json()["downloads"]], [DS])
        r = self.client.post("/api/hf/load", json={"dataset": DS, "name": "traj_runs"})
        self.assertEqual(r.status_code, 200, r.text)
        j = self.wait(r.json()["id"])
        self.assertEqual((j["status"], j["result"]["imported"], j["result"]["adapter"]), ("done", 12, "messages"))
        self.assertIn("traj_runs", [d["name"] for d in self.client.get("/api/results").json()])
        page = self.client.get("/api/results/traj_runs/runs?limit=5")
        self.assertEqual((len(page.json()), page.headers["x-total-count"]), (5, "12"))
        jobs = self.client.get("/api/hf/jobs").json()["jobs"]
        self.assertEqual([x["kind"] for x in jobs], ["load", "download"])

    def test_every_input_is_checked_before_a_job_starts(self):
        for body in ({"dataset": "a/../b"}, {"dataset": DS, "include": ["../x"]}, {"dataset": DS, "confirm_bytes": -1},
                     {"dataset": DS, "include": ["a"] * 40}):
            self.assertEqual(self.client.post("/api/hf/download", json=body).status_code, 400, body)
        for body in ({"dataset": DS, "confirm_bytes": "5"}, {"dataset": DS, "replace": "yes"}, {"include": ["x"]}):
            self.assertEqual(self.client.post("/api/hf/download", json=body).status_code, 422, body)
        self.assertEqual(self.client.post("/api/hf/load", json={"dataset": DS}).status_code, 400)       # not downloaded
        base = os.path.join(paths.DATA_ROOT, "downloads", "acme__traj")
        os.makedirs(base)
        with open(os.path.join(base, "provenance.json"), "w") as f:
            json.dump({"source": "huggingface", "dataset": DS, "revision": SHA, "complete": True}, f)
        for body in ({"dataset": DS, "adapter": "nope"}, {"dataset": DS, "limit": 0}, {"dataset": DS, "name": "../x"},
                     {"dataset": DS, "name": "captured"}):
            self.assertEqual(self.client.post("/api/hf/load", json=body).status_code, 400, body)
        self.assertEqual(hf_jobs.listing(), [])

    def test_a_cross_site_write_is_refused_by_the_guard(self):
        r = self.client.post("/api/hf/download", json={"dataset": DS}, headers={"Origin": "https://evil.example"})
        self.assertEqual(r.status_code, 403)
        r = self.client.post("/api/hf/download", content=json.dumps({"dataset": DS}), headers={"Content-Type": "text/plain"})
        self.assertNotEqual(r.status_code, 200)
        self.assertEqual(hf_jobs.listing(), [])


class Jobs(Case):
    def test_a_running_job_can_be_cancelled_and_a_second_of_its_kind_waits(self):
        started = threading.Event()

        def work(progress, cancel):
            started.set()
            if cancel.wait(5):
                raise hf_download.Cancelled("the download was cancelled")
            return {}
        j = hf_jobs.start("download", DS, work)
        started.wait(5)
        with self.assertRaises(Exception) as cm:
            hf_jobs.start("download", "other/set", work)
        self.assertEqual(cm.exception.status_code, 409)
        self.assertEqual(self.client.post(f"/api/hf/jobs/{j['id']}/cancel", json={}).status_code, 200)
        self.assertEqual(self.wait(j["id"])["status"], "cancelled")
        self.assertEqual(self.client.post(f"/api/hf/jobs/{j['id']}/cancel", json={}).status_code, 409)

    def test_unknown_jobs_are_404_and_an_unexpected_failure_shows_no_internals(self):
        self.assertEqual(self.client.get("/api/hf/jobs/zzz").status_code, 404)
        self.assertEqual(self.client.get("/api/hf/jobs/0123456789ab").status_code, 404)
        self.assertIn(self.client.post("/api/hf/jobs/../x/cancel", json={}).status_code, (404, 405))

        def boom(progress, cancel):
            raise KeyError("/Users/someone/secret/path")
        j = self.wait(hf_jobs.start("load", DS, boom)["id"])
        self.assertEqual(j["status"], "error")
        self.assertNotIn("/Users/", j["error"])
        self.assertIn("error id", j["error"])

    def test_the_adapters_route_lists_every_cluster(self):
        got = self.client.get("/api/hf/adapters").json()["adapters"]
        self.assertEqual(sorted(a["cluster"] for a in got if a["cluster"] != "local"),
                         ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8"])

    def test_the_adapters_route_lists_every_local_importer(self):
        from traceharness.backend import importers
        got = [a for a in self.client.get("/api/hf/adapters").json()["adapters"] if a["cluster"] == "local"]
        self.assertEqual([a["adapter"] for a in got], ["local:" + m.NAME for m in importers.SOURCES])
        osw = next(a for a in got if a["adapter"] == "local:osworld")
        self.assertEqual((osw["kind"], osw["title"]), ("files", importers.osworld.DESCRIPTION))
        self.assertEqual(len(osw["lost"]), 1)
        self.assertIn("input_tokens", osw["lost"][0])


if __name__ == "__main__":
    unittest.main()
