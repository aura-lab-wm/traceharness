"""The Record door's copied command, run as a person would: into the console's lab, listing what it reads.

`--lab` used to be ignored next to `--allow-defaults` (the allow-list write imported the lab paths
first), so the door's exact command wrote into whatever lab the environment named. The consent prompt
named no folder, and `--allow-defaults` listed every agent's folder, missing ones too.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_backfill import copy_fixture          # noqa: E402
from traceharness.capture import allowlist, consent     # noqa: E402


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix="hl-record-cmd-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home = os.path.join(self.tmp, "home")
        self.projects = os.path.join(self.home, ".claude", "projects")
        os.makedirs(os.path.join(self.projects, "-work-demo"))
        copy_fixture(os.path.join(self.projects, "-work-demo", "sess-cap-1.jsonl"))
        self.cfg = os.path.join(self.home, ".traceharness", "capture.json")
        self.console_lab = os.path.join(self.tmp, "console-lab")
        self.other_lab = os.path.join(self.tmp, "env-lab")

    def env(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRACEHARNESS_")}
        # the lab the environment names is NOT the one --lab names
        env.update(HOME=self.home, TRACEHARNESS_CAPTURE_CONFIG=self.cfg, TRACEHARNESS_LAB=self.other_lab)
        return env

    def cli(self, *args, answer=None):
        cmd = [sys.executable, "-B", "-m", "traceharness.capture", *args]
        if answer is None:
            return subprocess.run(cmd, cwd=LAB, env=self.env(), capture_output=True, text=True,
                                  timeout=120, stdin=subprocess.DEVNULL)
        master, slave = os.openpty()
        try:
            p = subprocess.Popen(cmd, cwd=LAB, env=self.env(), stdin=slave, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True)
            os.write(master, answer.encode())
            out, err = p.communicate(timeout=120)
        finally:
            os.close(master)
            os.close(slave)
        return subprocess.CompletedProcess(cmd, p.returncode, out, err)

    def index(self, lab):
        return os.path.join(lab, "data", "runs", "captured", "index.jsonl")


class TestLabComesFirst(Base):
    def test_lab_is_used_with_allow_defaults(self):
        # the door's exact command for a fresh install, as a one-off pass
        p = self.cli("--lab", self.console_lab, "--allow-defaults", "--backfill", "--yes", "--no-archive")
        self.assertEqual(p.returncode, 0, p.stderr)
        report = json.loads(p.stdout)
        self.assertEqual(report["lab_runs_root"], os.path.join(self.console_lab, "data", "runs"))
        self.assertTrue(os.path.exists(self.index(self.console_lab)))
        self.assertFalse(os.path.exists(os.path.join(self.other_lab, "data", "runs", "captured")))

    def test_lab_is_used_with_allow(self):
        p = self.cli("--lab", self.console_lab, "--allow", self.projects, "--backfill", "--yes", "--no-archive")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertTrue(os.path.exists(self.index(self.console_lab)))
        self.assertFalse(os.path.exists(os.path.join(self.other_lab, "data", "runs", "captured")))


class TestTheQuestionNamesTheFolders(Base):
    def test_the_prompt_lists_each_folder_and_where_runs_go(self):
        p = self.cli("--lab", self.console_lab, "--allow-defaults", "--backfill", "--no-archive", answer="yes\n")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        asked = p.stdout[:p.stdout.index("Type yes to start")]
        self.assertIn("~/.claude/projects", asked)
        self.assertIn(os.path.join(self.console_lab, "data", "runs", "captured"), asked)
        # nothing that is not on the list is named
        self.assertNotIn(".codex", asked)

    def test_the_prompt_is_built_from_the_roots(self):
        seen = []
        ok = consent.confirm_live_capture(assume_yes=False, isatty=True, ask=lambda q: seen.append(q) or "yes",
                                          roots=["/x/one", "/y/two"], dest="/lab/data/runs/captured")
        self.assertTrue(ok)
        self.assertIn("  /x/one\n", seen[0])
        self.assertIn("  /y/two\n", seen[0])
        self.assertIn("/lab/data/runs/captured", seen[0])
        self.assertTrue(seen[0].endswith("Type yes to start: "))

    def test_a_folder_under_home_is_written_with_a_tilde(self):
        with mock.patch.dict(os.environ, {"HOME": "/h/me"}):
            q = consent.prompt_for(["/h/me/.claude/projects", "/elsewhere/s"], "/lab/captured")
        self.assertIn("  ~/.claude/projects\n", q)
        self.assertIn("  /elsewhere/s\n", q)


class TestDefaultsThatExist(Base):
    def test_allow_defaults_lists_only_folders_on_this_computer(self):
        with mock.patch.dict(os.environ, {"HOME": self.home, "TRACEHARNESS_CAPTURE_CONFIG": self.cfg}):
            allowlist.add_defaults()
            listed = [e["path"] for e in allowlist.describe()["paths"]]
        self.assertEqual(listed, ["~/.claude/projects"])

    def test_the_cli_says_nothing_is_missing_afterwards(self):
        p = self.cli("--allow-defaults")
        self.assertEqual(p.returncode, 0, p.stderr)
        doc = json.loads(p.stdout)
        self.assertEqual([(e["path"], e["exists"]) for e in doc["paths"]], [("~/.claude/projects", True)])


if __name__ == "__main__":
    unittest.main()
