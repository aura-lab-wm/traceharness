"""The ssh commands that reach another machine (docs/REMOTE.md): which names are machines, and how a folder with
spaces or quotes survives the remote shell."""
import json
import os
import shlex
import subprocess
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.remote import ssh   # noqa: E402

CONFIG = """# lab machines
Host rocco
    HostName rocco.example.edu
Host bg1 bg6
  User x
Host=astral
Host bg*
Host *
Match host foo
Host !nothere
"""


class HostsTest(unittest.TestCase):
    def setUp(self):
        self.h = ssh.read_hosts(CONFIG)

    def test_aliases_and_patterns(self):
        self.assertEqual(self.h, {"aliases": ["rocco", "bg1", "bg6", "astral"], "patterns": ["bg*"]})

    def test_a_name_is_an_alias_or_matches_a_pattern(self):
        self.assertTrue(ssh.valid_host("rocco", self.h))
        self.assertTrue(ssh.valid_host("bg13", self.h))
        self.assertFalse(ssh.valid_host("gulf", self.h))

    def test_nothing_that_could_be_an_option_or_a_command(self):
        for bad in ("-oProxyCommand=x", "rocco;id", "rocco id", "", "bg1\n", "$(id)", "a" * 64):
            self.assertFalse(ssh.valid_host(bad, {"aliases": [bad], "patterns": ["*"]}), repr(bad))


class CommandTest(unittest.TestCase):
    def test_every_call_is_batch_with_a_timeout_and_keepalive(self):
        a = ssh.ssh_args("rocco")
        for o in ("BatchMode=yes", "ConnectTimeout=10", "ServerAliveInterval=15"):
            self.assertIn(o, a)
        self.assertEqual(a[0], "ssh")
        self.assertEqual(a[-1], "rocco")

    def test_layout_under_the_folder(self):
        L = ssh.layout("/scratch/lab", "0.6.0-abc")
        self.assertEqual(L["root"], "/scratch/lab/.traceharness-remote/0.6.0-abc")
        self.assertEqual(L["python"], L["root"] + "/venv/bin/python")
        self.assertTrue(L["sock"].startswith("/scratch/lab/.traceharness-remote/0.6.0-abc/run/"))

    def test_a_socket_path_too_long_for_unix_moves_to_the_users_own_home_not_a_shared_tmp(self):
        L = ssh.layout("/scratch/" + "deep/" * 20, "0.6.0-abc", home="/home/u")
        self.assertLessEqual(len(L["sock"]), 100)
        self.assertTrue(L["sock"].startswith("/home/u/.traceharness-run/"))
        self.assertNotIn("/tmp", L["sock"])

    def test_the_start_command_keeps_a_folder_with_spaces_and_quotes_whole(self):
        folder = "/scratch/a'b c"
        a = ssh.start_args("rocco", folder, "0.6.0-abc", 8810, "http://127.0.0.1:8765", home="/home/u")
        self.assertIn("ExitOnForwardFailure=yes", a)
        L = ssh.layout(folder, "0.6.0-abc", home="/home/u")
        self.assertIn(f"127.0.0.1:8810:{L['sock']}", a)
        remote = shlex.split(a[-1])
        self.assertEqual(remote[0], "exec")
        self.assertEqual(remote[1], L["python"])
        self.assertEqual(remote[remote.index("--lab") + 1], folder)
        self.assertEqual(remote[remote.index("--remote-label") + 1], "rocco")
        self.assertEqual(remote[remote.index("--remote-back") + 1], "http://127.0.0.1:8765")

    def test_install_quotes_every_path(self):
        a = ssh.install_args("rocco", "/scratch/a'b c", "0.6.0-abc", "traceharness-0.6.0-py3-none-any.whl")
        cmd = a[-1]
        self.assertTrue(cmd.startswith("umask 077 && "))
        self.assertIn(shlex.quote("/scratch/a'b c/.traceharness-remote/0.6.0-abc"), cmd)
        self.assertIn("venv", cmd)


class ProbeTest(unittest.TestCase):
    """The probe is a short Python script run on the other machine; here it runs on this one."""

    def run_probe(self, folder, tag="0.6.0-abc"):
        a = ssh.probe_args("rocco", folder, tag)
        out = subprocess.run(["sh", "-c", a[-1]], capture_output=True, text=True, check=True).stdout
        return json.loads(out.strip().splitlines()[-1])

    def test_it_reports_python_the_folder_its_datasets_and_the_install(self):
        folder = os.path.realpath(tempfile.mkdtemp())
        os.makedirs(os.path.join(folder, "data", "runs", "osworld_holo4"))
        os.makedirs(os.path.join(folder, "data", "runs", "swe_live"))
        r = self.run_probe(folder)
        self.assertTrue(r["ok_python"])
        self.assertEqual(r["folder"], folder)
        self.assertTrue(r["exists"])
        self.assertTrue(r["writable"])
        self.assertEqual(r["datasets"], ["osworld_holo4", "swe_live"])
        self.assertFalse(r["installed"])
        self.assertEqual(r["home"], os.path.expanduser("~"))
        os.makedirs(os.path.join(folder, ".traceharness-remote", "0.6.0-abc"))
        open(os.path.join(folder, ".traceharness-remote", "0.6.0-abc", "installed"), "w").close()
        self.assertTrue(self.run_probe(folder)["installed"])

    def test_an_install_others_could_change_is_not_trusted(self):
        folder = os.path.realpath(tempfile.mkdtemp())
        root = os.path.join(folder, ".traceharness-remote", "0.6.0-abc")
        os.makedirs(os.path.join(root, "venv", "bin"))
        open(os.path.join(root, "installed"), "w").close()
        open(os.path.join(root, "venv", "bin", "python"), "w").close()
        for d in (os.path.join(folder, ".traceharness-remote"), root, os.path.join(root, "venv"), os.path.join(root, "venv", "bin")):
            os.chmod(d, 0o700)
        self.assertTrue(self.run_probe(folder)["installed"])
        os.chmod(root, 0o777)
        r = self.run_probe(folder)
        self.assertFalse(r["installed"])
        self.assertIn(root, r["unsafe"])

    def test_a_missing_folder_is_reported_as_creatable(self):
        parent = os.path.realpath(tempfile.mkdtemp())
        r = self.run_probe(os.path.join(parent, "new lab"))
        self.assertFalse(r["exists"])
        self.assertTrue(r["writable"])
        self.assertEqual(r["datasets"], [])

    def test_tilde_is_resolved_on_the_machine(self):
        r = self.run_probe("~/x")
        self.assertEqual(r["folder"], os.path.join(os.path.expanduser("~"), "x"))


if __name__ == "__main__":
    unittest.main()
