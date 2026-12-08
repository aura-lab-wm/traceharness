"""Connecting to another machine (docs/REMOTE.md), end to end on this one: a stand-in ssh (fixtures/fake_ssh.py) runs
the remote side here, so the probe, the helper on its socket, the tunnel, Disconnect and a dropped connection are all
real processes."""
import json
import os
import signal
import stat
import sys
import tempfile
import time
import unittest
import urllib.request

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.remote import connect, package, ssh   # noqa: E402

STAND_IN = os.path.join(LAB, "tests_agentlab", "fixtures", "fake_ssh.py")


def _runnable_stand_in() -> str:
    """The stand-in ssh as a command: a wrapper made now that runs it with this Python, since a copy of the repo
    (the school package's zip) may not keep its execute bit."""
    d = tempfile.mkdtemp()
    path = os.path.join(d, "ssh")
    with open(path, "w") as f:
        f.write(f'#!/bin/sh\nexec "{sys.executable}" "{STAND_IN}" "$@"\n')
    os.chmod(path, 0o700)
    return path


FAKE = _runnable_stand_in()
BACK = "http://127.0.0.1:8765"


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # a zombie no one has reaped yet is gone for our purposes
    try:
        return os.waitpid(pid, os.WNOHANG) == (0, 0)
    except ChildProcessError:
        return True


class Base(unittest.TestCase):
    def setUp(self):
        self.folder = os.path.realpath(tempfile.mkdtemp(dir="/tmp"))
        os.makedirs(os.path.join(self.folder, "data", "runs", "osworld_holo4"))
        # the machine's home: where the helper is installed (the test's own, not the runner's real one)
        self.home = os.path.realpath(tempfile.mkdtemp(dir="/tmp"))
        self.env = {"PYTHONPATH": LAB, "FAKE_SSH_PIDFILE": os.path.join(self.folder, "pid"), "HOME": self.home}
        self._old = {k: os.environ.get(k) for k in ("PYTHONPATH", "FAKE_SSH_PIDFILE", "FAKE_SSH_FAIL", "FAKE_SSH_PROBE", "HOME")}
        os.environ.update(self.env)

    def tearDown(self):
        connect.stop_all()
        for k, v in self._old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def installed(self):
        """What a first connection leaves on the machine: the marker and a python that runs this TraceHarness."""
        tag = package.local_tag()
        L = ssh.layout(self.home, tag)
        os.makedirs(os.path.dirname(L["python"]))
        with open(L["python"], "w") as f:
            f.write(f'#!/bin/sh\nexec "{sys.executable}" "$@"\n')
        os.chmod(L["python"], os.stat(L["python"]).st_mode | stat.S_IEXEC)
        open(L["marker"], "w").close()
        return L

    def pid(self) -> int:
        with open(self.env["FAKE_SSH_PIDFILE"]) as f:
            return int(f.read())

    def wait(self, c, states=("ready", "failed"), seconds=60):
        deadline = time.time() + seconds
        while time.time() < deadline and c.as_dict()["state"] not in states:
            time.sleep(0.1)
        return c.as_dict()


class CheckTest(Base):
    def test_it_reports_the_folder_its_datasets_and_that_traceharness_must_be_copied(self):
        r = connect.check("rocco", self.folder, ssh=FAKE)
        self.assertEqual(r["host"], "rocco")
        self.assertTrue(r["exists"] and r["writable"] and r["ok_python"])
        self.assertEqual(r["datasets"], ["osworld_holo4"])
        self.assertFalse(r["installed"])

    def test_a_host_that_wants_a_password_says_to_connect_once_in_a_terminal(self):
        os.environ["FAKE_SSH_FAIL"] = "you@rocco: Permission denied (publickey,password)."
        r = connect.check("rocco", self.folder, ssh=FAKE)
        self.assertIn("connect once in a terminal", r["error"].lower())
        self.assertIn("ssh rocco", r["error"])


class ConnectTest(Base):
    def test_it_starts_the_helper_and_opens_the_tunnel(self):
        self.installed()
        c = connect.connect("rocco", self.folder, BACK, ssh=FAKE)
        d = self.wait(c)
        self.assertEqual(d["state"], "ready", d)
        self.assertEqual([s["state"] for s in d["steps"]], ["done", "done", "done", "done"])
        here = json.load(urllib.request.urlopen(d["url"] + "api/remote/here", timeout=10))
        self.assertEqual(here["remote"], {"label": "rocco", "folder": self.folder, "back": BACK})
        self.assertIs(connect.connect("rocco", self.folder, BACK, ssh=FAKE), c)
        self.assertIs(connect.get(c.id), c)

    def test_disconnect_leaves_nothing_running_there(self):
        L = self.installed()
        c = connect.connect("rocco", self.folder, BACK, ssh=FAKE)
        self.assertEqual(self.wait(c)["state"], "ready")
        pid = self.pid()
        c.stop()
        deadline = time.time() + 10
        while time.time() < deadline and alive(pid):
            time.sleep(0.1)
        self.assertFalse(alive(pid))
        self.assertFalse(os.path.lexists(L["sock"]))
        self.assertEqual(c.as_dict()["state"], "stopped")
        self.assertIsNone(connect.get(c.id))

    def test_a_dropped_connection_also_stops_the_helper(self):
        self.installed()
        c = connect.connect("rocco", self.folder, BACK, ssh=FAKE)
        self.assertEqual(self.wait(c)["state"], "ready")
        pid = self.pid()
        os.kill(c.proc.pid, signal.SIGKILL)
        deadline = time.time() + 5
        while time.time() < deadline and alive(pid):
            time.sleep(0.1)
        self.assertFalse(alive(pid))

    def test_a_dropped_connection_stops_being_listed_as_ready(self):
        self.installed()
        c = connect.connect("rocco", self.folder, BACK, ssh=FAKE)
        self.assertEqual(self.wait(c)["state"], "ready")
        os.kill(c.proc.pid, signal.SIGKILL)
        d = self.wait(c, states=("dropped",), seconds=10)
        self.assertEqual(d["state"], "dropped")
        self.assertIn("rocco", d["error"])
        self.assertNotIn(c.id, [x["id"] for x in connect.live()])
        self.assertIsNot(connect.connect("rocco", self.folder, BACK, ssh=FAKE), c)

    def test_old_python_stops_at_the_check_and_copies_nothing(self):
        os.environ["FAKE_SSH_PROBE"] = json.dumps({"python": "3.8.10", "ok_python": False, "folder": self.folder, "home": "/h",
                                                   "exists": True, "writable": True, "datasets": [], "installed": False})

        def no_wheel(*a, **k):
            raise AssertionError("nothing is copied to a machine that cannot run it")
        c = connect.connect("rocco", self.folder, BACK, ssh=FAKE, wheel=no_wheel)
        d = self.wait(c)
        self.assertEqual(d["state"], "failed")
        self.assertEqual([s["state"] for s in d["steps"]], ["failed", "todo", "todo", "todo"])
        self.assertIn("Python 3.10", d["error"])

    def test_an_install_others_could_change_stops_at_the_check(self):
        os.environ["FAKE_SSH_PROBE"] = json.dumps({"python": "3.12.3", "ok_python": True, "folder": self.folder, "home": "/h",
                                                   "exists": True, "writable": True, "datasets": [], "installed": False,
                                                   "unsafe": self.folder + "/.traceharness-remote"})
        c = connect.connect("rocco", self.folder, BACK, ssh=FAKE)
        d = self.wait(c)
        self.assertEqual(d["state"], "failed")
        self.assertIn("other users", d["error"])

    def test_a_folder_it_cannot_write_stops_at_the_check(self):
        locked = os.path.realpath(tempfile.mkdtemp(dir="/tmp"))
        os.chmod(locked, 0o500)
        try:
            c = connect.connect("rocco", os.path.join(locked, "lab"), BACK, ssh=FAKE)
            d = self.wait(c)
            self.assertEqual(d["state"], "failed")
            self.assertIn("cannot write", d["error"])
        finally:
            os.chmod(locked, 0o700)



class ReviewFixesTest(Base):
    """Found by the final review: two helpers of one build sharing a socket, a stop while connecting, and errors from the
    machine read as login failures."""

    def test_two_folders_on_one_machine_each_serve_their_own(self):
        self.installed()
        other = os.path.realpath(tempfile.mkdtemp(dir="/tmp"))
        a = connect.connect("rocco", self.folder, BACK, ssh=FAKE)
        self.assertEqual(self.wait(a)["state"], "ready")
        b = connect.connect("rocco", other, BACK, ssh=FAKE)
        self.assertEqual(self.wait(b)["state"], "ready")
        self.assertIsNot(a, b)
        here = lambda c: json.load(urllib.request.urlopen(c.url + "api/remote/here", timeout=10))["remote"]["folder"]
        self.assertEqual(here(a), self.folder)
        self.assertEqual(here(b), other)
        b.stop()
        self.assertEqual(here(a), self.folder)

    def test_the_same_folder_typed_with_a_slash_is_the_same_connection(self):
        self.installed()
        a = connect.connect("rocco", self.folder, BACK, ssh=FAKE)
        self.assertIs(connect.connect("rocco", self.folder + "/", BACK, ssh=FAKE), a)

    def test_a_stop_while_connecting_starts_nothing(self):
        self.installed()
        c = connect.connect("rocco", self.folder, BACK, ssh=FAKE)
        c.stop()
        time.sleep(4)
        d = c.as_dict()
        self.assertEqual(d["state"], "stopped")
        self.assertIsNone(d["url"])
        self.assertFalse(os.path.exists(self.env["FAKE_SSH_PIDFILE"]) and alive(self.pid()))

    def test_only_ssh_failing_to_log_in_is_called_a_login_problem(self):
        login = connect._said("rocco", "you@rocco: Permission denied (publickey,password).", 255)
        self.assertIn("connect once in a terminal", login.lower())
        for stderr, code in (("PermissionError: [Errno 13] Permission denied: '/scratch/lab/data/runs'", 1),
                             ("mkdir: cannot create directory '/home/u/.traceharness-remote': Permission denied", 1),
                             ("Never share your password.\nbash: python3: command not found", 127)):
            said = connect._said("rocco", stderr, code)
            self.assertNotIn("connect once in a terminal", said.lower(), stderr)
            self.assertIn(stderr.splitlines()[-1], said)

    def test_ssh_quiets_login_banners(self):
        self.assertIn("LogLevel=ERROR", ssh.ssh_args("rocco"))


if __name__ == "__main__":
    unittest.main()
