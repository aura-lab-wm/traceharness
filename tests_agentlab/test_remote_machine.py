"""A machine's page (docs/REMOTE.md): the probe that reads its GPUs, chip and jobs, run here with stand-in tools on the
PATH, and the routes in front of it."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.remote import machine  # noqa: E402


def _bin(folder: str, name: str, body: str, shell: str = "/bin/sh") -> str:
    path = os.path.join(folder, name)
    with open(path, "w") as f:
        f.write(f"#!{shell}\n{body}\n")
    os.chmod(path, 0o700)
    return path


class Base(unittest.TestCase):
    def setUp(self):
        self.bin = tempfile.mkdtemp()
        self.kids = []

    def tearDown(self):
        for p in self.kids:
            if p.poll() is None:
                p.kill()
                p.wait()

    def server_job(self, port=8123):
        """A process of ours that looks like llama.cpp's server to the probe."""
        stub = _bin(self.bin, "llama-server", "import time\ntime.sleep(120)", shell=sys.executable)
        p = subprocess.Popen([sys.executable, stub, "--port", str(port), "-m", "acme-coder-7b.gguf"])
        self.kids.append(p)
        time.sleep(0.3)
        return p

    def smi(self, gpus: str, apps: str = "") -> None:
        _bin(self.bin, "nvidia-smi", 'case "$*" in\n'
             f'*"--query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu"*) printf "%s\\n" "{gpus}";;\n'
             f'*"--query-compute-apps=gpu_uuid,pid,used_memory"*) printf "%s\\n" "{apps}";;\n'
             '*) echo "bad args: $*"; exit 2;;\nesac')

    def probe(self, *argv) -> dict:
        # only the stand-ins and ps: a real nvidia-smi or Ollama on the machine running the tests must not answer
        tools = tempfile.mkdtemp()
        os.symlink(shutil.which("ps"), os.path.join(tools, "ps"))
        env = {**os.environ, "PATH": self.bin + os.pathsep + tools}
        out = subprocess.run([sys.executable, "-c", machine.MACHINE_PROBE, *argv], env=env, capture_output=True,
                             text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return machine.parse_machine(out.stdout)


class ProbeTest(Base):
    def test_two_gpus_with_one_job_of_mine_and_one_of_another_user(self):
        me = self.server_job()
        self.smi("0, GPU-aaa, NVIDIA A100-PCIE-40GB, 40960, 38237, 96\n1, GPU-bbb, NVIDIA A100 80GB PCIe, 81920, 1000, 3",
                 f"GPU-aaa, {me.pid}, 20000\nGPU-aaa, 1, 18000")
        m = self.probe()
        self.assertEqual(m["kind"], "nvidia")
        g0, g1 = m["gpus"]
        self.assertEqual((g0["index"], g0["name"], g0["total_mib"], g0["used_mib"], g0["free_mib"], g0["util"]),
                         (0, "NVIDIA A100-PCIE-40GB", 40960, 38237, 2723, 96))
        self.assertEqual(g1["jobs"], [])
        mine, other = sorted(g0["jobs"], key=lambda j: not j["mine"])
        self.assertTrue(mine["mine"])
        self.assertEqual((mine["pid"], mine["mib"]), (me.pid, 20000))
        self.assertEqual(mine["server"], {"engine": "llama.cpp", "port": 8123})
        self.assertIn("llama-server", mine["cmd"])
        self.assertTrue(mine["started"])
        self.assertGreaterEqual(mine["seconds"], 0)
        self.assertEqual((other["mine"], other["cmd"], other["server"], other["started"]), (False, None, None, None))
        self.assertNotIn("root", json.dumps(m))

    def test_no_nvidia_smi_on_a_mac_reports_the_chip(self):
        _bin(self.bin, "sysctl", 'case "$*" in *hw.memsize*) echo 19327352832;; *brand_string*) echo "Apple M9";; esac')
        _bin(self.bin, "vm_stat", 'echo "Mach Virtual Memory Statistics: (page size of 16384 bytes)"\n'
             'echo "Pages free:                               100000."\necho "Pages inactive:                           50000."')
        m = self.probe("Darwin", "arm64")
        self.assertEqual(m["kind"], "apple")
        self.assertEqual((m["apple"]["chip"], m["apple"]["total_mib"], m["apple"]["free_mib"]), ("Apple M9", 18432, 2343))
        self.assertEqual(m["gpus"][0]["name"], "Apple M9")

    def test_an_own_server_on_a_mac_can_be_used(self):
        me = self.server_job(port=8124)
        _bin(self.bin, "sysctl", 'case "$*" in *hw.memsize*) echo 19327352832;; *brand_string*) echo "Apple M9";; esac')
        _bin(self.bin, "vm_stat", 'echo "Pages free: 10."')
        jobs = self.probe("Darwin", "arm64")["gpus"][0]["jobs"]
        self.assertIn({"engine": "llama.cpp", "port": 8124}, [j["server"] for j in jobs if j["pid"] == me.pid])
        # the probe's own text names the servers it looks for; it is not a job
        self.assertNotIn("vllm", [j["server"]["engine"] for j in jobs])

    def test_a_gpu_process_whose_parent_is_the_server_can_be_used(self):
        # Ollama's and vLLM's GPU memory is held by a child of the server; the server is its parent
        pidfile = os.path.join(self.bin, "runner.pid")
        stub = _bin(self.bin, "ollama", "import os, subprocess, sys, time\n"
                    "if sys.argv[1] == 'serve':\n"
                    "    c = subprocess.Popen([sys.executable, sys.argv[0], 'runner', '--port', '5555'])\n"
                    f"    open({pidfile!r}, 'w').write(str(c.pid))\n"
                    "time.sleep(120)", shell=sys.executable)
        p = subprocess.Popen([sys.executable, stub, "serve"], env={**os.environ, "OLLAMA_HOST": "127.0.0.1:11999"})
        self.kids.append(p)
        deadline = time.time() + 10
        while time.time() < deadline and not (os.path.exists(pidfile) and open(pidfile).read()):
            time.sleep(0.1)
        runner = int(open(pidfile).read())
        self.addCleanup(lambda: subprocess.run(["kill", "-9", str(runner)], stderr=subprocess.DEVNULL))
        time.sleep(0.3)
        self.smi("0, GPU-aaa, NVIDIA A100 80GB PCIe, 81920, 9000, 3", f"GPU-aaa, {runner}, 9000")
        j = self.probe()["gpus"][0]["jobs"][0]
        self.assertEqual(j["pid"], runner)
        self.assertEqual(j["server"], {"engine": "ollama", "port": 11999 if os.path.isdir("/proc/self") else 11434})

    def test_no_gpu_reports_cpu_and_ram(self):
        m = self.probe("Linux", "x86_64")
        self.assertEqual((m["kind"], m["gpus"]), ("cpu", []))
        self.assertGreater(m["cpu"]["cores"], 0)

    def test_the_engines_it_has_are_named(self):
        _bin(self.bin, "ollama", "exit 0")
        self.assertEqual(self.probe("Linux", "x86_64")["engines"], {"ollama": True, "llama_server": False})


class StopTest(Base):
    def listed(self, p) -> dict:
        """The job as the page shows it: through the probe, with a stand-in nvidia-smi naming its pid."""
        self.smi("0, GPU-aaa, NVIDIA A100 80GB PCIe, 81920, 1000, 3", f"GPU-aaa, {p.pid}, 1000")
        return next(j for j in self.probe()["gpus"][0]["jobs"] if j["pid"] == p.pid)

    def stubborn(self):
        p = subprocess.Popen([sys.executable, "-c", "import signal, time\n"
                              "signal.signal(signal.SIGTERM, signal.SIG_IGN)\ntime.sleep(120)"])
        self.kids.append(p)
        time.sleep(0.3)
        return p

    def test_it_stops_my_job_with_term_then_kill(self):
        p = self.stubborn()
        j = self.listed(p)
        self.assertEqual(machine.stop_job("here", p.pid, j["started"], j["cmd"], grace=1), {"stopped": True})
        self.assertEqual(p.wait(timeout=10), -9)

    def test_a_job_that_changed_is_refused(self):
        p = self.stubborn()
        j = self.listed(p)
        r = machine.stop_job("here", p.pid, "another start time", j["cmd"], grace=1)
        self.assertEqual(r, {"error": "That job has already ended or changed; refresh the page."})
        self.assertIsNone(p.poll())

    def test_another_users_job_is_refused(self):
        r = machine.stop_job("here", 1, "whatever", "init", grace=1)
        self.assertEqual(r, {"error": "That job has already ended or changed; refresh the page."})


FAKE_SSH = os.path.join(LAB, "tests_agentlab", "fixtures", "fake_ssh.py")
FAKE_OLLAMA = os.path.join(LAB, "tests_agentlab", "fixtures", "fake_ollama.py")


class UseCases:
    """Use it: a job of yours already serves a model; runs use it, nothing is stopped. HOST is the machine."""
    HOST = "rocco"

    def setUp(self):
        super().setUp()
        from traceharness.remote import models
        self.models = models
        self.ssh = _bin(self.bin, "ssh", f'exec "{sys.executable}" "{FAKE_SSH}" "$@"')
        self.addCleanup(machine.stop_forwards)
        self.addCleanup(lambda: models.unregister(self.HOST))

    def ollama_job(self, *names):
        store = tempfile.mkdtemp()
        with open(os.path.join(store, "pulled.txt"), "w") as f:
            f.write("\n".join(names) + "\n")
        import socket
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        self.store = store
        p = subprocess.Popen([sys.executable, FAKE_OLLAMA, "serve"],
                             env={**os.environ, "OLLAMA_HOST": f"127.0.0.1:{port}", "OLLAMA_MODELS": store})
        self.kids.append(p)
        deadline = time.time() + 10
        while time.time() < deadline:
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                time.sleep(0.1)
        return p, port

    def test_use_registers_the_served_model_without_stopping_anything(self):
        job, port = self.ollama_job("acme-coder")
        f = machine.use(self.HOST, job.pid, port, ssh=self.ssh)
        self.assertEqual(f["state"], "ready", f)
        self.assertEqual(self.models.served_ids(), [f"{self.HOST}/acme-coder"])
        machine.stop_forward(f["id"])
        self.assertEqual(self.models.served_ids(), [])
        self.assertIsNone(job.poll())

    def test_a_model_listed_by_its_file_path_runs_under_its_file_name(self):
        job, port = self.ollama_job("/data/models/acme-coder-7b-Q4_K_M.gguf")
        f = machine.use(self.HOST, job.pid, port, ssh=self.ssh)
        self.assertEqual(f["models"], ["acme-coder-7b-Q4_K_M"])
        self.assertEqual(self.models.served_model(f"{self.HOST}/acme-coder-7b-Q4_K_M")["api_model"],
                         "/data/models/acme-coder-7b-Q4_K_M.gguf")

    def test_a_server_that_refuses_tools_is_not_registered(self):
        job, port = self.ollama_job("acme-notools")
        f = machine.use(self.HOST, job.pid, port, ssh=self.ssh)
        self.assertEqual(f["state"], "failed")
        self.assertIn("cannot call tools", f["error"])
        self.assertEqual(self.models.served_ids(), [])

    def test_the_routes_use_list_and_unuse(self):
        from fastapi.testclient import TestClient
        from traceharness.backend import app as A
        from traceharness.remote import api
        job, port = self.ollama_job("acme-coder")
        c, h = TestClient(A.app), {"Origin": "http://testserver"}
        with mock.patch.object(api, "_hosts", return_value={"aliases": ["rocco"], "patterns": []}), \
                mock.patch.object(api, "_ssh", return_value=self.ssh):
            f = c.post("/api/remote/machine/use", json={"host": self.HOST, "pid": job.pid, "port": port}, headers=h).json()
            self.assertEqual([u["id"] for u in c.get("/api/remote/machine/used").json()["used"]], [f["id"]])
            self.assertEqual(c.post("/api/remote/machine/unuse", json={"id": f["id"]}, headers=h).json(), {"stopped": True})
        self.assertEqual(self.models.served_ids(), [])

    def test_the_tunnel_closes_when_the_server_stops(self):
        job, port = self.ollama_job("acme-coder")
        f = machine.use(self.HOST, job.pid, port, ssh=self.ssh)
        self.assertEqual(f["state"], "ready", f)
        job.kill()
        job.wait()
        deadline = time.time() + 20
        while time.time() < deadline and self.models.served_ids():
            time.sleep(0.2)
        self.assertEqual(self.models.served_ids(), [])
        self.assertEqual(machine._FORWARDS[f["id"]].state, "dropped")
        # the page still hears about it until it is used again or dismissed
        self.assertEqual([(x["id"], x["state"]) for x in machine.forwards()], [(f["id"], "dropped")])
        job2, port2 = self.ollama_job("acme-coder")
        again = machine.use(self.HOST, job2.pid, port2, ssh=self.ssh)
        self.assertEqual([x["id"] for x in machine.forwards()], [again["id"]])

    def test_serve_is_refused_while_a_jobs_model_is_used(self):
        from traceharness.remote import serve
        job, port = self.ollama_job("acme-coder")
        self.assertEqual(machine.use(self.HOST, job.pid, port, ssh=self.ssh)["state"], "ready")
        with self.assertRaisesRegex(ValueError, "Stop using the model"):
            if self.HOST == "here":
                serve.serve_here("acme/coder-GGUF", "Q4_K_M", exe="/usr/bin/true")
            else:
                serve.serve(self.HOST, 0, ssh=self.ssh)

    def test_only_the_model_ollama_has_loaded_is_tested_and_used(self):
        job, port = self.ollama_job("acme-coder", "acme-big")
        with open(os.path.join(self.store, "loaded.txt"), "w") as f:
            f.write("acme-big\n")
        f = machine.use(self.HOST, job.pid, port, ssh=self.ssh)
        self.assertEqual((f["state"], f["models"]), ("ready", ["acme-big"]))
        with open(os.path.join(self.store, "chats.txt")) as f:
            self.assertEqual(f.read().split(), ["acme-big"])

    def test_an_ollama_with_nothing_loaded_says_so(self):
        job, port = self.ollama_job("acme-coder")
        open(os.path.join(self.store, "loaded.txt"), "w").close()
        f = machine.use(self.HOST, job.pid, port, ssh=self.ssh)
        self.assertEqual(f["state"], "failed")
        self.assertIn("no model loaded", f["error"])

    def test_a_port_that_is_not_your_jobs_is_refused(self):
        job, port = self.ollama_job("acme-coder")
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        self.kids.append(other)
        f = machine.use(self.HOST, other.pid, port, ssh=self.ssh)
        self.assertEqual(f["state"], "failed")
        self.assertIn("is not a job of yours", f["error"])
        self.assertEqual(self.models.served_ids(), [])

    def test_a_machine_already_serving_a_model_is_refused(self):
        from traceharness.remote import serve
        with mock.patch.object(serve, "serving", return_value=True):
            f = machine.use(self.HOST, 4242, 8080, ssh=self.ssh)
        self.assertEqual((f["state"], f["error"]), ("failed", f"Stop the model served on {self.HOST} first."))


@unittest.skipUnless(os.path.isdir("/proc/self"), "a machine over ssh is checked through /proc, as on Linux")
class RemoteUseTest(UseCases, Base):
    HOST = "rocco"


class HereUseTest(UseCases, Base):
    HOST = "here"


class OwnerTest(unittest.TestCase):
    def answer(self, text):
        return mock.patch.object(machine.subprocess, "run",
                                 return_value=subprocess.CompletedProcess([], 0, text, ""))

    def test_a_machine_without_proc_cannot_prove_a_port_is_yours(self):
        # an unprivileged lsof does not see other users' servers, so only this computer may rely on it
        with self.answer('{"ok": true, "how": "lsof"}'):
            self.assertFalse(machine._owns_port("rocco", 4242, 8080, "ssh"))
            self.assertTrue(machine._owns_port("here", 4242, 8080, "ssh"))
        with self.answer('{"ok": true, "how": "proc"}'):
            self.assertTrue(machine._owns_port("rocco", 4242, 8080, "ssh"))


class ParseTest(unittest.TestCase):
    def test_a_login_banner_before_the_json_is_skipped(self):
        line = json.dumps({"kind": "cpu", "gpus": [], "apple": None, "cpu": {"cores": 4, "ram_mib": 8000},
                           "engines": {"ollama": False, "llama_server": False}})
        self.assertEqual(machine.parse_machine("Welcome to the machine\n" + line)["cpu"]["cores"], 4)

    def test_no_json_is_an_error(self):
        with self.assertRaises(ValueError):
            machine.parse_machine("bash: python3: command not found")


class RouteTest(unittest.TestCase):
    def setUp(self):
        from fastapi.testclient import TestClient
        from traceharness.backend import app as A
        from traceharness.remote import api
        self.client = TestClient(A.app)
        self.api = api
        p = mock.patch.object(api, "_hosts", return_value={"aliases": ["rocco"], "patterns": []})
        p.start()
        self.addCleanup(p.stop)

    def post(self, path, body):
        return self.client.post(path, json=body, headers={"Origin": "http://testserver"})

    def test_here_needs_no_ssh_config(self):
        with mock.patch.object(machine, "status", return_value={"host": "here", "kind": "cpu"}) as s:
            r = self.post("/api/remote/machine", {"host": "here"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(s.call_args.args[0], "here")

    def test_stop_passes_the_job_as_listed(self):
        with mock.patch.object(machine, "stop_job", return_value={"stopped": True}) as s:
            r = self.post("/api/remote/machine/stop", {"host": "rocco", "pid": 4242, "started": "123", "cmd": "llama-server"})
        self.assertEqual(r.json(), {"stopped": True})
        self.assertEqual(s.call_args.args, ("rocco", 4242, "123", "llama-server"))

    def test_stop_refuses_a_pid_that_cannot_be_a_job(self):
        r = self.post("/api/remote/machine/stop", {"host": "rocco", "pid": 1, "started": "1", "cmd": "init"})
        self.assertEqual(r.status_code, 400)

    def test_use_refuses_a_pid_that_cannot_be_a_job(self):
        r = self.post("/api/remote/machine/use", {"host": "rocco", "pid": 1, "port": 8080})
        self.assertEqual(r.status_code, 400)

    def test_an_unknown_host_is_refused(self):
        r = self.post("/api/remote/machine", {"host": "nowhere"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("SSH config", r.text)


if __name__ == "__main__":
    unittest.main()
