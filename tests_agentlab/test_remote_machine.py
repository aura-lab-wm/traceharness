"""A machine's page (docs/REMOTE.md): the probe that reads its GPUs, chip and jobs, run here with stand-in tools on the
PATH, and the routes in front of it."""
import json
import os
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
        env = {**os.environ, "PATH": self.bin + os.pathsep + "/usr/bin:/bin:/usr/sbin:/sbin"}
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

    def test_no_gpu_reports_cpu_and_ram(self):
        m = self.probe("Linux", "x86_64")
        self.assertEqual((m["kind"], m["gpus"]), ("cpu", []))
        self.assertGreater(m["cpu"]["cores"], 0)

    def test_the_engines_it_has_are_named(self):
        _bin(self.bin, "ollama", "exit 0")
        self.assertEqual(self.probe("Linux", "x86_64")["engines"], {"ollama": True, "llama_server": False})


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

    def test_an_unknown_host_is_refused(self):
        r = self.post("/api/remote/machine", {"host": "nowhere"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("SSH config", r.text)


if __name__ == "__main__":
    unittest.main()
