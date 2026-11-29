"""The allow-list has a writer: the capture CLI and an API the Session capture page can call.

~/.traceharness/capture.json is {"paths": [...]} (other keys are kept). Before this, nothing wrote it,
so the commands the page offers to copy -- `--backfill`, `--watch` -- exited 2 with "nothing to capture"
on every fresh install.
"""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_backfill import copy_fixture          # noqa: E402
from traceharness.capture import adapters, allowlist    # noqa: E402

PAGE_FRESH_BACKFILL = "python -m traceharness.capture --allow-defaults --backfill"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-allow-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home = os.path.join(self.tmp, "home")
        os.makedirs(self.home)
        self.cfg = os.path.join(self.home, ".traceharness", "capture.json")
        env = mock.patch.dict(os.environ, {"HOME": self.home, "TRACEHARNESS_CAPTURE_CONFIG": self.cfg})
        env.start()
        self.addCleanup(env.stop)
        self.dir = os.path.join(self.tmp, "sessions")
        os.makedirs(self.dir)

    def doc(self):
        with open(self.cfg, encoding="utf-8") as f:
            return json.load(f)


class TestTheWriter(Base):
    def test_add_writes_the_documented_format(self):
        allowlist.add([self.dir])
        self.assertEqual(self.doc()["paths"], [self.dir])
        self.assertEqual([(c["via"], c["old"], c["new"]) for c in self.doc()["changes"]], [("cli", [], [self.dir])])
        self.assertEqual(allowlist.load_paths(), [os.path.realpath(self.dir)])
        self.assertEqual(stat.S_IMODE(os.stat(self.cfg).st_mode), 0o600)

    def test_the_same_folder_is_listed_once(self):
        link = os.path.join(self.tmp, "link")
        os.symlink(self.dir, link)
        allowlist.add([self.dir])
        allowlist.add([self.dir, link])
        self.assertEqual(self.doc()["paths"], [self.dir])

    def test_a_missing_folder_is_refused_and_nothing_is_written(self):
        with self.assertRaises(ValueError) as cm:
            allowlist.add([self.dir, os.path.join(self.tmp, "nope")])
        self.assertIn("does not exist", str(cm.exception))
        self.assertFalse(os.path.exists(self.cfg))

    def test_bad_entries_are_refused(self):
        for bad in ("", "relative/dir", "/tmp/a\x00b", "/" + "x" * 5000):
            with self.subTest(bad=bad[:20]):
                with self.assertRaises(ValueError):
                    allowlist.add([bad])

    def test_defaults_are_the_source_homes_that_exist(self):
        want = [r for a in adapters.REGISTRY for r in a.default_roots][::2]
        for r in want:
            os.makedirs(os.path.expanduser(r))
        allowlist.add_defaults()
        self.assertEqual(self.doc()["paths"], want)
        self.assertEqual(allowlist.load_paths(),
                         [os.path.realpath(os.path.expanduser(r)) for r in want])

    def test_remove(self):
        other = os.path.join(self.tmp, "other")
        os.makedirs(other)
        allowlist.add([self.dir, other])
        allowlist.remove([self.dir])
        self.assertEqual(self.doc()["paths"], [other])
        with self.assertRaises(ValueError):
            allowlist.remove([self.dir])

    def test_other_keys_are_kept(self):
        os.makedirs(os.path.dirname(self.cfg))
        with open(self.cfg, "w", encoding="utf-8") as f:
            json.dump({"paths": [], "consent": {"given_at": "x"}}, f)
        allowlist.add([self.dir])
        self.assertEqual({k: v for k, v in self.doc().items() if k != "changes"},
                         {"paths": [self.dir], "consent": {"given_at": "x"}})


class TestTheCli(Base):
    def cli(self, *args, tty_answer=None):
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRACEHARNESS_")}
        env.update(HOME=self.home, TRACEHARNESS_CAPTURE_CONFIG=self.cfg,
                   TRACEHARNESS_LAB=os.path.join(self.tmp, "lab"))
        cmd = [sys.executable, "-B", "-m", "traceharness.capture", *args]
        if tty_answer is None:
            return subprocess.run(cmd, cwd=LAB, env=env, capture_output=True, text=True, timeout=120,
                                  stdin=subprocess.DEVNULL)
        master, slave = os.openpty()
        try:
            p = subprocess.Popen(cmd, cwd=LAB, env=env, stdin=slave, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True)
            os.write(master, tty_answer.encode())
            out, err = p.communicate(timeout=120)
        finally:
            os.close(master)
            os.close(slave)
        return subprocess.CompletedProcess(cmd, p.returncode, out, err)

    def test_allow_then_backfill_reads_it(self):
        copy_fixture(os.path.join(self.dir, "sess-cap-1.jsonl"))
        p = self.cli("--allow", self.dir)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(json.loads(p.stdout)["paths"][0]["path"], self.dir)
        p = self.cli("--backfill", "--yes", "--no-archive")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(json.loads(p.stdout)["files"], 1)

    def test_allow_a_missing_folder_exits_2_and_writes_nothing(self):
        p = self.cli("--allow", os.path.join(self.tmp, "nope"))
        self.assertEqual(p.returncode, 2)
        self.assertIn("does not exist", p.stderr)
        self.assertFalse(os.path.exists(self.cfg))

    def test_allowed_lists_and_disallow_removes(self):
        self.cli("--allow", self.dir)
        listed = json.loads(self.cli("--allowed").stdout)
        self.assertEqual([e["path"] for e in listed["paths"]], [self.dir])
        self.assertEqual(listed["file"], self.cfg)
        self.assertEqual(self.cli("--disallow", self.dir).returncode, 0)
        self.assertEqual(self.doc()["paths"], [])

    def test_the_pages_fresh_install_backfill_works_at_a_terminal(self):
        """The exact text the page offers when nothing is allow-listed, typed at a terminal."""
        projects = os.path.join(self.home, ".claude", "projects", "-work-demo")
        os.makedirs(projects)
        copy_fixture(os.path.join(projects, "sess-cap-1.jsonl"))
        args = PAGE_FRESH_BACKFILL.split()[3:]
        p = self.cli(*args, "--no-archive", tty_answer="yes\n")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        report = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual((report["files"], report["errors"]), (1, []))

    def test_the_pages_plain_commands_still_say_why_without_an_allow_list(self):
        p = self.cli("--backfill", "--yes")
        self.assertEqual(p.returncode, 2)
        self.assertIn("--allow-defaults", p.stderr)


class TestTheApi(Base):
    def client(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from traceharness.backend.capture_api import capture_router
        app = FastAPI()
        runs = os.path.join(self.tmp, "runs")
        app.include_router(capture_router(lambda: runs))
        return TestClient(app)

    def headers(self):
        from traceharness.backend.private_guard import OPT_IN_HEADER
        return {OPT_IN_HEADER: "1"}

    def session_folder(self):
        d = os.path.join(os.path.realpath(self.home), ".claude", "projects", "-work-demo")
        os.makedirs(d)
        return d

    def test_get_and_add(self):
        c = self.client()
        d = self.session_folder()
        self.assertEqual(c.get("/api/capture/allowlist", headers=self.headers()).json()["paths"], [])
        r = c.post("/api/capture/allowlist", json={"add": [d]}, headers=self.headers())
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual([e["path"] for e in r.json()["paths"]], [d])
        self.assertEqual(self.doc()["paths"], [d])

    def test_defaults_and_remove(self):
        c = self.client()
        for r in adapters.REGISTRY:
            os.makedirs(os.path.expanduser(r.default_roots[0]))
        r = c.post("/api/capture/allowlist", json={"defaults": True}, headers=self.headers())
        self.assertEqual(len(r.json()["paths"]), len(adapters.REGISTRY))
        self.assertTrue(all(e["default"] for e in r.json()["paths"]))
        first = r.json()["paths"][0]["path"]
        r = c.post("/api/capture/allowlist", json={"remove": [first]}, headers=self.headers())
        self.assertNotIn(first, [e["path"] for e in r.json()["paths"]])

    def test_a_missing_folder_is_422_and_nothing_is_written(self):
        missing = os.path.join(os.path.realpath(self.home), ".claude", "projects", "nope")
        r = self.client().post("/api/capture/allowlist", json={"add": [missing]},
                               headers=self.headers())
        self.assertEqual(r.status_code, 422)
        self.assertFalse(os.path.exists(self.cfg))

    def test_it_needs_the_private_opt_in(self):
        c = self.client()
        self.assertEqual(c.get("/api/capture/allowlist").status_code, 404)
        self.assertEqual(c.post("/api/capture/allowlist", json={"add": [self.dir]}).status_code, 404)
        self.assertFalse(os.path.exists(self.cfg))

    def test_status_says_what_is_allow_listed(self):
        allowlist.add([self.dir])
        st = self.client().get("/api/capture/status", headers=self.headers()).json()
        self.assertEqual([e["path"] for e in st["allowlist"]["paths"]], [self.dir])


if __name__ == "__main__":
    unittest.main()
