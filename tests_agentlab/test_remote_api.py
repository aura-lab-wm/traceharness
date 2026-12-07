"""The console's routes for another machine (docs/REMOTE.md) and `traceharness remote`."""
import os
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi.testclient import TestClient                  # noqa: E402

from traceharness.backend.app import app                    # noqa: E402
from traceharness.remote import api, cli, connect, mode     # noqa: E402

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


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.home, ".ssh"))
        with open(os.path.join(self.home, ".ssh", "config"), "w") as f:
            f.write("Host rocco\nHost gpu1 gpu6\nHost gpu*\n")
        self._home, self._ssh = os.environ.get("HOME"), os.environ.get("TRACEHARNESS_SSH")
        os.environ["HOME"] = self.home
        os.environ["TRACEHARNESS_SSH"] = FAKE
        self.c = TestClient(app)

    def tearDown(self):
        os.environ["HOME"] = self._home
        if self._ssh is None:
            os.environ.pop("TRACEHARNESS_SSH", None)
        else:
            os.environ["TRACEHARNESS_SSH"] = self._ssh
        mode.disable()
        connect.stop_all()

    def test_hosts_come_from_the_ssh_config(self):
        self.assertEqual(self.c.get("/api/remote/hosts").json(), {"aliases": ["rocco", "gpu1", "gpu6"], "patterns": ["gpu*"]})

    def test_no_ssh_config_is_no_machines(self):
        os.remove(os.path.join(self.home, ".ssh", "config"))
        self.assertEqual(self.c.get("/api/remote/hosts").json(), {"aliases": [], "patterns": []})

    def test_a_machine_not_in_the_config_is_refused(self):
        for host in ("gulf", "-oProxyCommand=x", "rocco;id"):
            r = self.c.post("/api/remote/check", json={"host": host, "folder": "~/lab"})
            self.assertEqual(r.status_code, 400, host)
            self.assertIn("not in your SSH config", r.json()["detail"])

    def test_check_asks_the_machine(self):
        folder = tempfile.mkdtemp()
        r = self.c.post("/api/remote/check", json={"host": "gpu13", "folder": folder}).json()
        self.assertEqual(r["host"], "gpu13")
        self.assertTrue(r["exists"])

    def test_connect_names_this_console_as_the_way_back(self):
        seen = {}

        def fake(host, folder, back, **kw):
            seen.update(host=host, folder=folder, back=back)
            return connect.Connection(host, folder, back, ssh=FAKE)
        real, connect.connect = connect.connect, fake
        try:
            r = self.c.post("/api/remote/connect", json={"host": "rocco"})
        finally:
            connect.connect = real
        self.assertEqual(r.status_code, 200)
        self.assertEqual(seen["folder"], "~/traceharness-lab")
        self.assertRegex(seen["back"], r"^http://127\.0\.0\.1:[0-9]+$")
        self.assertEqual(r.json()["state"], "connecting")

    def test_status_and_disconnect(self):
        self.assertEqual(self.c.get("/api/remote/status").json(), {"connections": []})
        self.assertEqual(self.c.get("/api/remote/status", params={"id": "nope"}).status_code, 404)
        self.assertEqual(self.c.post("/api/remote/disconnect", json={"id": "nope"}).json(), {"stopped": False})

    def test_a_console_on_another_machine_does_not_connect_further(self):
        mode.enable("rocco", tempfile.mkdtemp(), None)
        self.assertEqual(self.c.get("/api/remote/hosts").status_code, 404)
        self.assertEqual(self.c.post("/api/remote/check", json={"host": "rocco"}).status_code, 403)

    def test_a_folder_with_a_newline_is_refused(self):
        r = self.c.post("/api/remote/check", json={"host": "rocco", "folder": "~/lab\nrm -rf ~"})
        self.assertEqual(r.status_code, 400)


class CliTest(unittest.TestCase):
    def test_it_takes_a_machine_and_a_folder(self):
        a = cli.parser().parse_args(["rocco", "--folder", "/scratch/x"])
        self.assertEqual((a.host, a.folder), ("rocco", "/scratch/x"))
        self.assertEqual(cli.parser().parse_args(["rocco"]).folder, "~/traceharness-lab")


if __name__ == "__main__":
    unittest.main()
