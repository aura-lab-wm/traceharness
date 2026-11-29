"""Live capture starts only with a yes: typed at a terminal, given as --yes, or recorded earlier.

A start with no terminal to ask (stdin a pipe, /dev/null, cron, an agent) used to read every session
on the machine without asking. It now needs --yes, or a yes a person typed at a terminal before,
which is recorded in ~/.traceharness/capture.json as {"consent": {"given_at": ..., "how": "terminal"}}.
"""
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_backfill import copy_fixture       # noqa: E402
from traceharness.capture import consent              # noqa: E402


class Asker:
    def __init__(self, answer=None, raises=None):
        self.answer, self.raises, self.calls = answer, raises, 0

    def __call__(self, prompt):
        self.calls += 1
        if self.raises:
            raise self.raises
        return self.answer


class TestTheDecision(unittest.TestCase):
    def decide(self, *, yes=False, tty=True, ask=None, recorded=False):
        self.recorded = []
        return consent.confirm_live_capture(assume_yes=yes, isatty=tty, ask=ask or Asker("no"),
                                            recorded=recorded, record=lambda: self.recorded.append(1))

    def test_yes_flag_needs_no_question(self):
        ask = Asker("no")
        self.assertTrue(self.decide(yes=True, tty=False, ask=ask))
        self.assertEqual(ask.calls, 0)

    def test_no_terminal_and_no_recorded_yes_refuses(self):
        ask = Asker("yes")
        self.assertFalse(self.decide(tty=False, ask=ask))
        self.assertEqual(ask.calls, 0)

    def test_no_terminal_with_a_recorded_yes(self):
        self.assertTrue(self.decide(tty=False, recorded=True))

    def test_a_typed_yes_is_recorded(self):
        self.assertTrue(self.decide(ask=Asker(" YES \n")))
        self.assertEqual(self.recorded, [1])

    def test_anything_else_is_no_and_nothing_is_recorded(self):
        for answer in ("no", "", "y", "yes please"):
            with self.subTest(answer=answer):
                self.assertFalse(self.decide(ask=Asker(answer)))
                self.assertEqual(self.recorded, [])

    def test_end_of_input_is_no(self):
        self.assertFalse(self.decide(ask=Asker(raises=EOFError())))

    def test_a_record_that_cannot_be_written_does_not_stop_capture(self):
        def broken():
            raise OSError("read-only")
        self.assertTrue(consent.confirm_live_capture(assume_yes=False, isatty=True, ask=Asker("yes"),
                                                     recorded=False, record=broken))


class TestTheRecord(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-consent-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.cfg = os.path.join(self.tmp, "capture.json")
        p = mock.patch.dict(os.environ, {"TRACEHARNESS_CAPTURE_CONFIG": self.cfg})
        p.start()
        self.addCleanup(p.stop)

    def test_record_then_recorded(self):
        self.assertFalse(consent.recorded())
        consent.record()
        self.assertTrue(consent.recorded())
        with open(self.cfg, encoding="utf-8") as f:
            doc = json.load(f)
        self.assertEqual(doc["consent"]["how"], "terminal")
        self.assertTrue(doc["consent"]["given_at"])

    def test_the_allow_list_is_kept(self):
        with open(self.cfg, "w", encoding="utf-8") as f:
            json.dump({"paths": ["/x"]}, f)
        consent.record()
        with open(self.cfg, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["paths"], ["/x"])

    def test_a_malformed_record_is_no_consent(self):
        with open(self.cfg, "w", encoding="utf-8") as f:
            json.dump({"consent": "yes"}, f)
        self.assertFalse(consent.recorded())


class TestTheCli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-consent-cli-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home = os.path.join(self.tmp, "home")
        self.cfg = os.path.join(self.home, ".traceharness", "capture.json")
        self.src = os.path.join(self.tmp, "sessions")
        os.makedirs(self.src)
        copy_fixture(os.path.join(self.src, "sess-cap-1.jsonl"))
        self.lab = os.path.join(self.tmp, "lab")

    def env(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRACEHARNESS_")}
        env.update(HOME=self.home, TRACEHARNESS_CAPTURE_CONFIG=self.cfg)
        return env

    def cli(self, *args, answer=None):
        cmd = [sys.executable, "-B", "-m", "traceharness.capture", "--backfill", "--no-archive",
               "--path", self.src, "--lab", self.lab, *args]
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

    def captured(self):
        return os.path.exists(os.path.join(self.lab, "data", "runs", "captured", "index.jsonl"))

    def test_no_terminal_without_yes_reads_nothing(self):
        p = self.cli()
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertIn("--yes", p.stderr)
        self.assertFalse(self.captured())

    def test_no_terminal_with_yes(self):
        self.assertEqual(self.cli("--yes").returncode, 0)
        self.assertTrue(self.captured())
        self.assertFalse(os.path.exists(self.cfg), "--yes is for one start; it is not recorded")

    def test_a_yes_typed_at_a_terminal_is_remembered(self):
        p = self.cli(answer="yes\n")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("Type yes to start", p.stdout)
        p = self.cli()                                    # later, with no terminal
        self.assertEqual(p.returncode, 0, p.stderr)

    def test_a_no_typed_at_a_terminal_reads_nothing(self):
        p = self.cli(answer="no\n")
        self.assertEqual(p.returncode, 2)
        self.assertFalse(self.captured())
        self.assertEqual(self.cli().returncode, 2)

    def test_a_launchd_watcher_carries_the_yes_of_whoever_installed_it(self):
        p = subprocess.run([sys.executable, "-B", "-m", "traceharness.capture", "--print-launchd",
                            "--path", self.src, "--lab", self.lab],
                           cwd=LAB, env=self.env(), capture_output=True, timeout=120)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("--yes", plistlib.loads(p.stdout)["ProgramArguments"])


if __name__ == "__main__":
    unittest.main()
