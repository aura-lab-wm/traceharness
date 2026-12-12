"""Pausing a GPU job on a machine and starting it again (traceharness/remote/pause_job.py, docs/REMOTE.md).

The script runs here against a stand-in /proc made of files, shaped like a real run: a scheduler that starts a
round script, which starts a model server and a relay. Its process numbers are above any real one, so a signal
it sends reaches nothing. Starting a job again runs a real, harmless command.
"""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

SCRIPT = os.path.join(LAB, "traceharness", "remote", "pause_job.py")
ME = os.getuid()
BASE = 9_100_000          # above every real pid (Linux allows at most 4,194,304)


class FakeMachine:
    def __init__(self, root):
        self.root = root
        self.proc = os.path.join(root, "proc")
        self.home = os.path.join(root, "home")
        os.makedirs(self.proc)
        os.makedirs(self.home)

    def add(self, pid, ppid, words, uid=ME, started="5000", cwd=None, env=None, out=None, err=None):
        d = os.path.join(self.proc, str(pid))
        os.makedirs(os.path.join(d, "fd"))
        name = os.path.basename(words[0])[:15]
        fields = ["S", str(ppid)] + ["0"] * 17 + [started] + ["0"] * 5
        with open(os.path.join(d, "stat"), "w") as f:
            f.write("%d (%s) %s\n" % (pid, name, " ".join(fields)))
        with open(os.path.join(d, "status"), "w") as f:
            f.write("Name:\t%s\nUid:\t%d\t%d\t%d\t%d\n" % (name, uid, uid, uid, uid))
        with open(os.path.join(d, "cmdline"), "wb") as f:
            f.write(b"\0".join(w.encode() for w in words) + b"\0")
        with open(os.path.join(d, "environ"), "wb") as f:
            f.write(b"\0".join(("%s=%s" % kv).encode() for kv in (env or {}).items()) + b"\0")
        if cwd:
            os.symlink(cwd, os.path.join(d, "cwd"))
        if out:
            os.symlink(out, os.path.join(d, "fd", "1"))
        if err:
            os.symlink(err, os.path.join(d, "fd", "2"))
        return {"pid": pid, "started": started, "words": words}

    def run(self, *args, me=None):
        env = dict(os.environ, TRACEHARNESS_PROC=self.proc, HOME=self.home, TRACEHARNESS_PAUSE_GRACE="0")
        if me is not None:
            env["TRACEHARNESS_PAUSE_SELF"] = str(me)          # the script's own process, as /proc would show it
        r = subprocess.run([sys.executable, SCRIPT, *map(str, args)], capture_output=True, text=True, env=env, timeout=60)
        self.last_output = r.stdout
        return json.loads(r.stdout.strip().splitlines()[-1])


def listed(words):
    return " ".join(os.path.basename(w) if w.startswith("/") else w for w in words)[:120]


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = FakeMachine(self.tmp)
        self.work = os.path.join(self.tmp, "work")
        os.makedirs(self.work)
        self.round_log = self.file("round.log", "round 3 started\nslot 0 begin")      # no newline at the end
        self.server_log = self.file("server.log", "llama ready\n")
        self.jsonl = self.file("events.jsonl", '{"a": 1}\n')
        m, w = self.m, self.work
        m.add(BASE + 1, 1, ["/usr/lib/systemd/systemd", "--user"])
        m.add(BASE + 10, 1, ["bash", "-c", "nohup python3 -I gpu_sched.py jobs.json &"], cwd=self.m.home)
        self.sched = m.add(BASE + 11, BASE + 10, ["python3", "-I", "/home/me/scripts/gpu_sched.py", "/home/me/scripts/jobs.json"],
                           cwd=self.m.home, env={"PATH": "/usr/bin:/bin", "HF_TOKEN": "hf_secretvalue123", "CUDA_VISIBLE_DEVICES": ""},
                           out="/dev/null", err="/dev/null")
        m.add(BASE + 12, BASE + 11, ["bash", "-c", "bash round.sh GPU-x 8 >> round.log"], cwd=w)
        m.add(BASE + 13, BASE + 12, ["bash", "/home/me/round.sh", "GPU-x", "8"], cwd=w, out=self.round_log, err=self.round_log)
        self.server = m.add(BASE + 14, BASE + 13, ["/opt/llama/bin/llama-server", "-m", "/models/q.gguf", "--port", "8080"],
                            started="7777", cwd=w, out=self.server_log, err=self.jsonl)
        m.add(BASE + 15, BASE + 13, ["python3", "-m", "relay", "--port", "8095"], cwd=w)
        m.add(BASE + 16, BASE + 13, ["python3", "-m", "other_users_helper"], uid=ME + 4242)      # not yours: never stopped
        m.add(BASE + 20, BASE + 30, ["claude", "--continue"])
        m.add(BASE + 40, 1, ["python3", "-I", "other_job.py"])                                    # another run of yours

    def file(self, name, text):
        path = os.path.join(self.work, name)
        with open(path, "w") as f:
            f.write(text)
        return path

    def read(self, path):
        with open(path) as f:
            return f.read()

    def args(self, job=None):
        job = job or self.server
        return job["pid"], job["started"], listed(job["words"])


class PreviewTest(Case):
    def test_a_server_in_a_scheduled_run_belongs_to_the_scheduler_not_to_the_bash_c_wrappers(self):
        got = self.m.run("preview", *self.args())
        self.assertEqual(got["job"]["pid"], BASE + 14)
        self.assertIn("gpu_sched.py", got["run"]["cmd"])
        self.assertEqual(got["run"]["pid"], BASE + 11)
        self.assertEqual(got["run"]["processes"], 5)          # scheduler, wrapper, round, server, relay: not the other user's
        self.assertEqual(got["process_alone"], 1)
        self.assertEqual(got["logs"], [self.server_log, self.round_log])     # the .jsonl output is not a log to write into

    def test_a_job_on_its_own_has_no_run(self):
        alone = self.m.add(BASE + 60, BASE + 1, ["/opt/llama/bin/llama-server", "-m", "x.gguf"], cwd=self.work)
        self.assertIsNone(self.m.run("preview", *self.args(alone))["run"])

    def test_a_job_that_changed_or_is_not_yours_is_refused(self):
        pid, _started, cmd = self.args()
        self.assertIn("ended or changed", self.m.run("preview", pid, "1", cmd)["error"])
        self.assertIn("ended or changed", self.m.run("preview", pid, "7777", "something else")["error"])
        theirs = self.m.add(BASE + 70, 1, ["llama-server"], uid=ME + 1)
        self.assertIn("ended or changed", self.m.run("preview", *self.args(theirs))["error"])


class EdgeTest(Case):
    def test_an_ssh_session_title_is_where_a_run_ends_not_part_of_it(self):
        for title in ("sshd: me@notty", "sshd-session: me@pts/0", "slurmstepd: [12.0]"):
            with self.subTest(title=title):
                sess = BASE + 300 + len(title)
                self.m.add(sess, BASE + 1, [title])
                helper = self.m.add(sess + 1, sess, ["python3", "-m", "traceharness", "serve", "--uds", "/tmp/x.sock"], cwd=self.work)
                server = self.m.add(sess + 2, sess + 1, ["ollama", "serve"], cwd=self.work)
                got = self.m.run("preview", *self.args(server))
                self.assertEqual(got["run"]["pid"], helper["pid"], got)

    def test_a_run_that_holds_this_connection_is_refused_and_nothing_stops(self):
        # the pause script itself runs under the scheduler: stopping the run would stop the script
        self.m.add(BASE + 500, BASE + 11, ["bash", "-c", "python3 -c ..."])
        got = self.m.run("pause", *self.args(), 1, "1", me=BASE + 500)
        self.assertIn("holds your connection", got["error"])
        self.assertFalse(os.path.exists(os.path.join(self.m.home, ".traceharness-remote", "paused")))

    def test_a_parent_that_started_after_its_child_is_a_reused_number_not_its_parent(self):
        self.m.add(BASE + 600, BASE + 1, ["python3", "new_job.py"], started="99999")
        late = self.m.add(BASE + 601, BASE + 600, ["llama-server", "-m", "x.gguf"], started="5000", cwd=self.work)
        self.assertIsNone(self.m.run("preview", *self.args(late))["run"])

    def test_the_run_paused_is_the_run_that_was_shown(self):
        pid, started, cmd = self.args()
        got = self.m.run("pause", pid, started, cmd, 1, "1", BASE + 11, "1")       # not the scheduler's start time
        self.assertIn("changed since", got["error"])
        shown = self.m.run("preview", pid, started, cmd)["run"]
        ok = self.m.run("pause", pid, started, cmd, 1, "1", shown["pid"], shown["started"])
        self.assertIn("paused", ok)

    def test_only_files_that_look_like_logs_get_the_note(self):
        tsv = self.file("table.tsv", "a\tb\n")
        nohup = self.file("nohup.out", "")
        job = self.m.add(BASE + 700, BASE + 1, ["python3", "gen.py"], cwd=self.work, out=tsv, err=nohup)
        self.m.run("pause", *self.args(job), 0, "1")
        self.assertEqual(self.read(tsv), "a\tb\n")
        self.assertIn("[TraceHarness ", self.read(nohup))

    def test_a_claude_folder_that_cannot_be_written_does_not_stop_the_pause(self):
        with open(os.path.join(self.m.home, ".claude"), "w") as f:
            f.write("not a folder")
        got = self.m.run("pause", *self.args(), 1, "1")
        self.assertEqual(got["paused"]["stopped"], 5)


class PauseTest(Case):
    def record(self, rid):
        return json.loads(self.read(os.path.join(self.m.home, ".traceharness-remote", "paused", rid + ".json")))

    def test_pausing_the_run_stops_its_processes_saves_how_to_start_it_and_says_why_where_its_owner_looks(self):
        got = self.m.run("pause", *self.args(), 1, "1")["paused"]
        self.assertEqual((got["scope"], got["gpus"], got["stopped"]), ("run", [1], 5))
        self.assertIn("gpu_sched.py", got["root"])
        # the environment is kept on the machine, and never printed
        self.assertNotIn("hf_secretvalue123", self.m.last_output)
        rec = self.record(got["id"])
        self.assertEqual(rec["root"]["env"]["HF_TOKEN"], "hf_secretvalue123")
        self.assertEqual((rec["root"]["cwd"], rec["root"]["stdout"]), (self.m.home, "/dev/null"))
        self.assertEqual(sorted(rec["stopped"]), [BASE + 11, BASE + 12, BASE + 13, BASE + 14, BASE + 15])
        folder = os.path.join(self.m.home, ".traceharness-remote", "paused")
        self.assertEqual(stat.S_IMODE(os.stat(folder).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(os.path.join(folder, got["id"] + ".json")).st_mode), 0o600)
        # the job's own logs: one line each, on its own line, nothing before it changed
        round_text = self.read(self.round_log)
        self.assertTrue(round_text.startswith("round 3 started\nslot 0 begin\n[TraceHarness "), round_text)
        self.assertIn("Paused on purpose by TraceHarness to free GPU 1 for a TraceHarness run", round_text)
        self.assertEqual(self.read(self.server_log).count("[TraceHarness "), 1)
        self.assertEqual(self.read(self.jsonl), '{"a": 1}\n')
        paused_log = self.read(os.path.join(self.m.home, ".traceharness-remote", "paused.log"))
        self.assertIn("To start it yourself: cd %s && python3 -I /home/me/scripts/gpu_sched.py" % self.m.home, paused_log)
        # every Claude Code session on the machine is told where to look, once
        claude = os.path.join(self.m.home, ".claude", "CLAUDE.md")
        self.assertIn("~/.traceharness-remote/paused.log", self.read(claude))
        self.m.run("pause", *self.args(), 0, "1")
        self.assertEqual(self.read(claude).count("traceharness-remote/paused.log"), 1)

    def test_an_existing_claude_md_keeps_what_it_had(self):
        claude = os.path.join(self.m.home, ".claude", "CLAUDE.md")
        os.makedirs(os.path.dirname(claude))
        with open(claude, "w") as f:
            f.write("# my rules\nAlways run the tests.")
        self.m.run("pause", *self.args(), 1, "0")
        text = self.read(claude)
        self.assertTrue(text.startswith("# my rules\nAlways run the tests.\nA GPU job that stopped"), text)

    def test_pausing_only_the_process_stops_that_process(self):
        got = self.m.run("pause", *self.args(), 0, "0,1")["paused"]
        self.assertEqual((got["scope"], got["stopped"], got["gpus"]), ("process", 1, [0, 1]))
        self.assertIn("llama-server", got["root"])
        self.assertIn("free GPUs 0, 1", self.read(self.server_log))

    def test_the_list_carries_no_environment(self):
        self.m.run("pause", *self.args(), 1, "1")
        got = self.m.run("list")["paused"]
        self.assertEqual(len(got), 1)
        self.assertNotIn("env", got[0])
        self.assertNotIn("hf_secretvalue123", self.m.last_output)


class ResumeTest(Case):
    def paused_marker_job(self):
        """A pause whose command, when started, writes where it ran and an environment value into a file."""
        mark = os.path.join(self.tmp, "started.txt")
        code = "import os; open(os.environ['MARK'], 'w').write(os.getcwd() + '|' + os.environ['WHO'])"
        job = self.m.add(BASE + 80, BASE + 1, [sys.executable, "-c", code], cwd=self.work,
                         env={"MARK": mark, "WHO": "the-scheduler", "PATH": os.environ.get("PATH", "")},
                         out=self.round_log, err=self.round_log)
        rid = self.m.run("pause", *self.args(job), 0, "1")["paused"]["id"]
        shutil.rmtree(os.path.join(self.m.proc, str(BASE + 80)))           # it stopped
        return rid, mark

    def wait_for(self, path):
        for _ in range(100):
            if os.path.exists(path) and self.read(path):
                return self.read(path)
            import time
            time.sleep(0.05)
        return None

    def test_resume_starts_the_same_command_in_the_same_folder_with_the_same_environment_once(self):
        rid, mark = self.paused_marker_job()
        got = self.m.run("resume", rid)["resumed"]
        self.assertTrue(got["resumed_pid"])
        self.assertEqual(self.wait_for(mark), os.path.realpath(self.work) + "|the-scheduler")
        self.assertIn("Started again after the pause by TraceHarness", self.read(self.round_log))
        os.remove(mark)
        again = self.m.run("resume", rid)["resumed"]                         # a second Resume starts nothing
        self.assertEqual(again["resumed_pid"], got["resumed_pid"])
        import time
        time.sleep(0.5)
        self.assertFalse(os.path.exists(mark))

    def test_the_command_starts_again_under_its_own_name_so_whatever_watches_for_it_still_finds_it(self):
        mark = os.path.join(self.tmp, "argv0.txt")
        name = os.path.basename(sys.executable)
        code = "import os, sys; open(os.environ['MARK'], 'w').write(sys.orig_argv[0])"
        job = self.m.add(BASE + 85, BASE + 1, [name, "-c", code], cwd=self.work,
                         env={"MARK": mark, "PATH": os.path.dirname(sys.executable)})
        rid = self.m.run("pause", *self.args(job), 0, "1")["paused"]["id"]
        shutil.rmtree(os.path.join(self.m.proc, str(BASE + 85)))
        self.m.run("resume", rid)
        self.assertEqual(self.wait_for(mark), name)            # found on the job's own PATH, still called by its name

    def test_a_job_already_started_again_by_hand_is_not_started_twice(self):
        rid, mark = self.paused_marker_job()
        words = json.loads(self.read(os.path.join(self.m.home, ".traceharness-remote", "paused", rid + ".json")))["root"]["words"]
        self.m.add(BASE + 90, BASE + 1, words, cwd=self.work)            # the same command, in the same folder
        got = self.m.run("resume", rid)
        self.assertTrue(got["already"])
        self.assertEqual(got["resumed"]["resumed_pid"], BASE + 90)
        import time
        time.sleep(0.5)
        self.assertFalse(os.path.exists(mark))

    def test_the_environment_is_erased_once_the_job_is_back(self):
        rid, mark = self.paused_marker_job()
        self.m.run("resume", rid)
        self.wait_for(mark)
        text = self.read(os.path.join(self.m.home, ".traceharness-remote", "paused", rid + ".json"))
        self.assertNotIn("the-scheduler", text)

    def test_two_resumes_at_once_start_one_copy(self):
        rid, mark = self.paused_marker_job()
        lock = os.path.join(self.m.home, ".traceharness-remote", "paused", rid + ".lock")
        open(lock, "w").close()                          # another Resume is starting it right now
        self.assertIn("being started again", self.m.run("resume", rid)["error"])
        import time
        time.sleep(0.4)
        self.assertFalse(os.path.exists(mark))

    def test_the_same_command_in_another_folder_is_not_the_paused_job(self):
        rid, mark = self.paused_marker_job()
        words = json.loads(self.read(os.path.join(self.m.home, ".traceharness-remote", "paused", rid + ".json")))["root"]["words"]
        self.m.add(BASE + 91, BASE + 1, words, cwd=self.m.home)
        self.assertNotIn("already", self.m.run("resume", rid))
        self.assertTrue(self.wait_for(mark))

    def test_a_pause_that_is_not_there_and_forget(self):
        self.assertIn("not on this machine", self.m.run("resume", "p20261212-104100-12")["error"])
        self.assertIn("not on this machine", self.m.run("resume", "../../etc/passwd")["error"])
        self.assertIn("not on this machine", self.m.run("resume", "p20261212-104100-12\n")["error"])
        rid, _mark = self.paused_marker_job()
        self.assertTrue(self.m.run("forget", rid)["forgot"])
        self.assertEqual(self.m.run("list")["paused"], [])
        self.assertIn("was dropped; it was not started again", self.read(os.path.join(self.m.home, ".traceharness-remote", "paused.log")))


class RouteTest(unittest.TestCase):
    def setUp(self):
        from unittest import mock
        from fastapi.testclient import TestClient
        from traceharness.backend import app as A
        from traceharness.remote import api, pause
        self.mock, self.pause = mock, pause
        self.client = TestClient(A.app)
        p = mock.patch.object(api, "_hosts", return_value={"aliases": ["rocco"], "patterns": []})
        p.start()
        self.addCleanup(p.stop)

    def post(self, path, body):
        return self.client.post(path, json=body, headers={"Origin": "http://testserver"})

    def test_each_request_reaches_the_machine_with_the_job_as_listed(self):
        seen = []

        def fake_run(cmd, **kw):
            import shlex
            words = shlex.split(cmd[-1])            # over ssh the command is one quoted line, read as the machine reads it
            self.assertEqual(words[:2], ["python3", "-c"])
            seen.append(words[3:])
            return subprocess.CompletedProcess(cmd, 0, json.dumps({"ok": True}), "")
        job = {"host": "rocco", "pid": 4242, "started": "123", "cmd": "llama-server -m q.gguf"}
        with self.mock.patch.object(self.pause.subprocess, "run", fake_run):
            self.assertEqual(self.post("/api/remote/machine/pause/preview", job).json(), {"ok": True})
            self.post("/api/remote/machine/pause", dict(job, whole=False, gpus=[1, 0, 1]))
            self.post("/api/remote/machine/pause", dict(job, whole=True, gpus=[1], root_pid=4200, root_started="99"))
            self.post("/api/remote/machine/paused", {"host": "rocco"})
            self.post("/api/remote/machine/resume", {"host": "rocco", "id": "p20261212-104100-4242"})
        self.assertEqual(seen[0], ["preview", "4242", "123", "llama-server -m q.gguf"])
        self.assertEqual(seen[1], ["pause", "4242", "123", "llama-server -m q.gguf", "0", "0,1"])
        self.assertEqual(seen[2], ["pause", "4242", "123", "llama-server -m q.gguf", "1", "1", "4200", "99"])   # the run shown
        self.assertEqual(seen[3], ["list"])
        self.assertEqual(seen[4], ["resume", "p20261212-104100-4242"])

    def test_what_cannot_be_a_job_a_gpu_or_a_pause_is_refused_before_anything_is_sent(self):
        with self.mock.patch.object(self.pause.subprocess, "run") as run:
            base = {"host": "rocco", "pid": 4242, "started": "123", "cmd": "x"}
            self.assertEqual(self.post("/api/remote/machine/pause", dict(base, pid=1)).status_code, 400)
            self.assertEqual(self.post("/api/remote/machine/pause", dict(base, cmd="x\ny")).status_code, 400)
            self.assertEqual(self.post("/api/remote/machine/pause", dict(base, gpus=[99])).status_code, 400)
            self.assertEqual(self.post("/api/remote/machine/pause", dict(base, host="nowhere")).status_code, 400)
            self.assertIn("not a pause", self.post("/api/remote/machine/resume", {"host": "rocco", "id": "../x"}).json()["error"])
            self.assertIn("not a pause", self.post("/api/remote/machine/forget", {"host": "rocco", "id": "p1"}).json()["error"])
        run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
