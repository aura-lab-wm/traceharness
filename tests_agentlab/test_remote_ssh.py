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
Host gpu1 gpu6
  User x
Host=box
Host gpu*
Host *
Match host foo
Host !nothere
"""


class HostsTest(unittest.TestCase):
    def setUp(self):
        self.h = ssh.read_hosts(CONFIG)

    def test_aliases_and_patterns(self):
        self.assertEqual(self.h, {"aliases": ["rocco", "gpu1", "gpu6", "box"], "patterns": ["gpu*"]})

    def test_a_name_is_an_alias_or_matches_a_pattern(self):
        self.assertTrue(ssh.valid_host("rocco", self.h))
        self.assertTrue(ssh.valid_host("gpu13", self.h))
        self.assertFalse(ssh.valid_host("gulf", self.h))

    def test_nothing_that_could_be_an_option_or_a_command(self):
        for bad in ("-oProxyCommand=x", "rocco;id", "rocco id", "", "gpu1\n", "$(id)", "a" * 64):
            self.assertFalse(ssh.valid_host(bad, {"aliases": [bad], "patterns": ["*"]}), repr(bad))


class CommandTest(unittest.TestCase):
    def test_every_call_is_batch_with_a_timeout_and_keepalive(self):
        a = ssh.ssh_args("rocco")
        for o in ("BatchMode=yes", "ConnectTimeout=10", "ServerAliveInterval=15"):
            self.assertIn(o, a)
        self.assertEqual(a[0], "ssh")
        self.assertEqual(a[-1], "rocco")

    def test_the_helper_lives_in_the_users_own_home_not_the_data_folder(self):
        L = ssh.layout("/home/u", "0.6.0-abc")
        self.assertEqual(L["root"], "/home/u/.traceharness-remote/0.6.0-abc")
        self.assertEqual(L["python"], L["root"] + "/venv/bin/python")
        self.assertEqual(L["sock"], L["root"] + "/run/s")
        self.assertLessEqual(len(ssh.layout("/home/" + "a" * 40, "0.6.0-abcdef123456")["sock"]), 100)

    def test_the_start_command_checks_the_install_then_keeps_a_folder_with_spaces_and_quotes_whole(self):
        folder = "/scratch/a'b c"
        a = ssh.start_args("rocco", folder, "0.6.0-abc", 8810, "http://127.0.0.1:8765", home="/home/u")
        self.assertIn("ExitOnForwardFailure=yes", a)
        L = ssh.layout("/home/u", "0.6.0-abc")
        self.assertIn(f"127.0.0.1:8810:{L['sock']}", a)
        words = shlex.split(a[-1])
        # the same safety check as the probe runs right before the helper does
        self.assertEqual(words[:2], ["python3", "-c"])
        self.assertEqual(words[2], ssh.CHAIN_CHECK)
        self.assertEqual(words[3], L["python"])
        remote = words[words.index("exec"):]
        self.assertEqual(words[words.index("exec") - 1], "&&")
        self.assertEqual(remote[1], L["python"])
        self.assertEqual(remote[remote.index("--lab") + 1], folder)
        self.assertEqual(remote[remote.index("--remote-label") + 1], "rocco")
        self.assertEqual(remote[remote.index("--remote-back") + 1], "http://127.0.0.1:8765")

    def test_each_connection_has_its_own_socket(self):
        a = ssh.start_args("rocco", "/lab/a", "0.6.0-abc", 8810, None, home="/home/u", sock_name="c1")
        b = ssh.start_args("rocco", "/lab/b", "0.6.0-abc", 8811, None, home="/home/u", sock_name="c2")
        self.assertIn("127.0.0.1:8810:/home/u/.traceharness-remote/0.6.0-abc/run/c1", a)
        self.assertIn("127.0.0.1:8811:/home/u/.traceharness-remote/0.6.0-abc/run/c2", b)

    def test_install_goes_to_home_under_umask_077(self):
        a = ssh.install_args("rocco", "/home/a'b c", "0.6.0-abc", "traceharness-0.6.0-py3-none-any.whl")
        cmd = a[-1]
        self.assertTrue(cmd.startswith("umask 077 && "))
        self.assertIn(shlex.quote("/home/a'b c/.traceharness-remote/0.6.0-abc"), cmd)
        self.assertIn("venv", cmd)


class ProbeTest(unittest.TestCase):
    """The probe is a short Python script run on the other machine; here it runs on this one, with a home of its own."""

    def setUp(self):
        self.home = os.path.realpath(tempfile.mkdtemp())
        os.chmod(self.home, 0o700)

    def run_probe(self, folder, tag="0.6.0-abc"):
        a = ssh.probe_args("rocco", folder, tag)
        out = subprocess.run(["sh", "-c", a[-1]], capture_output=True, text=True, check=True,
                             env=dict(os.environ, HOME=self.home)).stdout
        return json.loads(out.strip().splitlines()[-1])

    def install(self, tag="0.6.0-abc"):
        root = os.path.join(self.home, ".traceharness-remote", tag)
        os.makedirs(os.path.join(root, "venv", "bin"), mode=0o700)
        open(os.path.join(root, "installed"), "w").close()
        return root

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
        self.assertEqual(r["home"], self.home)
        self.install()
        self.assertTrue(self.run_probe(folder)["installed"])

    def test_it_finds_the_other_folders_that_hold_datasets(self):
        # the folder asked about is empty; the data is elsewhere in the home, and under a scratch root of the user's
        for d in ("labs/mine/data/runs/a", "labs/mine/data/runs/b", "other/data/runs/c", ".cache/x/data/runs/z",
                  "node_modules/pkg/data/runs/n", "empty/data/runs"):
            os.makedirs(os.path.join(self.home, d))
        scratch = os.path.realpath(tempfile.mkdtemp())
        os.makedirs(os.path.join(scratch, "me-123", "th_data", "data", "runs", "s1"))
        asked = os.path.join(self.home, "traceharness-lab")
        a = ssh.probe_args("rocco", asked, "0.6.0-abc")
        out = subprocess.run(["sh", "-c", a[-1]], capture_output=True, text=True, check=True,
                             env=dict(os.environ, HOME=self.home, TRACEHARNESS_PROBE_ROOTS=scratch)).stdout
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["datasets"], [])
        # the one with the most datasets first
        self.assertEqual(r["found"][0], {"folder": os.path.join(self.home, "labs", "mine"), "datasets": 2})
        self.assertEqual(sorted(x["folder"] for x in r["found"][1:]),
                         sorted([os.path.join(self.home, "other"), os.path.join(scratch, "me-123", "th_data")]))
        self.assertEqual({x["datasets"] for x in r["found"][1:]}, {1})

    def test_the_folder_asked_about_is_not_listed_as_found(self):
        os.makedirs(os.path.join(self.home, "lab", "data", "runs", "a"))
        r = self.run_probe(os.path.join(self.home, "lab"))
        self.assertEqual(r["datasets"], ["a"])
        self.assertEqual(r["found"], [])

    def test_a_shared_data_folder_is_fine_because_the_helper_is_not_in_it(self):
        folder = os.path.realpath(tempfile.mkdtemp())
        os.chmod(folder, 0o770)
        self.install()
        r = self.run_probe(folder)
        self.assertTrue(r["installed"])
        self.assertIsNone(r["unsafe"])

    def test_an_install_others_could_change_is_not_trusted(self):
        root = self.install()
        os.chmod(root, 0o770)
        r = self.run_probe(tempfile.mkdtemp())
        self.assertFalse(r["installed"])
        self.assertEqual(r["unsafe"], root)

    def test_a_home_others_could_write_is_not_trusted_either(self):
        self.install()
        os.chmod(self.home, 0o770)
        self.assertEqual(self.run_probe(tempfile.mkdtemp())["unsafe"], self.home)

    def test_a_sticky_shared_folder_on_the_way_is_fine_when_the_next_one_is_ours(self):
        self.install()
        os.chmod(self.home, 0o1770)
        self.assertIsNone(self.run_probe(tempfile.mkdtemp())["unsafe"])

    def test_the_check_before_the_start_refuses_an_unsafe_install(self):
        root = self.install()
        python = os.path.join(root, "venv", "bin", "python")
        # a venv's python is a link to the base interpreter; link to a private stand-in, since a CI runner's own
        # interpreter may be writable by others (which the check rightly refuses)
        base = os.path.join(os.path.realpath(tempfile.mkdtemp()), "python3")
        with open(base, "w") as f:
            f.write("#!/bin/sh\n")
        os.chmod(base, 0o700)
        os.symlink(base, python)
        env = dict(os.environ, HOME=self.home)
        ok = subprocess.run([sys.executable, "-c", ssh.CHAIN_CHECK, python], capture_output=True, text=True, env=env)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        os.chmod(os.path.join(root, "venv"), 0o770)
        bad = subprocess.run([sys.executable, "-c", ssh.CHAIN_CHECK, python], capture_output=True, text=True, env=env)
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn("other users", bad.stderr)

    def test_a_missing_folder_is_reported_as_creatable(self):
        parent = os.path.realpath(tempfile.mkdtemp())
        r = self.run_probe(os.path.join(parent, "new lab"))
        self.assertFalse(r["exists"])
        self.assertTrue(r["writable"])
        self.assertEqual(r["datasets"], [])

    def test_tilde_is_resolved_on_the_machine(self):
        r = self.run_probe("~/x")
        self.assertEqual(r["folder"], os.path.join(self.home, "x"))


if __name__ == "__main__":
    unittest.main()
