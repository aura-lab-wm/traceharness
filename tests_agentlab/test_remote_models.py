"""A model served on another machine (docs/REMOTE.md): jobs that name `<machine>/<model>` run against it at $0, with no
key, and record the full name."""
import json
import os
import pwd
import shlex
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
FAKE_OLLAMA = os.path.join(LAB, "tests_agentlab", "fixtures", "fake_ollama.py")

from fastapi.testclient import TestClient                  # noqa: E402

from traceharness.backend import app as A                   # noqa: E402
from traceharness.core import providers as P                # noqa: E402
from traceharness.remote import models                      # noqa: E402


class ApiModelTest(unittest.TestCase):
    def test_the_request_names_the_served_model_and_the_run_records_the_full_name(self):
        sent = {}

        def post(url, headers, payload):
            sent.update(url=url, headers=headers, payload=payload)
            return {"choices": [{"message": {"content": "done"}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 12, "completion_tokens": 3}}
        p = P.OpenAIProvider("gpu13/qwen2.5-coder:7b", api_model="qwen2.5-coder:7b", base_url="http://127.0.0.1:9/v1",
                             price=(0, 0), api_key="served")
        with mock.patch.object(P, "_post_json", post):
            r = p.chat([{"role": "user", "content": "hi"}], [])
        self.assertEqual(sent["payload"]["model"], "qwen2.5-coder:7b")
        self.assertEqual(sent["url"], "http://127.0.0.1:9/v1/chat/completions")
        self.assertEqual(p.model, "gpu13/qwen2.5-coder:7b")
        self.assertEqual(p.cost(r.input_tokens, r.output_tokens), 0.0)


class JobsTest(unittest.TestCase):
    def setUp(self):
        models.register("gpu13", "http://127.0.0.1:8899/v1", ["qwen2.5-coder:7b"])
        self.c = TestClient(A.app)
        self._key = A.SETTINGS["openrouter_key"]
        A.SETTINGS["openrouter_key"] = ""

    def tearDown(self):
        models.unregister("gpu13")
        A.SETTINGS["openrouter_key"] = self._key

    def test_a_served_model_is_known_by_its_full_name(self):
        self.assertEqual(models.served_model("gpu13/qwen2.5-coder:7b"),
                         {"base_url": "http://127.0.0.1:8899/v1", "api_model": "qwen2.5-coder:7b"})
        self.assertIsNone(models.served_model("gpu13/llama3:8b"))
        self.assertIsNone(models.served_model("openai/gpt-5.6-luna"))

    def test_a_job_on_served_models_needs_no_key(self):
        with mock.patch.object(A, "_run_job", lambda job: None):
            r = self.c.post("/api/jobs", json={"out": "served_t", "models": ["gpu13/qwen2.5-coder:7b"], "harnesses": ["baseline"],
                                               "tasks": ["t01_slugify"], "repeats": 1})
        self.assertEqual(r.status_code, 200, r.text)

    def test_a_model_no_longer_served_is_refused_with_a_sentence(self):
        models.register("gpu14", "http://127.0.0.1:8898/v1", ["qwen2.5-coder:7b"])
        models.unregister("gpu14")       # served earlier in this console, stopped since
        with mock.patch.object(A, "_run_job", lambda job: None):
            r = self.c.post("/api/jobs", json={"out": "served_t", "models": ["gpu14/qwen2.5-coder:7b"], "harnesses": ["baseline"],
                                               "tasks": ["t01_slugify"], "repeats": 1})
        self.assertEqual(r.status_code, 400)
        self.assertIn("gpu14/qwen2.5-coder:7b is no longer served: open the machine's page", r.json()["detail"])

    def test_the_run_uses_the_served_endpoint_at_no_cost_and_never_the_lab_key(self):
        A.SETTINGS["openrouter_key"] = "sk-or-lab-key"
        made = {}

        def provider(kind, model, **kw):
            made.update(kind=kind, model=model, **kw)
            raise RuntimeError("stop here")
        job = {"id": "j1", "out": "served_t", "seed": 0, "results": [], "running": [], "errors": [], "price": None}
        cell = {"model": "gpu13/qwen2.5-coder:7b"}
        with mock.patch.object(A, "make_provider", provider):
            with self.assertRaises(RuntimeError):
                A._served_provider(job, cell, temperature=0.0)
        self.assertEqual(made["base_url"], "http://127.0.0.1:8899/v1")
        self.assertEqual(made["api_model"], "qwen2.5-coder:7b")
        self.assertEqual(made["price"], (0.0, 0.0))
        self.assertNotEqual(made["api_key"], "sk-or-lab-key")

    def _stopped_before_its_runs(self) -> tuple[dict, list]:
        with mock.patch.object(A, "_run_job", lambda job: None):
            r = self.c.post("/api/jobs", json={"out": "served_t", "models": ["gpu13/qwen2.5-coder:7b"], "harnesses": ["baseline"],
                                               "tasks": ["t01_slugify"], "repeats": 2})
        job = A.JOBS[r.json()["id"]]
        models.unregister("gpu13")       # Stop, or the connection dropped, before any of its runs started
        endpoints, real = [], A.make_provider

        def spy(kind, model, **kw):
            endpoints.append(kw.get("base_url"))
            return real(kind, model, **kw)
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(A.M, "RUNS_ROOT", tmp), \
                mock.patch.object(A, "make_provider", spy):
            A._run_job(job)
        return job, endpoints

    def test_runs_of_a_model_stopped_after_the_job_started_fail_with_a_sentence(self):
        job, endpoints = self._stopped_before_its_runs()
        self.assertEqual(job["status"], "finished")
        self.assertEqual(len(job["errors"]), 2, job["errors"])
        for e in job["errors"]:
            self.assertIn("gpu13/qwen2.5-coder:7b is no longer served: open the machine's page", e)
        self.assertEqual(endpoints, [])

    def test_runs_of_a_model_stopped_after_the_job_started_never_go_to_the_lab_endpoint(self):
        A.SETTINGS["openrouter_key"] = "sk-or-lab-key"
        job, endpoints = self._stopped_before_its_runs()
        self.assertNotIn(A.SETTINGS["base_url"], endpoints)
        self.assertEqual(len(job["errors"]), 2, job["errors"])

    def test_the_model_list_offers_served_models(self):
        ids = {m["id"]: m for m in self.c.get("/api/models").json()["models"]}
        self.assertIn("gpu13/qwen2.5-coder:7b", ids)
        self.assertTrue(ids["gpu13/qwen2.5-coder:7b"]["available"])
        self.assertEqual((ids["gpu13/qwen2.5-coder:7b"]["price_in"], ids["gpu13/qwen2.5-coder:7b"]["price_out"]), (0.0, 0.0))


def _bin(folder: str, name: str, body: str) -> None:
    path = os.path.join(folder, name)
    with open(path, "w") as f:
        f.write("#!/bin/sh\n" + body + "\n")
    os.chmod(path, 0o700)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _reply(smi, ollama="/usr/bin/ollama", models_dir="/scratch/you/traceharness-models", port=41234) -> str:
    return "Welcome to the machine\n" + json.dumps({"smi": smi, "ollama": ollama, "models_dir": models_dir, "port": port})


class ParseProbeTest(unittest.TestCase):
    def test_two_gpus_are_read_with_their_free_memory(self):
        p = models.parse_probe(_reply("0, NVIDIA A100 80GB PCIe, 81920, 0, 0\n1, NVIDIA A100-PCIE-40GB, 40960, 1200, 7\n"))
        self.assertEqual(p["gpus"], [
            {"index": 0, "name": "NVIDIA A100 80GB PCIe", "total_mib": 81920, "used_mib": 0, "free_mib": 81920, "util": 0},
            {"index": 1, "name": "NVIDIA A100-PCIE-40GB", "total_mib": 40960, "used_mib": 1200, "free_mib": 39760, "util": 7}])
        self.assertTrue(p["ollama"])
        self.assertEqual((p["models_dir"], p["port"]), ("/scratch/you/traceharness-models", 41234))
        self.assertIsNone(p["no_gpu"])

    def test_no_devices_found_means_no_gpu_visible_to_the_login(self):
        p = models.parse_probe(_reply("No devices were found"))
        self.assertEqual(p["gpus"], [])
        self.assertIn("No GPU is visible to your login", p["no_gpu"])

    def test_a_machine_without_nvidia_smi_says_so(self):
        p = models.parse_probe(_reply(None))
        self.assertEqual(p["gpus"], [])
        self.assertIn("no nvidia-smi", p["no_gpu"])

    def test_no_ollama_is_false(self):
        self.assertFalse(models.parse_probe(_reply("0, NVIDIA A100 80GB PCIe, 81920, 0, 0", ollama=""))["ollama"])

    def test_a_reading_it_cannot_give_is_none(self):
        g = models.parse_probe(_reply("0, NVIDIA GeForce GTX 1080 Ti, 11264, 0, [N/A]"))["gpus"][0]
        self.assertEqual((g["total_mib"], g["util"]), (11264, None))

    def test_a_reply_with_no_json_is_an_error(self):
        with self.assertRaises(ValueError):
            models.parse_probe("bash: python3: command not found")


class ProbeScriptTest(unittest.TestCase):
    """The probe itself, run here with a stand-in nvidia-smi and ollama on the PATH."""

    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.bin = tempfile.mkdtemp()
        _bin(self.bin, "nvidia-smi", 'case "$*" in *"--query-gpu=index,name,memory.total,memory.used,utilization.gpu"*'
             '"--format=csv,noheader,nounits"*) echo "0, NVIDIA A100 80GB PCIe, 81920, 3, 0";; *) echo "bad args: $*"; exit 2;; esac')
        _bin(self.bin, "ollama", "exit 0")

    def run_probe(self, *argv):
        env = {**os.environ, "HOME": self.home, "PATH": self.bin + os.pathsep + "/usr/bin:/bin"}
        out = subprocess.run([sys.executable, "-c", models.GPU_PROBE, *argv], env=env, capture_output=True, text=True,
                             timeout=30)
        self.assertEqual(out.returncode, 0, out.stderr)
        return models.parse_probe(out.stdout)

    def test_it_reads_the_gpus_finds_ollama_and_picks_a_free_port(self):
        p = self.run_probe("/no/such/scratch")
        self.assertEqual([g["name"] for g in p["gpus"]], ["NVIDIA A100 80GB PCIe"])
        self.assertTrue(p["ollama"])
        self.assertGreater(p["port"], 1024)
        self.assertEqual(p["models_dir"], os.path.join(os.path.realpath(self.home), ".traceharness-remote", "models"))

    def test_a_scratch_folder_named_for_you_that_you_cannot_write_is_passed_over(self):
        scratch = tempfile.mkdtemp()
        mine = os.path.join(scratch, pwd.getpwuid(os.getuid()).pw_name)
        os.mkdir(mine, 0o555)
        self.addCleanup(os.chmod, mine, 0o755)
        p = self.run_probe(scratch)
        self.assertEqual(p["models_dir"], os.path.join(os.path.realpath(scratch), "traceharness-" + pwd.getpwuid(os.getuid()).pw_name))

    def test_a_scratch_others_can_write_without_the_sticky_bit_is_not_used(self):
        scratch = tempfile.mkdtemp()
        os.chmod(scratch, 0o777)
        p = self.run_probe(scratch)
        self.assertEqual(p["models_dir"], os.path.join(os.path.realpath(self.home), ".traceharness-remote", "models"))

    def test_a_scratch_folder_that_is_a_link_is_offered_as_the_folder_it_leads_to(self):
        scratch, elsewhere = tempfile.mkdtemp(), tempfile.mkdtemp()
        os.symlink(elsewhere, os.path.join(scratch, pwd.getpwuid(os.getuid()).pw_name))
        p = self.run_probe(scratch)
        self.assertEqual(p["models_dir"], os.path.join(os.path.realpath(elsewhere), "traceharness-models"))

    def test_a_scratch_it_can_write_holds_the_models(self):
        scratch = tempfile.mkdtemp()
        p = self.run_probe(scratch)
        self.assertTrue(p["models_dir"].startswith(os.path.realpath(scratch) + os.sep))
        self.assertTrue(p["models_dir"].endswith(os.sep + "traceharness-models"))


class ServeArgsTest(unittest.TestCase):
    def test_the_folder_stays_one_word_there_and_the_port_is_forwarded_here(self):
        args = models.serve_args("gpu13", 1, "/scratch/you/my models", 41234, 52000, ssh="ssh")
        self.assertEqual(args[0], "ssh")
        self.assertIn("127.0.0.1:52000:127.0.0.1:41234", args)
        self.assertEqual(args[args.index("127.0.0.1:52000:127.0.0.1:41234") - 1], "-L")
        self.assertIn("ExitOnForwardFailure=yes", args)
        self.assertIn("LogLevel=ERROR", args)
        self.assertEqual(shlex.split(args[-1]), ["python3", "-c", models.WATCH, "1", "41234", "/scratch/you/my models"])
        self.assertEqual(args[-2], "gpu13")

    def test_several_gpus_are_one_comma_list_in_order(self):
        args = models.serve_args("gpu13", [3, 2], "/scratch/you/m", 41234, 52000, ssh="ssh")
        self.assertEqual(shlex.split(args[-1])[3], "2,3")
        self.assertEqual(models.gpu_list(1), [1])
        self.assertEqual(models.gpu_list([5, 2, 5]), [2, 5])

    def test_values_that_could_break_out_are_refused(self):
        for bad in [dict(gpu="0;id"), dict(gpu=-1), dict(gpu=[]), dict(gpu=[1, "2"]), dict(gpu=[True]),
                    dict(gpu=list(range(17))), dict(remote_port=22), dict(local_port=70000),
                    dict(folder="/scratch/a\nb"), dict(folder="")]:
            kw = {"host": "gpu13", "gpu": 0, "folder": "/scratch/you/m", "remote_port": 41234, "local_port": 52000, **bad}
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                models.serve_args(**kw)


class WatchTest(unittest.TestCase):
    """WATCH run here as the machine would run it, with the stand-in Ollama as `ollama`."""

    def setUp(self):
        self.bin = tempfile.mkdtemp()
        _bin(self.bin, "ollama", f'exec "{sys.executable}" "{FAKE_OLLAMA}" "$@"')
        self.models = os.path.join(tempfile.mkdtemp(), "my models")
        self.port = _free_port()

    def start(self, *extra, ollama_bin=None):
        env = {**os.environ, "PATH": (ollama_bin or self.bin) + os.pathsep + os.environ.get("PATH", "")}
        self.p = subprocess.Popen([sys.executable, "-c", models.WATCH, "1", str(self.port), self.models, *extra],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, text=True)
        self.addCleanup(self._kill)

    def _kill(self):
        # closing its input is how WATCH is told to stop; a kill would leave the stand-in Ollama running
        try:
            self.p.stdin.close()
            self.p.wait(timeout=20)
        except (OSError, subprocess.TimeoutExpired):
            self.p.kill()
            self.p.wait()
        for f in (self.p.stdout, self.p.stderr):
            f.close()
        if os.path.exists(os.path.join(self.models, "started.json")):
            self.assertTrue(self.gone_within(self.started()["pid"], 10), "the stand-in Ollama is still running")

    def started(self) -> dict:
        with open(os.path.join(self.models, "started.json")) as f:
            return json.load(f)

    def gone_within(self, pid: int, seconds: float) -> bool:
        end = time.time() + seconds
        while time.time() < end:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return True
            time.sleep(0.1)
        return False

    def test_it_starts_ollama_on_the_one_gpu_and_says_when_it_answers(self):
        self.start()
        self.assertEqual(self.p.stdout.readline().strip(), models.READY_LINE)
        self.assertEqual(self.started()["CUDA_VISIBLE_DEVICES"], "1")
        self.assertEqual(self.started()["OLLAMA_HOST"], f"127.0.0.1:{self.port}")
        self.assertEqual(self.started()["OLLAMA_MODELS"], os.path.realpath(self.models))
        self.assertEqual(oct(os.stat(self.models).st_mode & 0o777), "0o700")
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/api/version", timeout=5) as r:
            self.assertEqual(r.status, 200)

    def test_closing_its_input_stops_ollama(self):
        self.start()
        self.p.stdout.readline()
        pid = self.started()["pid"]
        self.p.stdin.close()
        self.assertEqual(self.p.wait(timeout=20), 0)
        self.assertTrue(self.gone_within(pid, 10))

    def test_silence_stops_ollama(self):
        self.start("2")
        self.p.stdout.readline()
        pid = self.started()["pid"]
        self.assertEqual(self.p.wait(timeout=20), 0)
        self.assertTrue(self.gone_within(pid, 10))

    def test_a_heartbeat_keeps_it_running(self):
        self.start("2")
        self.p.stdout.readline()
        for _ in range(4):
            self.p.stdin.write("\n")
            self.p.stdin.flush()
            time.sleep(1)
        self.assertIsNone(self.p.poll())

    def test_a_models_folder_others_could_change_is_refused_and_nothing_starts(self):
        shared = tempfile.mkdtemp()
        os.chmod(shared, 0o777)
        self.models = os.path.join(shared, "models")
        self.start()
        self.assertEqual(self.p.wait(timeout=20), 1)
        self.assertIn("other users can change", self.p.stderr.read())
        self.assertFalse(os.path.exists(os.path.join(self.models, "started.json")))

    def test_a_models_folder_it_cannot_make_is_a_sentence_not_a_traceback(self):
        locked = tempfile.mkdtemp()
        os.chmod(locked, 0o555)
        self.addCleanup(os.chmod, locked, 0o755)
        self.models = os.path.join(locked, "models")
        self.start()
        self.assertEqual(self.p.wait(timeout=20), 1)
        said = self.p.stderr.read()
        self.assertIn("Cannot make the models folder", said)
        self.assertNotIn("Traceback", said)

    def test_a_link_through_a_folder_others_could_change_is_followed_once_and_never_used_again(self):
        theirs, mine = tempfile.mkdtemp(), tempfile.mkdtemp()
        os.chmod(theirs, 0o777)                     # whoever controls it can repoint a link in it at any time
        os.symlink(mine, os.path.join(theirs, "lnk"))
        self.models = os.path.join(theirs, "lnk", "models")
        self.start()
        self.assertEqual(self.p.stdout.readline().strip(), models.READY_LINE)
        self.assertEqual(self.started()["OLLAMA_MODELS"], os.path.join(os.path.realpath(mine), "models"))

    def test_folders_it_makes_are_private_whatever_the_umask(self):
        self.models = os.path.join(tempfile.mkdtemp(), "new", "models")
        env = {**os.environ, "PATH": self.bin + os.pathsep + os.environ.get("PATH", "")}
        self.p = subprocess.Popen([sys.executable, "-c", models.WATCH, "1", str(self.port), self.models],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, text=True,
                                  preexec_fn=lambda: os.umask(0o002))
        self.addCleanup(self._kill)
        self.assertEqual(self.p.stdout.readline().strip(), models.READY_LINE, self.p.stderr.read() if self.p.poll() else "")
        self.assertEqual(oct(os.stat(os.path.dirname(self.models)).st_mode & 0o777), "0o700")
        self.assertEqual(oct(os.stat(os.path.join(self.models, "ollama.log")).st_mode & 0o777), "0o600")

    def test_the_gpu_is_counted_as_nvidia_smi_counts_it(self):
        self.start()
        self.p.stdout.readline()
        self.assertEqual(self.started()["CUDA_DEVICE_ORDER"], "PCI_BUS_ID")

    def test_an_ollama_that_cannot_start_reports_why(self):
        broken = tempfile.mkdtemp()
        _bin(broken, "ollama", 'echo "Error: listen tcp 127.0.0.1:1: bind: address already in use" >&2; exit 1')
        self.start(ollama_bin=broken)
        self.assertEqual(self.p.wait(timeout=30), 1)
        self.assertIn("address already in use", self.p.stderr.read())


if __name__ == "__main__":
    unittest.main()
