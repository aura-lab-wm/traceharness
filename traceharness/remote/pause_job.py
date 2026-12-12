"""Pause a GPU job of yours on this machine, so its GPU is free for a TraceHarness run, and start it again later.

  python3 pause_job.py preview PID STARTED CMD          what would be stopped, and what would start it again
  python3 pause_job.py pause PID STARTED CMD WHOLE GPUS  stop it (WHOLE: 1 the run it belongs to, 0 only that process)
  python3 pause_job.py list                             the pauses on this machine
  python3 pause_job.py resume ID                        start it again: same command, folder and environment
  python3 pause_job.py forget ID                        drop a pause without starting anything

Runs on the machine (TraceHarness sends this file over ssh) and prints one JSON line. A pause is a file in
~/.traceharness-remote/paused/ holding what starting it again needs; the environment stays on this machine, and
nothing printed carries it. The job's own log files, ~/.traceharness-remote/paused.log, and ~/.claude/CLAUDE.md
(which Claude Code reads) say that the stop was on purpose and where to look, so nobody hunts for a crash.

Linux only: a job is read from /proc (TRACEHARNESS_PROC points elsewhere in tests).
"""
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time

PROC = os.environ.get("TRACEHARNESS_PROC", "/proc")
HOME = os.path.expanduser("~")
DIR = os.path.join(HOME, ".traceharness-remote")
PAUSED = os.path.join(DIR, "paused")
LOG = os.path.join(DIR, "paused.log")
CLAUDE_MD = os.path.join(HOME, ".claude", "CLAUDE.md")
CLAUDE_LINE = ("A GPU job that stopped may have been paused on purpose by TraceHarness: check "
               "~/.traceharness-remote/paused.log before treating it as a crash.")
ME = os.getuid()
GRACE_S = float(os.environ.get("TRACEHARNESS_PAUSE_GRACE", "10"))     # seconds after SIGTERM before SIGKILL
ID_RE = re.compile(r"p\d{8}-\d{6}-\d{1,9}")
# where a job's run ends going up: what logged you in or holds your session is not part of a job
BOUNDARY = {"sshd", "systemd", "login", "init", "su", "sudo", "tmux", "tmux: server", "screen", "SCREEN", "claude",
            "node", "code", "code-server", "(sd-pam)", "dbus-daemon", "conmon", "containerd-shim", "cron", "crond",
            "sbatch", "slurmstepd"}
SHELLS = {"bash", "sh", "zsh", "fish", "dash", "ksh", "tcsh", "csh"}
LOG_LIKE = (".log", ".out", ".err")               # a note goes only where a person reads output: never into data
SELF = int(os.environ.get("TRACEHARNESS_PAUSE_SELF") or os.getpid())    # tests stand in for this process


def say(obj):
    print(json.dumps(obj))
    sys.exit(0)


def _read(path, binary=False):
    try:
        with open(path, "rb" if binary else "r") as f:
            return f.read()
    except (OSError, ValueError):
        return None


def info(pid):
    """{pid, uid, ppid, started, words, state} of a process, or None when it is gone."""
    base = os.path.join(PROC, str(pid))
    stat = _read(os.path.join(base, "stat"))
    status = _read(os.path.join(base, "status")) or ""
    if not stat or ")" not in stat:
        return None
    fields = stat.rsplit(")", 1)[1].split()
    if len(fields) < 20 or fields[0] == "Z":
        return None
    uid = next((int(line.split()[1]) for line in status.splitlines() if line.startswith("Uid:")), None)
    raw = _read(os.path.join(base, "cmdline"), binary=True) or b""
    words = [w.decode("utf-8", "replace") for w in raw.split(b"\0") if w]
    return {"pid": int(pid), "uid": uid, "ppid": int(fields[1]), "started": fields[19], "words": words,
            "state": fields[0]}


def short(words):
    return " ".join(words)[:400]


def listed(words):
    """A command as the machine's page lists it (machine.py: short): a job is paused only if it is still that one."""
    return " ".join(os.path.basename(w) if w.startswith("/") else w for w in words)[:120]


def name_of(words):
    return os.path.basename(words[0]).lstrip("-") if words else ""


def titled(words):
    """A process that renamed itself (`sshd: me@notty`, `slurmstepd: [12.0]`) shows a title, not a program."""
    return bool(words) and (":" in words[0] or " " in words[0])


def boundary(p):
    if p is None or p["uid"] != ME or not p["words"]:
        return True
    words = p["words"]
    if words[0].startswith("-") or titled(words) or name_of(words) in BOUNDARY or ".vscode-server" in words[0]:
        return True
    return name_of(words) in SHELLS and len(words) == 1            # a shell you type into


def inline_shell(p):
    """`bash -c "..."`: a one-off wrapper, not something to start again."""
    return name_of(p["words"]) in SHELLS and "-c" in p["words"][1:3]


def _ticks(p):
    try:
        return int(p["started"])
    except (TypeError, ValueError):
        return None


def chain(pid):
    """The job, then each parent of yours up to what holds your session."""
    out = [info(pid)]
    while out[-1] is not None:
        parent = out[-1]["ppid"]
        if parent <= 1:
            return out
        p = info(parent)
        if boundary(p):
            return out
        child, mine = _ticks(out[-1]), _ticks(p)
        if child is not None and mine is not None and mine > child:     # started after its child: a reused number
            return out
        out.append(p)
    return out[:-1]


def own_line():
    """This script and its parents: never stopped, whatever run they sit in."""
    out, pid = set(), SELF
    while pid > 1 and pid not in out:
        out.add(pid)
        p = info(pid)
        if p is None:
            break
        pid = p["ppid"]
    return out


def everyone():
    out = []
    for name in os.listdir(PROC):
        if name.isdigit():
            p = info(name)
            if p is not None and p["uid"] == ME:
                out.append(p)
    return out


def tree(root, procs):
    """root and every process of yours under it."""
    kids = {}
    for p in procs:
        kids.setdefault(p["ppid"], []).append(p)
    out, todo = [], [root]
    while todo:
        p = todo.pop()
        out.append(p)
        todo.extend(kids.get(p["pid"], []))
    return out


def _link(pid, what):
    try:
        return os.readlink(os.path.join(PROC, str(pid), what))
    except OSError:
        return None


def environ(pid):
    raw = _read(os.path.join(PROC, str(pid), "environ"), binary=True) or b""
    env = {}
    for item in raw.split(b"\0"):
        key, sep, value = item.decode("utf-8", "replace").partition("=")
        if sep and key:
            env[key] = value
    return env


def log_files(procs):
    """The plain-text files these processes write their output to: where their owner looks first."""
    seen = []
    for p in procs:
        for fd in ("fd/1", "fd/2"):
            path = _link(p["pid"], fd)
            if not path or not path.startswith("/") or path in seen:
                continue
            name = os.path.basename(path).lower()
            if not (name.endswith(LOG_LIKE) or "log" in name):
                continue
            try:
                if os.path.isfile(path) and os.stat(path).st_uid == ME and os.access(path, os.W_OK):
                    seen.append(path)
            except OSError:
                pass
    return seen


def pick(pid, started, cmd, whole, shown_root=None):
    """(job, root, members to stop, chain) for a listed job, or an error sentence. `shown_root`: (pid, start) of the
    run the page showed, which must still be the run."""
    job = info(pid)
    if job is None or job["uid"] != ME or job["started"] != started or listed(job["words"]) != cmd:
        return "That job has already ended or changed; refresh the page."
    line = chain(pid)
    root = job
    if whole:
        # the run is the topmost of your programs above the job; `bash -c` wrappers are not started again
        tops = [p for p in line if not inline_shell(p)]
        root = tops[-1] if tops else job
        if shown_root is not None and (root["pid"], root["started"]) != shown_root:
            return "What this job belongs to changed since you looked; open Pause again."
    mine = own_line()
    if root["pid"] in mine:
        return ("This run holds your connection to the machine, so pausing all of it would cut that connection: "
                "pause only the process.")
    members = [p for p in tree(root, everyone()) if p["pid"] not in mine]
    return job, root, members, line


def note_line(text):
    return "[TraceHarness %s] %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), text)


def append(path, text):
    """Add one line at the end, on a line of its own."""
    ends = True
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            if f.tell():
                f.seek(-1, 2)
                ends = f.read(1) == b"\n"
    except OSError:
        pass
    try:
        with open(path, "a") as f:
            f.write(("" if ends else "\n") + text + "\n")
        return True
    except OSError:
        return False


def tell_claude():
    """One line in ~/.claude/CLAUDE.md, once: every Claude Code session on this machine reads it. A note it cannot
    write never stops the pause."""
    have = _read(CLAUDE_MD) or ""
    if "traceharness-remote/paused.log" in have:
        return False
    try:
        os.makedirs(os.path.dirname(CLAUDE_MD), exist_ok=True)
    except OSError:
        return False
    return append(CLAUDE_MD, CLAUDE_LINE)


def log_pause(text):
    """paused.log, readable by you only: it names the commands of your jobs."""
    try:
        os.makedirs(DIR, mode=0o700, exist_ok=True)
        os.close(os.open(LOG, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600))
    except OSError:
        return
    append(LOG, text)


def gpu_words(gpus):
    return ("GPU " if len(gpus) == 1 else "GPUs ") + ", ".join(str(g) for g in gpus) if gpus else "a GPU"


def stop(members):
    """SIGTERM, then SIGKILL after the grace; each signal only to a process that is still the one listed. The number
    of processes still there once the GPU memory should have been given back."""
    for p in members:
        if _same(p):
            try:
                os.kill(p["pid"], signal.SIGTERM)
            except OSError:
                pass
    deadline = time.time() + GRACE_S
    while time.time() < deadline and any(_same(p) for p in members):
        time.sleep(0.2)
    for p in members:
        if _same(p):
            try:
                os.kill(p["pid"], signal.SIGKILL)
            except OSError:
                pass
    deadline = time.time() + min(GRACE_S, 5)
    while time.time() < deadline and any(_same(p) for p in members):
        time.sleep(0.2)
    return sum(1 for p in members if _same(p))


def _same(p):
    now = info(p["pid"])
    return now is not None and now["started"] == p["started"] and now["uid"] == ME


def _save(rec):
    os.makedirs(PAUSED, mode=0o700, exist_ok=True)
    os.chmod(PAUSED, 0o700)
    path = os.path.join(PAUSED, rec["id"] + ".json")
    tmp = path + ".part"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(rec, f, indent=1)
    os.replace(tmp, path)


def _load(rid):
    if not ID_RE.fullmatch(rid or ""):
        return None
    raw = _read(os.path.join(PAUSED, rid + ".json"))
    try:
        rec = json.loads(raw) if raw else None
    except ValueError:
        return None
    return rec if isinstance(rec, dict) else None


def shown(rec):
    """What TraceHarness is told about a pause: never the environment."""
    root = rec.get("root") or {}
    return {"id": rec.get("id"), "paused_at": rec.get("paused_at"), "gpus": rec.get("gpus") or [], "scope": rec.get("scope"),
            "job": (rec.get("job") or {}).get("cmd"), "root": short(root.get("words") or []), "cwd": root.get("cwd"),
            "stopped": len(rec.get("stopped") or []), "logs": rec.get("logs") or [],
            "resumed_at": rec.get("resumed_at"), "resumed_pid": rec.get("resumed_pid"), "error": rec.get("error")}


def preview(pid, started, cmd):
    got = pick(pid, started, cmd, True)
    if isinstance(got, str):
        say({"error": got})
    job, root, members, line = got
    alone = root["pid"] == job["pid"]
    say({"job": {"pid": job["pid"], "cmd": short(job["words"])},
         "run": None if alone else {"pid": root["pid"], "started": root["started"], "cmd": short(root["words"]),
                                     "processes": len(members), "cwd": _link(root["pid"], "cwd")},
         "process_alone": len(tree(job, everyone())),
         "logs": log_files(line), "claude_md": CLAUDE_MD})


def pause(pid, started, cmd, whole, gpus, shown_root=None):
    got = pick(pid, started, cmd, whole, shown_root)
    if isinstance(got, str):
        say({"error": got})
    job, root, members, line = got
    rid = "p%s-%d" % (time.strftime("%Y%m%d-%H%M%S"), job["pid"])
    out_link, err_link = _link(root["pid"], "fd/1"), _link(root["pid"], "fd/2")
    logs = log_files(line)        # the job's and every parent's output up to your session: where its owner looks
    rec = {"id": rid, "paused_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "gpus": gpus, "scope": "run" if whole else "process",
           "job": {"pid": job["pid"], "cmd": short(job["words"])},
           "root": {"pid": root["pid"], "started": root["started"], "words": root["words"], "cwd": _link(root["pid"], "cwd"),
                    "env": environ(root["pid"]), "stdout": out_link, "stderr": err_link},
           "stopped": [p["pid"] for p in members], "logs": logs, "resumed_at": None, "resumed_pid": None}
    _save(rec)                    # written before anything stops: a pause is never lost
    why = ("Paused on purpose by TraceHarness to free %s for a TraceHarness run: stopped %s. It starts again when "
           "that run's model stops (record ~/.traceharness-remote/paused/%s.json)." % (gpu_words(gpus), short(root["words"])[:160], rid))
    for path in logs:
        append(path, note_line(why))
    log_pause(note_line("%s To start it yourself: cd %s && %s" % (why, rec["root"]["cwd"] or HOME, short(root["words"]))))
    tell_claude()
    left = stop(members)
    out = shown(rec)
    if left:
        out["still_running"] = left
    say({"paused": out})


def listing():
    out = []
    for name in sorted(os.listdir(PAUSED)) if os.path.isdir(PAUSED) else []:
        if name.endswith(".json"):
            rec = _load(name[:-5])
            if rec and rec.get("id") == name[:-5] and isinstance(rec.get("root"), dict):
                out.append(shown(rec))
    say({"paused": out})


def _output(path, rid):
    if path == "/dev/null":
        return open(os.devnull, "a")
    if path and path.startswith("/") and os.path.isfile(path) and os.access(path, os.W_OK):
        return open(path, "a")
    return open(os.path.join(PAUSED, rid + ".out"), "a")       # it wrote to a terminal or a pipe that is gone


def resume(rid):
    rec = _load(rid)
    if rec is None:
        say({"error": "That pause is not on this machine any more."})
    if rec.get("resumed_at"):
        say({"resumed": shown(rec)})
    lock = os.path.join(PAUSED, rid + ".lock")
    try:
        os.close(os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    except FileExistsError:
        say({"error": "It is being started again already; refresh in a moment."})
    try:
        _resume(_load(rid) or rec)
    finally:
        try:
            os.remove(lock)
        except OSError:
            pass


def _resume(rec):
    rid = rec["id"]
    if rec.get("resumed_at"):
        say({"resumed": shown(rec)})
    root = rec["root"]
    words, env = root["words"], root.get("env") or {}
    # started again by hand in the meantime: the same command in the same folder. Not a second copy
    again = next((p for p in everyone() if p["words"] == words and _link(p["pid"], "cwd") == root.get("cwd")), None)
    if again is not None:
        rec.update(resumed_at=time.strftime("%Y-%m-%dT%H:%M:%S%z"), resumed_pid=again["pid"], error=None)
        rec["root"]["env"] = {}
        _save(rec)
        log_pause(note_line("%s was already running again (pid %d); nothing started." % (short(words)[:160], again["pid"])))
        say({"resumed": shown(rec), "already": True})
    exe = words[0] if "/" in words[0] else (shutil.which(words[0], path=env.get("PATH")) or words[0])
    cwd = root.get("cwd") if root.get("cwd") and os.path.isdir(root["cwd"]) else HOME
    try:
        out = _output(root.get("stdout"), rid)
        err = out if root.get("stderr") == root.get("stdout") else _output(root.get("stderr"), rid)
        # found on the job's own PATH, and still called by its own name: what watches for it by name finds it
        child = subprocess.Popen(words, executable=exe, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                                 start_new_session=True, close_fds=True)
    except OSError as e:
        rec["error"] = "It could not be started again: %s" % e
        _save(rec)
        say({"error": rec["error"]})
    rec.update(resumed_at=time.strftime("%Y-%m-%dT%H:%M:%S%z"), resumed_pid=child.pid, error=None)
    rec["root"]["env"] = {}            # back again: what it ran with is not kept any longer than needed
    _save(rec)
    said = note_line("Started again after the pause by TraceHarness (pid %d): %s" % (child.pid, short(words)[:160]))
    for path in rec.get("logs") or []:
        append(path, said)
    log_pause(said)
    say({"resumed": shown(rec)})


def forget(rid):
    rec = _load(rid)
    if rec is not None:
        os.remove(os.path.join(PAUSED, rid + ".json"))
        what = short(rec["root"]["words"])[:160]
        log_pause(note_line(("The record of the pause of %s was cleared; it had started again." if rec.get("resumed_at")
                               else "The pause of %s was dropped; it was not started again.") % what))
    say({"forgot": rec is not None})


def main(argv):
    if not os.path.isdir(os.path.join(PROC, "self")) and PROC == "/proc":
        say({"error": "Pausing a job needs a Linux machine: it reads /proc."})
    what = argv[0] if argv else ""
    if what in ("preview", "pause") and len(argv) >= 4 and argv[1].isdigit():
        if what == "preview":
            preview(int(argv[1]), argv[2], argv[3])
        whole = len(argv) > 4 and argv[4] == "1"
        gpus = [int(g) for g in (argv[5] if len(argv) > 5 else "").split(",") if g.isdigit()]
        shown_root = (int(argv[6]), argv[7]) if len(argv) > 7 and argv[6].isdigit() else None
        pause(int(argv[1]), argv[2], argv[3], whole, gpus, shown_root)
    if what == "list":
        listing()
    if what in ("resume", "forget") and len(argv) == 2:
        (resume if what == "resume" else forget)(argv[1])
    say({"error": "pause_job.py: unknown request"})


if __name__ == "__main__":
    main(sys.argv[1:])
