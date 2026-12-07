"""A console started on another machine over SSH (docs/REMOTE.md): it reads and adds datasets in its one folder, and
refuses everything else itself, whatever the page shows."""
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi.testclient import TestClient                  # noqa: E402

from traceharness.backend.app import app                    # noqa: E402
from traceharness.remote import mode                        # noqa: E402

BACK = "http://127.0.0.1:8765"


class RemoteModeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp())
        mode.enable("rocco", self.tmp, BACK)
        self.c = TestClient(app)

    def tearDown(self):
        mode.disable()

    def test_runs_keys_and_recording_are_refused(self):
        for path in ("/api/runner/jobs", "/api/settings/key", "/api/jobs", "/api/judge/run", "/api/assist/ask"):
            r = self.c.post(path, json={})
            self.assertEqual(r.status_code, 403, path)
            self.assertIn("off on another machine", r.text, path)

    def test_the_machines_own_sessions_are_not_listed(self):
        self.assertEqual(self.c.get("/api/capture/status").status_code, 403)

    def test_workspaces_can_be_written(self):
        self.assertNotEqual(self.c.post("/api/workspaces", json={"dir": "nope", "name": "x"}).status_code, 403)

    def test_here_names_the_machine_folder_and_way_back(self):
        self.assertEqual(self.c.get("/api/remote/here").json(), {"remote": {"label": "rocco", "folder": self.tmp, "back": BACK}})

    def test_the_environment_says_what_is_off_and_names_no_machine(self):
        r = self.c.get("/api/environment")
        caps = r.json()["capabilities"]
        self.assertEqual(caps["capture.local"]["reason"], "remote_off")
        self.assertTrue(caps["data.import"]["available"])
        self.assertNotIn("rocco", r.text)
        self.assertNotIn(self.tmp, r.text)

    def test_imports_read_only_inside_the_folder(self):
        outside = tempfile.mkdtemp()
        r = self.c.post("/api/import", json={"path": outside, "results_dir": "x"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(self.c.get("/api/import/detect", params={"path": outside}).status_code, 403)
        inside = os.path.join(self.tmp, "logs")
        os.makedirs(inside)
        r = self.c.post("/api/import", json={"path": inside, "results_dir": "x"})
        self.assertNotEqual(r.status_code, 403)

    def test_inside_does_not_follow_dot_dot_or_a_link_out(self):
        self.assertTrue(mode.inside(self.tmp))
        self.assertTrue(mode.inside(os.path.join(self.tmp, "data", "runs")))
        self.assertFalse(mode.inside(os.path.join(self.tmp, "..", "x")))
        os.symlink("/etc", os.path.join(self.tmp, "out"))
        self.assertFalse(mode.inside(os.path.join(self.tmp, "out", "hosts")))
        self.assertFalse(mode.inside(self.tmp + "-sibling"))


class EnableTest(unittest.TestCase):
    def tearDown(self):
        mode.disable()

    def test_the_way_back_must_be_this_computers_console(self):
        tmp = tempfile.mkdtemp()
        for bad in ("http://evil.example:8765", "https://127.0.0.1:8765", "http://127.0.0.1:8765/x", "javascript:alert(1)"):
            with self.assertRaises(ValueError, msg=bad):
                mode.enable("rocco", tmp, bad)
        mode.enable("rocco", tmp, "http://localhost:8803")
        mode.enable("rocco", tmp, None)

    def test_a_bad_label_or_folder_is_refused(self):
        with self.assertRaises(ValueError):
            mode.enable("rocco;id", tempfile.mkdtemp(), None)
        with self.assertRaises(ValueError):
            mode.enable("rocco\n", tempfile.mkdtemp(), None)
        with self.assertRaises(ValueError):
            mode.enable("rocco", tempfile.mkdtemp(), "http://127.0.0.1:8765\n")
        with self.assertRaises(ValueError):
            mode.enable("rocco", "relative/path", None)

    def test_without_enable_here_is_null_and_nothing_is_refused(self):
        c = TestClient(app)
        self.assertEqual(c.get("/api/remote/here").json(), {"remote": None})
        self.assertTrue(mode.allowed("POST", "/api/settings/key"))


class PrivateDirTest(unittest.TestCase):
    """The socket's folder must be the user's own, a real directory, 0700, before the helper listens in it."""

    def test_a_new_or_open_folder_is_made_private(self):
        d = os.path.join(tempfile.mkdtemp(), "run")
        mode.private_dir(d)
        self.assertEqual(os.stat(d).st_mode & 0o777, 0o700)
        os.chmod(d, 0o755)
        mode.private_dir(d)
        self.assertEqual(os.stat(d).st_mode & 0o777, 0o700)

    def test_a_link_in_its_place_is_refused(self):
        base = tempfile.mkdtemp()
        os.symlink(tempfile.mkdtemp(), os.path.join(base, "run"))
        with self.assertRaises(ValueError):
            mode.private_dir(os.path.join(base, "run"))


class SilenceTest(unittest.TestCase):
    """A dropped network closes nothing on the machine: the helper stops when the computer's heartbeat goes quiet."""

    def start(self, idle):
        folder = os.path.realpath(tempfile.mkdtemp(dir="/tmp"))
        sock = os.path.join(folder, "run", "s")
        p = subprocess.Popen([sys.executable, "-m", "traceharness", "serve", "--uds", sock, "--lab", folder,
                              "--remote-label", "rocco", "--remote-idle", str(idle)],
                             cwd=LAB, env=dict(os.environ, HOME=folder, PYTHONPATH=LAB), stdin=subprocess.PIPE,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(lambda: (p.poll() is None and p.kill(), p.stdin.close()))
        return p

    def test_silence_stops_it(self):
        p = self.start(2)
        p.wait(timeout=20)
        self.assertIsNotNone(p.returncode)

    def test_a_heartbeat_keeps_it(self):
        p = self.start(2)
        for _ in range(10):
            p.stdin.write(b"\n")
            p.stdin.flush()
            time.sleep(0.5)
        self.assertIsNone(p.poll())


class ServeOnASocketTest(unittest.TestCase):
    """`traceharness serve --uds ... --remote-label ...`: what the SSH connection starts on the other machine."""

    def test_it_says_ready_answers_on_the_socket_and_stops_when_its_input_closes(self):
        import httpx
        folder = os.path.realpath(tempfile.mkdtemp(dir="/tmp"))
        sock = os.path.join(folder, "run", "s")
        env = dict(os.environ, HOME=folder, PYTHONPATH=LAB)
        p = subprocess.Popen([sys.executable, "-m", "traceharness", "serve", "--uds", sock, "--lab", folder,
                              "--remote-label", "rocco", "--remote-back", BACK],
                             cwd=LAB, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        try:
            deadline, ready = time.time() + 60, False
            while time.time() < deadline and not ready:
                line = p.stdout.readline()
                ready = line.strip() == mode.READY_LINE
                if not line and p.poll() is not None:
                    break
            self.assertTrue(ready, "no ready line")
            self.assertEqual(os.stat(os.path.dirname(sock)).st_mode & 0o777, 0o700)
            with httpx.Client(transport=httpx.HTTPTransport(uds=sock), base_url="http://127.0.0.1:8810") as h:
                self.assertEqual(h.get("/api/remote/here").json()["remote"]["label"], "rocco")
            p.stdin.close()
            p.wait(timeout=15)
        finally:
            if p.poll() is None:
                p.kill()
            p.stdout.close()
        self.assertIsNotNone(p.returncode)


if __name__ == "__main__":
    unittest.main()
