"""Browser-use runs started from a machine's page (traceharness/browser, docs/BROWSER.md).

The agent's own Python is replaced by tests_agentlab/fixtures/fake_browser_python.py: it answers --list with two
benchmarks and, for a run, writes each episode as AgentRewardBench files with one screenshot, as episodes.py does.
"""
import json
import os
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient                  # noqa: E402

from traceharness.backend import app as A                   # noqa: E402
from traceharness.browser import jobs                       # noqa: E402
from traceharness.remote import models                      # noqa: E402

FAKE = os.path.join(os.path.dirname(__file__), "fixtures", "fake_browser_python.py")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.runs = os.path.join(self.tmp, "data", "runs")
        os.makedirs(self.runs)
        for name, value in (("BROWSER_ROOT", os.path.join(self.tmp, "data", "browser")), ("RUNS_ROOT", self.runs)):
            p = mock.patch.object(jobs, name, value)
            p.start()
            self.addCleanup(p.stop)
        env = mock.patch.dict(os.environ, {"TRACEHARNESS_BROWSER_PYTHON": sys.executable + " " + FAKE})
        env.start()
        self.addCleanup(env.stop)
        jobs.forget()
        self.addCleanup(jobs.forget)
        models.register("gpu13", "http://127.0.0.1:9/v1", ["acme-vision-27b"], api={"acme-vision-27b": "acme/vision-27b"})
        self.addCleanup(models.unregister, "gpu13")
        self.c = TestClient(A.app)

    def wait(self, job_id, seconds=60):
        end = time.time() + seconds
        while time.time() < end:
            j = self.c.get("/api/browser/runs", params={"id": job_id}).json()
            if j["state"] in ("done", "failed", "stopped"):
                return j
            time.sleep(0.1)
        self.fail("timed out")

    def start(self, **kw):
        body = {"model": "gpu13/acme-vision-27b", "benchmark": "miniwob", "tasks": ["miniwob.click-button", "miniwob.enter-text"],
                "runs": 3, "temperature": 1.0, "out": "web_runs", **kw}
        return self.c.post("/api/browser/runs", json=body)


class SetupTest(Base):
    def test_with_the_agents_python_it_lists_what_can_run_here(self):
        s = self.c.get("/api/browser/setup").json()
        self.assertTrue(s["ready"])
        self.assertEqual([b["id"] for b in s["benchmarks"]], ["miniwob", "workarena_l1"])
        self.assertEqual(s["benchmarks"][0]["tasks"][:2], ["miniwob.click-button", "miniwob.enter-text"])

    def test_without_it_says_what_to_set(self):
        with mock.patch.dict(os.environ, {"TRACEHARNESS_BROWSER_PYTHON": ""}):
            jobs.forget()
            s = self.c.get("/api/browser/setup").json()
        self.assertFalse(s["ready"])
        self.assertIn("TRACEHARNESS_BROWSER_PYTHON", s["why"])
        self.assertEqual(s["benchmarks"], [])


class RunTest(Base):
    def test_each_task_runs_three_times_and_every_episode_lands_in_the_dataset_with_its_screenshots(self):
        r = self.start()
        self.assertEqual(r.status_code, 200, r.text)
        j = self.wait(r.json()["id"])
        self.assertEqual(j["state"], "done", j.get("error"))
        self.assertEqual((j["done"], j["total"], j["passed"]), (6, 6, 3))
        index = [json.loads(line) for line in open(os.path.join(self.runs, "web_runs", "index.jsonl"))]
        self.assertEqual(len(index), 6)
        runs = [d for d in os.listdir(os.path.join(self.runs, "web_runs")) if d.startswith("imp-")]
        summary = json.load(open(os.path.join(self.runs, "web_runs", runs[0], "summary.json")))
        self.assertEqual(summary["model"], "acme-vision-27b-t1.0")
        self.assertTrue(os.listdir(os.path.join(self.runs, "web_runs", runs[0], "screens")))

    def test_the_agent_is_pointed_at_the_machines_model(self):
        j = self.wait(self.start().json()["id"])
        said = json.load(open(os.path.join(jobs.BROWSER_ROOT, "web_runs", "asked.json")))
        self.assertEqual(said["VLLM_API_URL"], "http://127.0.0.1:9/v1")
        self.assertEqual(said["model"], "acme/vision-27b")
        self.assertEqual((said["runs"], said["temperature"]), ("3", "1.0"))
        self.assertEqual(j["model"], "gpu13/acme-vision-27b")

    def test_a_model_no_machine_serves_is_refused(self):
        r = self.start(model="gpu13/not-served")
        self.assertEqual(r.status_code, 409)
        self.assertIn("not served", r.json()["detail"])

    def test_a_task_of_another_benchmark_or_a_bad_name_is_refused(self):
        self.assertEqual(self.start(tasks=["workarena.servicenow.all-menu"]).status_code, 400)
        self.assertEqual(self.start(out="../elsewhere").status_code, 422)
        self.assertEqual(self.start(runs=0).status_code, 422)

    def test_a_dataset_that_is_not_a_browser_run_is_not_written_into(self):
        os.makedirs(os.path.join(self.runs, "someone_elses"))
        r = self.start(out="someone_elses")
        self.assertEqual(r.status_code, 409)

    def test_what_stops_the_agent_before_any_episode_is_said(self):
        j = self.wait(self.start(benchmark="workarena_l1", tasks=["workarena.servicenow.all-menu"]).json()["id"])
        self.assertEqual(j["state"], "failed")
        self.assertIn("Agree", j["error"])

    def test_stop_ends_the_run(self):
        j = self.start(tasks=["miniwob.slow"]).json()
        self.c.post("/api/browser/runs/stop", json={"id": j["id"]})
        self.assertEqual(self.wait(j["id"])["state"], "stopped")


class GuardTest(Base):
    def test_a_python_that_cannot_start_is_said_without_the_systems_own_words(self):
        with mock.patch.dict(os.environ, {"TRACEHARNESS_BROWSER_PYTHON": "/nowhere/at/all/python"}):
            jobs._SETUP = None
            s = self.c.get("/api/browser/setup").json()
        jobs._SETUP = None
        self.assertFalse(s["ready"])
        self.assertIn("did not start", s["why"])
        self.assertIn("error id", s["why"])
        self.assertNotIn("/nowhere/at/all", s["why"])
        self.assertNotIn("Errno", s["why"])

    def test_the_runs_folder_is_inside_the_browser_folder(self):
        j = self.wait(self.start(runs=1).json()["id"])
        run = jobs.get(j["id"])
        inside = os.path.realpath(jobs.BROWSER_ROOT) + os.sep
        self.assertTrue(run.root.startswith(inside), run.root)
        for bad in ("..", "a/../../b", ".hidden"):
            self.assertIn(self.start(out=bad).status_code, (400, 422), bad)


class SturdyTest(Base):
    """The stand-in child always prints log lines, bytes that are not UTF-8 and malformed or forged @@TH lines first."""

    def test_lines_that_are_not_ours_neither_end_the_run_nor_count(self):
        j = self.wait(self.start(runs=1).json()["id"])
        self.assertEqual((j["state"], j["done"], j["total"], j["passed"], j["errors"]), ("done", 2, 2, 1, 0))
        self.assertEqual(sorted(e["task"] for e in j["episodes"]), ["miniwob.click-button", "miniwob.enter-text"])
        # the forged episode named a task this run does not have: nothing of it is served
        shot = self.c.get("/api/browser/runs/screen", params={"id": j["id"], "run": 1, "task": "../../elsewhere", "step": 0})
        self.assertEqual(shot.status_code, 404)

    def test_a_child_that_crashes_ends_the_run_as_failed_with_its_last_words(self):
        j = self.wait(self.start(tasks=["miniwob.crash"], runs=1).json()["id"])
        self.assertEqual(j["state"], "failed")
        self.assertIn("the browser could not start", j["error"])
        # and the name is free again
        self.assertEqual(self.start(runs=1).status_code, 200)

    def test_stop_leaves_no_child_running(self):
        j = self.start(tasks=["miniwob.slow"], runs=1).json()
        asked = os.path.join(jobs.BROWSER_ROOT, "web_runs", "asked.json")
        end = time.time() + 20
        while not os.path.isfile(asked) and time.time() < end:
            time.sleep(0.05)
        time.sleep(0.2)
        pid = json.load(open(asked))["pid"]
        self.c.post("/api/browser/runs/stop", json={"id": j["id"]})
        self.assertEqual(self.wait(j["id"])["state"], "stopped")
        end = time.time() + 10
        gone = False
        while time.time() < end and not gone:
            try:
                os.kill(pid, 0)
                time.sleep(0.1)
            except ProcessLookupError:
                gone = True
        self.assertTrue(gone)

    def test_a_task_named_twice_runs_once(self):
        j = self.wait(self.start(tasks=["miniwob.click-button", "miniwob.click-button"], runs=2).json()["id"])
        self.assertEqual((j["tasks"], j["total"], j["done"]), (1, 2, 2))
        self.assertEqual(json.load(open(os.path.join(jobs.BROWSER_ROOT, "web_runs", "asked.json")))["tasks"], "miniwob.click-button")

    def test_a_copy_that_breaks_is_said_and_the_run_still_ends(self):
        def boom(*a, **kw):
            raise OSError("no route to host")
        with mock.patch("traceharness.remote.api._hosts", lambda: {"aliases": ["gpu13"], "patterns": []}), \
                mock.patch("traceharness.browser.keep.keep", boom):
            j = self.wait(self.start(runs=1, keep_on={"host": "gpu13", "folder": "/lab"}).json()["id"])
        self.assertEqual(j["state"], "done")
        self.assertIn("no route to host", j["kept"]["error"])

    def test_an_import_that_fails_is_said_apart_from_why_the_run_ended(self):
        with mock.patch("traceharness.backend.importers.import_path", side_effect=ValueError("disk full")):
            j = self.wait(self.start(runs=1).json()["id"])
        self.assertEqual((j["state"], j["error"]), ("done", None))
        self.assertIn("disk full", j["import_error"])


class LiveTest(Base):
    def test_a_running_episode_shows_its_steps_and_the_screen_the_agent_saw(self):
        j = self.start(tasks=["miniwob.slow"], runs=1).json()
        q = {"id": j["id"], "run": 1, "task": "miniwob.slow"}
        end = time.time() + 30
        while time.time() < end:
            rows = self.c.get("/api/browser/runs", params={"id": j["id"]}).json()["episodes"]
            if rows and rows[0]["steps"] == 1:
                break
            time.sleep(0.1)
        self.assertEqual(rows, [{"run": 1, "task": "miniwob.slow", "state": "running", "steps": 1, "last": "click('5')"}])
        ep = self.c.get("/api/browser/runs/episode", params=q).json()
        self.assertEqual(ep["state"], "running")
        self.assertEqual([(s["n"], s["action"], s["think"], s["input_tokens"]) for s in ep["steps"]], [(0, "click('5')", "click it", 1200)])
        shot = self.c.get("/api/browser/runs/screen", params={**q, "step": 0})
        self.assertEqual((shot.status_code, shot.headers["content-type"]), (200, "image/png"))
        self.assertTrue(shot.content.startswith(b"\x89PNG"))
        for bad in ({**q, "step": 9}, {**q, "task": "miniwob.click-button", "step": 0}, {**q, "task": "../../x", "step": 0},
                    {**q, "id": "nope", "step": 0}):
            self.assertEqual(self.c.get("/api/browser/runs/screen", params=bad).status_code, 404, bad)
        self.c.post("/api/browser/runs/stop", json={"id": j["id"]})
        self.assertEqual(self.wait(j["id"])["state"], "stopped")

    def test_finished_episodes_stay_listed_with_how_they_ended_and_their_steps(self):
        j = self.wait(self.start(runs=1).json()["id"])
        self.assertEqual(sorted((e["task"], e["state"], e["steps"]) for e in j["episodes"]),
                         [("miniwob.click-button", "pass", 1), ("miniwob.enter-text", "fail", 1)])
        ep = self.c.get("/api/browser/runs/episode", params={"id": j["id"], "run": 1, "task": "miniwob.enter-text"}).json()
        self.assertEqual((ep["state"], ep["reward"], len(ep["steps"])), ("fail", 0.0, 1))


class KeepTest(Base):
    """ssh is tests_agentlab/fixtures/fake_ssh.py: the machine is this computer, its home a temporary folder."""

    def setUp(self):
        super().setUp()
        self.home, self.bin = tempfile.mkdtemp(), tempfile.mkdtemp()
        fixtures = os.path.join(os.path.dirname(__file__), "fixtures")
        self.ssh = os.path.join(self.bin, "ssh")
        with open(self.ssh, "w") as f:
            f.write(f'#!/bin/sh\nexec "{sys.executable}" "{os.path.join(fixtures, "fake_ssh.py")}" "$@"\n')
        os.chmod(self.ssh, 0o700)
        env = mock.patch.dict(os.environ, {"HOME": self.home, "TRACEHARNESS_SSH": self.ssh})
        env.start()
        self.addCleanup(env.stop)
        hosts = mock.patch("traceharness.remote.api._hosts", lambda: {"aliases": ["gpu13"], "patterns": []})
        hosts.start()
        self.addCleanup(hosts.stop)
        self.lab = os.path.join(self.home, "lab there")

    def helper(self):
        """A TraceHarness helper on the machine, as a console that connected once leaves it."""
        d = os.path.join(self.home, ".traceharness-remote", "0.0.0-test", "venv", "bin")
        os.makedirs(d)
        repo = os.path.join(os.path.dirname(__file__), "..")
        with open(os.path.join(d, "python"), "w") as f:
            f.write(f'#!/bin/sh\nPYTHONPATH="{repo}" exec "{sys.executable}" "$@"\n')
        os.chmod(os.path.join(d, "python"), 0o700)

    def test_a_run_on_a_machines_model_leaves_a_copy_there_that_can_be_imported_later(self):
        j = self.wait(self.start(keep_on={"host": "gpu13", "folder": self.lab}).json()["id"])
        dest = os.path.join(self.lab, "incoming", "browser", "web_runs")
        self.assertEqual(j["kept"], {"host": "gpu13", "path": dest, "imported": False, "error": None})
        cleaned = [f for _dp, _dn, fn in os.walk(os.path.join(dest, "cleaned")) for f in fn]
        shots = [f for _dp, _dn, fn in os.walk(os.path.join(dest, "screenshots")) for f in fn]
        self.assertEqual((len(cleaned), len(shots)), (6, 6))

    def test_with_a_helper_there_the_copy_is_also_a_dataset_of_that_lab(self):
        self.helper()
        j = self.wait(self.start(keep_on={"host": "gpu13", "folder": self.lab}).json()["id"])
        self.assertTrue(j["kept"]["imported"], j["kept"])
        index = os.path.join(self.lab, "data", "runs", "web_runs", "index.jsonl")
        self.assertEqual(len(open(index).readlines()), 6)

    def test_a_machine_that_is_not_in_the_ssh_config_is_refused(self):
        self.assertEqual(self.start(keep_on={"host": "elsewhere", "folder": self.lab}).status_code, 400)

    def test_without_a_place_to_keep_it_nothing_is_copied(self):
        j = self.wait(self.start().json()["id"])
        self.assertIsNone(j["kept"])


if __name__ == "__main__":
    unittest.main()
