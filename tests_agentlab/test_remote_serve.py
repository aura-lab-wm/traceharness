"""Serving a model on another machine (docs/REMOTE.md), end to end through the stand-in ssh: the machine's GPUs are a
stand-in nvidia-smi, its Ollama is tests_agentlab/fixtures/fake_ollama.py, and both run here."""
import json
import os
import signal
import sys
import tempfile
import time
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi.testclient import TestClient                  # noqa: E402

from traceharness.backend import app as A                   # noqa: E402
from traceharness.remote import api, models, serve          # noqa: E402

FIXTURES = os.path.join(LAB, "tests_agentlab", "fixtures")
TWO_GPUS = "0, NVIDIA A100 80GB PCIe, 81920, 3, 0\n1, NVIDIA A100-PCIE-40GB, 40960, 0, 0"


def _bin(folder: str, name: str, body: str) -> None:
    path = os.path.join(folder, name)
    with open(path, "w") as f:
        f.write("#!/bin/sh\n" + body + "\n")
    os.chmod(path, 0o700)


def gone_within(pid: int, seconds: float) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        time.sleep(0.1)
    return False


class Base(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.bin = tempfile.mkdtemp()
        _bin(self.bin, "python3", f'exec "{sys.executable}" "$@"')
        _bin(self.bin, "ollama", f'exec "{sys.executable}" "{os.path.join(FIXTURES, "fake_ollama.py")}" "$@"')
        _bin(self.bin, "ssh", f'exec "{sys.executable}" "{os.path.join(FIXTURES, "fake_ssh.py")}" "$@"')
        self.ssh = os.path.join(self.bin, "ssh")
        self.gpus(TWO_GPUS)
        env = mock.patch.dict(os.environ, {"HOME": self.home, "PATH": self.bin + os.pathsep + os.environ["PATH"]})
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(serve.stop_all)
        self.models_dir = os.path.join(os.path.realpath(self.home), ".traceharness-remote", "models")

    def gpus(self, text: str, code: int = 0) -> None:
        _bin(self.bin, "nvidia-smi", f"cat <<'EOF'\n{text}\nEOF\nexit {code}")

    def wait(self, check, seconds: float = 60):
        end = time.time() + seconds
        while time.time() < end:
            if check():
                return True
            time.sleep(0.1)
        self.fail("timed out")

    def served(self, gpu: int = 1) -> serve.Served:
        s = serve.serve("gpu13", gpu, ssh=self.ssh)
        self.wait(lambda: s.state in ("ready", "failed"))
        self.assertEqual(s.state, "ready", s.error)
        return s

    def started(self) -> dict:
        with open(os.path.join(self.models_dir, "started.json")) as f:
            return json.load(f)

    def pulled(self, s: serve.Served, name: str) -> dict:
        s.pull(name)
        self.wait(lambda: s.as_dict()["pulls"][name]["state"] != "pulling")
        return s.as_dict()["pulls"][name]


class ServeTest(Base):
    def test_it_starts_ollama_on_that_gpu_and_lists_the_models_already_there(self):
        os.makedirs(self.models_dir)
        with open(os.path.join(self.models_dir, "pulled.txt"), "w") as f:
            f.write("llama3:8b\n")
        s = self.served(gpu=1)
        d = s.as_dict()
        self.assertEqual([x["state"] for x in d["steps"]], ["done", "done", "done"])
        self.assertEqual(d["gpu"]["name"], "NVIDIA A100-PCIE-40GB")
        self.assertEqual(d["folder"], self.models_dir)
        self.assertEqual([m["name"] for m in d["models"]], ["llama3:8b"])
        self.assertEqual(self.started()["CUDA_VISIBLE_DEVICES"], "1")
        # a model already in the folder is listed, not loaded onto the GPU to test it: only one you ask for is
        time.sleep(1)
        self.assertEqual(s.as_dict()["models"][0]["tools"], "not checked")
        self.assertFalse(os.path.exists(os.path.join(self.models_dir, "chats.txt")))
        self.assertIsNone(models.served_model("gpu13/llama3:8b"))
        self.pulled(s, "llama3:8b")
        self.assertEqual(models.served_model("gpu13/llama3:8b"), {"base_url": s.url + "/v1", "api_model": "llama3:8b"})
        self.assertEqual(s.as_dict()["models"][0]["tools"], "ok")

    def test_a_check_that_failed_once_is_tried_again(self):
        s = self.served()
        self.pulled(s, "qwen2.5-coder:7b")
        s.tools["qwen2.5-coder:7b"] = "qwen2.5-coder:7b did not answer a test call: timed out"
        s._check("qwen2.5-coder:7b")
        self.assertEqual(s.tools["qwen2.5-coder:7b"], "ok")

    def test_ollama_starts_with_a_32k_context_and_one_request(self):
        self.served()
        started = self.started()
        self.assertEqual((started["OLLAMA_CONTEXT_LENGTH"], started["OLLAMA_NUM_PARALLEL"]), ("32768", "1"))

    def test_a_model_that_cannot_call_tools_is_not_offered(self):
        s = self.served()
        self.assertEqual(self.pulled(s, "acme-notools:7b")["state"], "done")
        tools = {m["name"]: m["tools"] for m in s.as_dict()["models"]}
        self.assertIn("cannot call tools", tools["acme-notools:7b"])
        self.assertIsNone(models.served_model("gpu13/acme-notools:7b"))
        self.pulled(s, "qwen2.5-coder:7b")
        self.assertIsNotNone(models.served_model("gpu13/qwen2.5-coder:7b"))

    def test_a_download_shows_its_progress_then_the_model_runs_here_at_no_cost(self):
        s = self.served()
        p = self.pulled(s, "qwen2.5-coder:7b")
        self.assertEqual((p["state"], p["completed"], p["total"]), ("done", 100, 100))
        ids = [m["id"] for m in TestClient(A.app).get("/api/models").json()["models"]]
        self.assertIn("gpu13/qwen2.5-coder:7b", ids)
        job = {"id": "j1", "out": "served_t", "seed": 0, "results": [], "running": [], "errors": [], "price": None}
        provider = A._served_provider(job, {"model": "gpu13/qwen2.5-coder:7b"}, temperature=0.0)
        r = provider.chat([{"role": "user", "content": "hi"}], [])
        self.assertEqual((r.input_tokens, r.output_tokens), (20, 2))
        self.assertEqual(provider.cost(r.input_tokens, r.output_tokens), 0.0)

    def test_a_download_says_done_only_once_its_model_is_listed(self):
        s = self.served()
        reread = serve.Served.refresh

        def slowly(this):
            time.sleep(0.5)
            reread(this)
        with mock.patch.object(serve.Served, "refresh", slowly):
            p = self.pulled(s, "qwen2.5-coder:7b")
            self.assertEqual(p["state"], "done")
            self.assertIn("qwen2.5-coder:7b", [m["name"] for m in s.as_dict()["models"]])

    def test_a_name_ollama_does_not_have_reports_ollamas_error(self):
        p = self.pulled(self.served(), "missing-model:1b")
        self.assertEqual(p["state"], "failed")
        self.assertIn("file does not exist", p["error"])

    def test_a_hugging_face_size_with_a_file_missing_there_says_to_try_another_size(self):
        # the Hub's listing for some sizes names a file the Hub does not serve; Ollama only says "file does not exist"
        p = self.pulled(self.served(), "hf.co/acme/missing-model-GGUF:Q4_K_M")
        self.assertEqual(p["state"], "failed")
        self.assertIn("file does not exist", p["error"])
        self.assertIn("another size", p["error"])
        p = self.pulled(self.served(), "missing-model:1b")
        self.assertNotIn("another size", p["error"])        # an Ollama name has no sizes to try

    def test_text_that_is_not_a_model_name_is_refused(self):
        s = self.served()
        for bad in ("", "../etc/passwd", "a b", "x" * 300, "qwen:7b\n"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                s.pull(bad)

    def test_several_gpus_serve_as_one_ollama_that_sees_them_all(self):
        s = self.served(gpu=[1, 0])
        d = s.as_dict()
        self.assertEqual(self.started()["CUDA_VISIBLE_DEVICES"], "0,1")
        self.assertEqual([g["index"] for g in d["gpus"]], [0, 1])
        self.assertEqual(d["gpu"]["index"], 0)
        self.assertIs(serve.serve("gpu13", [0, 1], ssh=self.ssh), s)
        with self.assertRaises(ValueError) as e:
            serve.serve("gpu13", 1, ssh=self.ssh)
        self.assertIn("already serving models on GPUs 0 and 1", str(e.exception))

    def test_serving_the_same_gpu_again_reuses_it(self):
        s = self.served(gpu=1)
        self.assertIs(serve.serve("gpu13", 1, ssh=self.ssh), s)

    def test_another_gpu_of_a_machine_already_serving_is_refused_with_a_sentence(self):
        self.served(gpu=1)
        with self.assertRaises(ValueError) as e:
            serve.serve("gpu13", 0, ssh=self.ssh)
        self.assertIn("already serving models on GPU 1", str(e.exception))

    def test_stop_leaves_no_ollama_running_and_its_models_are_refused(self):
        s = self.served()
        self.pulled(s, "qwen2.5-coder:7b")
        pid = self.started()["pid"]
        s.stop()
        self.assertTrue(gone_within(pid, 15))
        self.assertIsNone(models.served_model("gpu13/qwen2.5-coder:7b"))
        self.assertTrue(models.stopped("gpu13/qwen2.5-coder:7b"))
        self.assertEqual(serve.live(), [])

    def test_a_dropped_connection_stops_ollama_and_takes_its_models_away(self):
        s = self.served()
        self.pulled(s, "qwen2.5-coder:7b")
        pid = self.started()["pid"]
        os.kill(s.proc.pid, signal.SIGKILL)
        self.wait(lambda: s.state == "dropped", 20)
        self.assertIn("dropped", s.error)
        self.assertTrue(gone_within(pid, 15))
        self.assertIsNone(models.served_model("gpu13/qwen2.5-coder:7b"))
        job = {"id": "j1", "out": "served_t", "seed": 0, "results": [], "running": [], "errors": [], "price": None}
        with self.assertRaisesRegex(ValueError, "open the machine's page and serve it again"):
            A._served_provider(job, {"model": "gpu13/qwen2.5-coder:7b"}, temperature=0.0)
        # the page still hears about it, with the reason, until it is served again or dismissed
        self.assertEqual(serve.live(), [])
        self.assertEqual([(x["id"], x["state"]) for x in serve.shown()], [(s.id, "dropped")])
        again = self.served()
        self.assertEqual([x["id"] for x in serve.shown()], [again.id])


class RefusedTest(Base):
    def failed(self, gpu: int = 0) -> serve.Served:
        s = serve.serve("gpu13", gpu, ssh=self.ssh)
        self.wait(lambda: s.state in ("ready", "failed"))
        self.assertEqual(s.state, "failed")
        self.assertFalse(os.path.exists(os.path.join(self.models_dir, "started.json")))
        return s

    def test_a_machine_with_no_gpu_visible_says_so_and_starts_nothing(self):
        self.gpus("No devices were found", code=6)
        self.assertIn("No GPU is visible to your login", self.failed().error)

    def test_a_machine_without_ollama_says_so(self):
        os.remove(os.path.join(self.bin, "ollama"))
        self.assertIn("Ollama is not installed on gpu13", self.failed().error)

    def test_a_gpu_the_machine_does_not_have_is_named(self):
        self.assertIn("gpu13 has no GPU 5", self.failed(gpu=5).error)


class SizeTest(unittest.TestCase):
    def test_the_download_size_is_the_sum_of_the_layers(self):
        asked = []

        def fetch(url):
            asked.append(url)
            return {"config": {"size": 7}, "layers": [{"size": 100}, {"size": 4000}]}
        self.assertEqual(serve.registry_size("qwen2.5-coder:7b", fetch=fetch), 4100)
        self.assertEqual(serve.registry_size("someone/tool", fetch=fetch), 4100)
        self.assertEqual(asked, ["https://registry.ollama.ai/v2/library/qwen2.5-coder/manifests/7b",
                                 "https://registry.ollama.ai/v2/someone/tool/manifests/latest"])

    def test_a_model_the_registry_does_not_know_has_no_size(self):
        def fetch(url):
            raise OSError("HTTP Error 404")
        self.assertIsNone(serve.registry_size("no-such-model:1b", fetch=fetch))
        self.assertIsNone(serve.registry_size("../x", fetch=fetch))

    def test_a_name_longer_than_a_download_allows_is_not_looked_up(self):
        asked = []
        self.assertIsNone(serve.registry_size("x" * 300, fetch=lambda url: asked.append(url) or {"layers": [{"size": 1}]}))
        self.assertEqual(asked, [])


class RoutesTest(Base):
    def setUp(self):
        super().setUp()
        for name, value in (("_hosts", lambda: {"aliases": ["gpu13"], "patterns": []}), ("_ssh", lambda: self.ssh)):
            p = mock.patch.object(api, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.c = TestClient(A.app)

    def test_the_gpus_of_a_machine_in_the_ssh_config(self):
        r = self.c.post("/api/remote/gpus", json={"host": "gpu13"}).json()
        self.assertEqual([g["index"] for g in r["gpus"]], [0, 1])
        self.assertTrue(r["ollama"])
        self.assertEqual(self.c.post("/api/remote/gpus", json={"host": "elsewhere"}).status_code, 400)

    def test_a_get_cannot_start_a_login_to_a_machine(self):
        # the cross-site guard covers writes only, so a page elsewhere could send a GET (an <img> is enough)
        asked = []
        with mock.patch.object(serve, "probe", lambda host, ssh: asked.append(host) or {}):
            r = self.c.get("/api/remote/gpus", params={"host": "gpu13"})
        self.assertEqual(asked, [])
        self.assertEqual(r.status_code, 404)
        self.assertIn("application/json", r.headers.get("content-type", ""))

    def test_serve_list_download_size_and_stop(self):
        s = self.c.post("/api/remote/serve", json={"host": "gpu13", "gpu": 1}).json()
        self.wait(lambda: self.c.get("/api/remote/served", params={"id": s["id"]}).json()["state"] == "ready")
        self.assertEqual([x["id"] for x in self.c.get("/api/remote/served").json()["served"]], [s["id"]])
        r = self.c.post("/api/remote/served/pull", json={"id": s["id"], "name": "qwen2.5-coder:7b"})
        self.assertEqual(r.json()["state"], "pulling")
        self.assertEqual(self.c.post("/api/remote/served/pull", json={"id": s["id"], "name": "a b"}).status_code, 400)
        with mock.patch.object(serve, "registry_size", lambda name: 4_700_000_000):
            size = self.c.get("/api/remote/served/size", params={"id": s["id"], "name": "qwen2.5-coder:7b"}).json()
        self.assertEqual(size, {"name": "qwen2.5-coder:7b", "bytes": 4_700_000_000, "fits": True, "estimate": True})
        self.assertEqual(self.c.post("/api/remote/served/stop", json={"id": s["id"]}).json(), {"stopped": True})
        self.assertEqual(self.c.get("/api/remote/served").json()["served"], [])

    def test_two_gpus_are_served_together_and_a_download_fits_their_room_together(self):
        s = self.c.post("/api/remote/serve", json={"host": "gpu13", "gpu": [0, 1]}).json()
        self.wait(lambda: self.c.get("/api/remote/served", params={"id": s["id"]}).json()["state"] == "ready")
        self.assertEqual([g["index"] for g in self.c.get("/api/remote/served", params={"id": s["id"]}).json()["gpus"]], [0, 1])
        # 90 GB with room for its context is more than either card has free (80 and 40 GB), not the two together
        with mock.patch.object(serve, "registry_size", lambda name: 90_000_000_000):
            size = self.c.get("/api/remote/served/size", params={"id": s["id"], "name": "qwen2.5-coder:7b"}).json()
        self.assertTrue(size["fits"])
        self.assertEqual(self.c.post("/api/remote/serve", json={"host": "gpu13", "gpu": []}).status_code, 422)

    def test_a_second_gpu_on_a_serving_machine_is_a_conflict(self):
        s = self.c.post("/api/remote/serve", json={"host": "gpu13", "gpu": 1}).json()
        self.wait(lambda: self.c.get("/api/remote/served", params={"id": s["id"]}).json()["state"] == "ready")
        r = self.c.post("/api/remote/serve", json={"host": "gpu13", "gpu": 0})
        self.assertEqual(r.status_code, 409)
        self.assertIn("already serving", r.json()["detail"])


if __name__ == "__main__":
    unittest.main()


FAKE_LLAMA = os.path.join(LAB, "tests_agentlab", "fixtures", "fake_llama_server.py")


class HereTest(unittest.TestCase):
    """This computer serves a pick with llama.cpp: no ssh, no Ollama."""

    def setUp(self):
        self.bin = tempfile.mkdtemp()
        self.exe = _bin(self.bin, "llama-server", f'exec "{sys.executable}" "{FAKE_LLAMA}" "$@"') or \
            os.path.join(self.bin, "llama-server")
        self.args = os.path.join(self.bin, "args.json")
        os.environ["FAKE_LLAMA_ARGS"] = self.args
        self.addCleanup(os.environ.pop, "FAKE_LLAMA_ARGS", None)
        self.addCleanup(serve.stop_all)

    def ready(self, s):
        deadline = time.time() + 30
        while time.time() < deadline and s.state not in ("ready", "failed"):
            time.sleep(0.1)
        return s.as_dict()

    def test_this_computer_serves_a_gguf_pick_with_llama_cpp(self):
        d = self.ready(serve.serve_here("acme/coder-7b-instruct-GGUF", "Q4_K_M", exe=self.exe))
        self.assertEqual(d["state"], "ready", d)
        with open(self.args) as f:
            args = json.load(f)["args"]
        for a in ("--jinja", "-c", "32768", "--parallel", "1", "-hf", "acme/coder-7b-instruct-GGUF:Q4_K_M"):
            self.assertIn(a, args)
        self.assertEqual([m["name"] for m in d["models"]], ["coder-7b-instruct:Q4_K_M"])
        self.assertIsNotNone(models.served_model("here/coder-7b-instruct:Q4_K_M"))
        self.assertIn(d["id"], [x["id"] for x in serve.live()])

    def test_stop_all_ends_llama_server(self):
        s = serve.serve_here("acme/coder-7b-instruct-GGUF", "Q4_K_M", exe=self.exe)
        self.assertEqual(self.ready(s)["state"], "ready")
        with open(self.args) as f:
            pid = json.load(f)["pid"]
        serve.stop_all()
        self.assertTrue(gone_within(pid, 15))
        self.assertEqual(models.served_ids(), [])

    def test_a_model_that_cannot_call_tools_fails_with_the_reason(self):
        d = self.ready(serve.serve_here("acme/notools-GGUF", "Q4_K_M", exe=self.exe))
        self.assertEqual(d["state"], "failed")
        self.assertIn("--jinja", d["error"])
        self.assertEqual([(x["state"], "--jinja" in x["error"]) for x in serve.shown()], [("failed", True)])
        r = TestClient(A.app).get("/api/remote/served").json()["served"]
        self.assertEqual([x["state"] for x in r], ["failed"])

    def test_a_name_that_is_not_a_hugging_face_repo_is_refused(self):
        with self.assertRaises(ValueError):
            serve.serve_here("../etc", "Q4_K_M", exe=self.exe)
        with self.assertRaises(ValueError):
            serve.serve_here("acme/coder-GGUF", "Q4 K", exe=self.exe)

    def test_a_second_model_here_is_refused(self):
        self.ready(serve.serve_here("acme/coder-7b-instruct-GGUF", "Q4_K_M", exe=self.exe))
        with self.assertRaisesRegex(ValueError, "Stop the model served on this computer first"):
            serve.serve_here("acme/coder-14b-instruct-GGUF", "Q4_K_M", exe=self.exe)

    def test_the_route_refuses_a_bad_name_with_the_sentence(self):
        r = TestClient(A.app).post("/api/remote/serve-here", json={"gguf": "../x", "quant": "Q4"},
                                   headers={"Origin": "http://testserver"})
        self.assertEqual(r.status_code, 409)
        self.assertIn("Hugging Face GGUF repository", r.text)

