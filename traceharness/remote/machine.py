"""A machine's page (docs/REMOTE.md): what the machine has right now (its GPUs with the jobs on them, or its Apple chip,
or its CPU and memory), read by one script run over the user's ssh, or here for this computer.

Jobs of other users carry no name and no command: only that the memory is taken."""
from __future__ import annotations

import json
import subprocess
import sys
import threading

from traceharness.remote import models, serve
from traceharness.remote.connect import Tunnel, _free_port, _said
from traceharness.remote.serve import _get_json, tool_check
from traceharness.remote.ssh import _remote, ssh_args

HERE = "here"

# What the probe and Stop both need: a process's owner, start time and command, and what server it is.
HELPERS = r"""
import json, os, platform, re, shutil, signal, subprocess, sys, time
ME = os.getuid()
ENGINES = (("llama-server", "llama.cpp", 8080), ("vllm", "vllm", 8000), ("ollama", "ollama", 11434))

def run(args, timeout=20):
    try:
        r = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True,
                           timeout=timeout)
        return r.stdout if r.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired):
        return None

def num(x):
    x = (x or "").strip()
    return int(x) if re.match(r"^\d+$", x) else None

def etime(text):
    days, _, rest = text.strip().rpartition("-")
    parts = [int(p) for p in rest.split(":") if p.isdigit()]
    while len(parts) < 3:
        parts.insert(0, 0)
    return int(days or 0) * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2]

def proc(pid):
    # (uid, started, seconds, words): words only for our own processes; None when the process is gone
    if os.path.isdir("/proc/%d" % pid):
        try:
            uid = os.stat("/proc/%d" % pid).st_uid
            with open("/proc/%d/stat" % pid) as f:
                fields = f.read().rsplit(")", 1)[1].split()
            if fields[0] == "Z":
                return None
            ticks = int(fields[19])
            with open("/proc/uptime") as f:
                seconds = int(float(f.read().split()[0]) - ticks / os.sysconf("SC_CLK_TCK"))
            words = []
            if uid == ME:
                with open("/proc/%d/cmdline" % pid, "rb") as f:
                    words = [w.decode("utf-8", "replace") for w in f.read().split(b"\0") if w]
            return uid, str(ticks), max(0, seconds), words
        except (OSError, ValueError, IndexError):
            return None
    out = run(["ps", "-o", "uid=,state=,etime=,lstart=,command=", "-p", str(pid)])
    tokens = (out or "").split()
    if len(tokens) < 9 or num(tokens[0]) is None or tokens[1].startswith("Z"):
        return None
    uid = int(tokens[0])
    return uid, " ".join(tokens[3:8]), etime(tokens[2]), tokens[8:] if uid == ME else []

def environ(pid, key):
    try:
        with open("/proc/%d/environ" % pid, "rb") as f:
            for item in f.read().split(b"\0"):
                k, _, v = item.decode("utf-8", "replace").partition("=")
                if k == key:
                    return v
    except OSError:
        pass
    return None

def server(pid, words):
    head = [os.path.basename(w) for w in words[:3]]
    for name, engine, default in ENGINES:
        if any(name in h for h in head) or (engine == "vllm" and any(w.startswith("vllm.entrypoints") for w in words)):
            if engine == "ollama" and "serve" not in words:
                return None
            port = None
            for i, w in enumerate(words):
                if w == "--port" and i + 1 < len(words):
                    port = num(words[i + 1])
                elif w.startswith("--port="):
                    port = num(w.split("=", 1)[1])
            if port is None and engine == "ollama":
                port = num((environ(pid, "OLLAMA_HOST") or "").rpartition(":")[2])
            return {"engine": engine, "port": port or default}
    return None

def parent(pid):
    try:
        with open("/proc/%d/stat" % pid) as f:
            return int(f.read().rsplit(")", 1)[1].split()[1])
    except (OSError, ValueError, IndexError):
        return num(run(["ps", "-o", "ppid=", "-p", str(pid)]))

def server_of(pid, words):
    # the GPU memory of Ollama and vLLM is held by a child of the server: then the server is its parent
    found = server(pid, words)
    if found is None:
        up = parent(pid)
        p = proc(up) if up and up > 1 else None
        if p is not None and p[0] == ME:
            found = server(up, p[3])
    return found

def short(words):
    # paths cut to their last part, so the 120 characters show the program and its arguments
    return " ".join(os.path.basename(w) if w.startswith("/") else w for w in words)[:120]

def job(pid, mib):
    p = proc(pid)
    if p is None:
        return None
    uid, started, seconds, words = p
    mine = uid == ME
    return {"pid": pid, "mine": mine, "mib": mib, "seconds": seconds if mine else None,
            "started": started if mine else None, "cmd": short(words) if mine else None,
            "server": server_of(pid, words) if mine else None}

def ram():
    try:
        with open("/proc/meminfo") as f:
            info = dict(line.split(":", 1) for line in f)
        return num(info["MemTotal"].split()[0]) // 1024, num(info["MemAvailable"].split()[0]) // 1024
    except (OSError, KeyError, TypeError, ValueError):
        return None, None

"""

# One JSON line. argv[1:3] (tests only) stand in for platform.system() and platform.machine().
MACHINE_PROBE = HELPERS + r"""
system = sys.argv[1] if len(sys.argv) > 2 else platform.system()
arch = sys.argv[2] if len(sys.argv) > 2 else platform.machine()
out = {"kind": "cpu", "gpus": [], "apple": None,
       "cpu": {"cores": os.cpu_count() or 0, "ram_mib": ram()[0]},
       "engines": {"ollama": bool(shutil.which("ollama")), "llama_server": bool(shutil.which("llama-server"))}}
smi = shutil.which("nvidia-smi")
if smi:
    rows = run([smi, "--query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu",
                "--format=csv,noheader,nounits"]) or ""
    apps = run([smi, "--query-compute-apps=gpu_uuid,pid,used_memory", "--format=csv,noheader,nounits"]) or ""
    by_uuid = {}
    for line in apps.splitlines():
        parts = [x.strip() for x in line.split(",")]
        if len(parts) == 3 and num(parts[1]) is not None:
            by_uuid.setdefault(parts[0], []).append((int(parts[1]), num(parts[2])))
    for line in rows.splitlines():
        parts = [x.strip() for x in line.split(",")]
        if len(parts) < 6 or num(parts[0]) is None:
            continue
        total, used, util = (num(x) for x in parts[-3:])
        jobs = [j for j in (job(pid, mib) for pid, mib in by_uuid.get(parts[1], [])) if j]
        out["gpus"].append({"index": int(parts[0]), "uuid": parts[1], "name": ",".join(parts[2:-3]),
                            "total_mib": total, "used_mib": used,
                            "free_mib": total - used if total is not None and used is not None else None,
                            "util": util, "jobs": jobs})
    if out["gpus"]:
        out["kind"] = "nvidia"
elif system == "Darwin" and arch == "arm64":
    total = num(run(["sysctl", "-n", "hw.memsize"])) or 0
    chip = (run(["sysctl", "-n", "machdep.cpu.brand_string"]) or "Apple chip").strip()
    vm = run(["vm_stat"]) or ""
    size = num((re.search(r"page size of (\d+)", vm) or [None, "16384"])[1]) or 16384
    pages = dict((k.strip(), num(v.strip().rstrip("."))) for k, _, v in
                 (line.partition(":") for line in vm.splitlines()) if v)
    free = ((pages.get("Pages free") or 0) + (pages.get("Pages inactive") or 0)) * size
    jobs = []
    for line in (run(["ps", "-A", "-o", "pid=,uid=,command="]) or "").splitlines():
        parts = line.split()
        if len(parts) >= 3 and num(parts[1]) == ME and num(parts[0]) not in (None, os.getpid()):
            pid = int(parts[0])
            if server(pid, parts[2:]):
                j = job(pid, None)
                if j:
                    jobs.append(j)
    t, f = total // 2 ** 20, free // 2 ** 20
    out["kind"] = "apple"
    out["apple"] = {"chip": chip, "total_mib": t, "free_mib": f}
    out["gpus"] = [{"index": 0, "uuid": None, "name": chip, "total_mib": t, "used_mib": t - f, "free_mib": f,
                    "util": None, "jobs": jobs}]
print(json.dumps(out))
"""


CHANGED = "That job has already ended or changed; refresh the page."

# Stops one job of the user's: argv pid, start time and command as listed, then the seconds to wait after SIGTERM.
STOP_SCRIPT = HELPERS + r"""
pid, started, cmd, grace = int(sys.argv[1]), sys.argv[2], sys.argv[3], float(sys.argv[4])
p = proc(pid)
if p is None or p[0] != ME or p[1] != started or short(p[3]) != cmd:
    print(json.dumps({"error": "@CHANGED@"}))
    sys.exit(0)
try:
    os.kill(pid, signal.SIGTERM)
except OSError:
    print(json.dumps({"error": "@CHANGED@"}))
    sys.exit(0)
deadline = time.time() + grace
while time.time() < deadline and proc(pid) is not None:
    time.sleep(0.2)
p = proc(pid)
if p is not None and p[0] == ME and p[1] == started:      # still that job, not another that took its number
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
print(json.dumps({"stopped": True}))
""".replace("@CHANGED@", CHANGED)


# Is the server on a port a job of the user's (that pid, or its parent, as with vLLM's engine)? Every listener the
# tunnel could reach at 127.0.0.1:<port> must be the user's: on a shared machine any user can listen on a port, and
# runs must not send prompts to someone else's server.
OWNER = HELPERS + r"""
REACH = {"/proc/net/tcp": ("0100007F", "00000000"),
         "/proc/net/tcp6": ("0" * 32, "0000000000000000FFFF00000100007F")}

def mine(candidate):
    p = proc(candidate) if candidate and candidate > 1 else None
    return p is not None and p[0] == ME

def owned(pid, port):
    candidates = [c for c in (pid, parent(pid)) if mine(c)]
    if not candidates:
        return False
    if os.path.isdir("/proc/%d" % pid):
        socks = []
        for name, addrs in REACH.items():
            try:
                with open(name) as f:
                    rows = list(f)[1:]
            except OSError:
                continue
            for line in rows:
                parts = line.split()
                if len(parts) > 9 and parts[3] == "0A":
                    addr, _, hexport = parts[1].rpartition(":")
                    if int(hexport, 16) == port and addr.upper() in addrs:
                        socks.append((int(parts[7]), parts[9]))
        if not socks or any(uid != ME for uid, _ in socks):
            return False
        inodes = set(inode for _, inode in socks)
        for c in candidates:
            try:
                links = [os.readlink("/proc/%d/fd/%s" % (c, fd)) for fd in os.listdir("/proc/%d/fd" % c)]
            except OSError:
                continue
            if any(l.startswith("socket:[") and l[8:-1] in inodes for l in links):
                return True
        return False
    out = run(["lsof", "-n", "-P", "-iTCP:%d" % port, "-sTCP:LISTEN", "-F", "pun"]) or ""
    listeners, cur = [], {}
    for line in out.splitlines():
        if line[:1] == "p":
            cur = {"pid": num(line[1:]), "uid": None}
        elif line[:1] == "u":
            cur["uid"] = num(line[1:])
        elif line[:1] == "n" and line[1:].rsplit(":", 1)[0] in ("127.0.0.1", "*", "[::]", "[::ffff:127.0.0.1]"):
            listeners.append(dict(cur))
    return bool(listeners) and all(l["uid"] == ME for l in listeners) and \
        any(l["pid"] in candidates for l in listeners)
"""

PORT_OWNER = OWNER + r"""
print(json.dumps({"ok": owned(int(sys.argv[1]), int(sys.argv[2])),
                  "how": "proc" if os.path.isdir("/proc/self") else "lsof"}))
"""


def parse_machine(text: str) -> dict:
    """The probe's JSON line (a login banner before it is skipped)."""
    raw = _last_json(text)
    for key in ("kind", "gpus", "cpu", "engines"):
        if key not in raw:
            raise ValueError(f"the machine's answer has no {key}")
    return raw


def _cmd(host: str, ssh: str, script: str, *args: str) -> list[str]:
    if host == HERE:
        return [sys.executable, "-c", script, *args]
    return [*ssh_args(host, ssh), _remote("python3", "-c", script, *args)]


def _last_json(text: str) -> dict:
    line = next((x for x in reversed((text or "").splitlines()) if x.startswith("{")), None)
    if line is None:
        raise ValueError("the machine gave no answer TraceHarness could read")
    return json.loads(line)


def status(host: str, *, ssh: str = "ssh") -> dict:
    """What `host` has right now, or {host, error} with a sentence."""
    try:
        r = subprocess.run(_cmd(host, ssh, MACHINE_PROBE), capture_output=True, text=True, timeout=40, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"host": host, "error": f"{host} did not answer within 40 seconds."}
    if r.returncode != 0:
        return {"host": host, "error": _said(host, r.stderr, r.returncode)}
    try:
        return {**parse_machine(r.stdout), "host": host}
    except ValueError:
        return {"host": host, "error": f"{host} gave no answer TraceHarness could read."}


def stop_job(host: str, pid: int, started: str, cmd: str, *, ssh: str = "ssh", grace: float = 10) -> dict:
    """Stops one of the user's jobs if it is still the one listed: {stopped: True} or {error: sentence}."""
    try:
        r = subprocess.run(_cmd(host, ssh, STOP_SCRIPT, str(pid), started, cmd, str(grace)), capture_output=True,
                           text=True, timeout=grace + 40, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"error": f"{host} did not answer in time; refresh the page to see whether the job stopped."}
    if r.returncode != 0:
        return {"error": _said(host, r.stderr, r.returncode)}
    try:
        said = _last_json(r.stdout)
    except ValueError:
        return {"error": f"{host} gave no answer TraceHarness could read."}
    return {"stopped": True} if said.get("stopped") is True else {"error": CHANGED}


# --- Use it: a model a job of the user's already serves, reached through a tunnel; nothing there is stopped ---------

HOLD_READY = "traceharness forward ready"
# Holds the tunnel open while the server is still the user's: says it is ready, checks every 5 seconds, and leaves (so
# the tunnel closes and runs stop using it) when the server stops or is no longer theirs, when stdin closes, or after a
# minute with no heartbeat. argv: pid, port.
HOLD = OWNER + r"""
import select
pid, port = int(sys.argv[1]), int(sys.argv[2])
if not os.path.isdir("/proc/self") or not owned(pid, port):
    sys.exit(3)
print("@READY@", flush=True)
quiet = 0
while True:
    r, _, _ = select.select([sys.stdin], [], [], 5)
    if r:
        if not sys.stdin.readline():
            break
        quiet = 0
    else:
        quiet += 5
        if quiet >= 60:
            break
    if not owned(pid, port):
        break
""".replace("@READY@", HOLD_READY)
FIRST_FORWARD_PORT = 11700
_FORWARDS: dict[str, Forward] = {}


class Forward(Tunnel):
    def __init__(self, host: str, pid: int, port: int, ssh: str):
        super().__init__(host, (("tunnel", f"Reaching the server on port {port}"),
                                ("check", "Checking it can call tools")), ssh)
        self.pid, self.port, self.models = pid, port, []

    def as_dict(self) -> dict:
        return {"id": self.id, "host": self.host, "pid": self.pid, "port": self.port, "url": self.url,
                "models": list(self.models), "state": self.state, "error": self.error,
                "steps": [dict(s) for s in self.steps]}

    def _run(self) -> None:
        sid = "tunnel"
        self._step(sid, "doing")
        if self.host == HERE:
            self.url = f"http://127.0.0.1:{self.port}"
        else:
            local = _free_port(FIRST_FORWARD_PORT)
            args = [*ssh_args(self.host, self._ssh, extra=("-o", "ExitOnForwardFailure=yes", "-L",
                                                            f"127.0.0.1:{local}:127.0.0.1:{self.port}")),
                    _remote("python3", "-c", HOLD, str(self.pid), str(self.port))]
            if not self._launch(args, HOLD_READY, 30):
                return self._fail(sid, self._why(f"Could not open a tunnel to {self.host}."))
            self.url = f"http://127.0.0.1:{local}"
        self._step(sid, "done", self.url)
        sid = "check"
        self._step(sid, "doing")
        # The test call loads a model, so only what the server has loaded is tested: Ollama says which (/api/ps);
        # llama.cpp and vLLM list just what they serve.
        try:
            loaded = _get_json(self.url + "/api/ps", timeout=10).get("models")
            names = [m["name"] for m in loaded or [] if isinstance(m, dict) and m.get("name")]
            if not names:
                return self._fail(sid, f"Ollama on port {self.port} has no model loaded now. Serve a model from this "
                                       f"page instead, or load one there first.")
        except (OSError, ValueError, TypeError, AttributeError):
            try:
                listed = _get_json(self.url + "/v1/models", timeout=10).get("data") or []
                names = [m["id"] for m in listed if isinstance(m, dict) and m.get("id")]
            except (OSError, ValueError, TypeError, AttributeError):
                return self._fail(sid, f"Nothing on port {self.port} of {self.host} answered as an OpenAI-compatible "
                                       f"server.")
        ok, why = [], []
        for name in names:
            said = tool_check(self.url + "/v1", name, timeout=120)
            if said:
                why.append(said)
            else:
                ok.append(name)
        if not ok:
            return self._fail(sid, why[0] if why else "That server lists no model.")
        shown = {short_name(n): n for n in ok}
        self.models = list(shown)
        models.register(self.host, self.url + "/v1", list(shown), api=shown)
        self.state = "ready"
        self._step(sid, "done", ", ".join(ok))
        threading.Thread(target=self._watch if self.proc is not None else self._guard_here, daemon=True).start()

    def _watch(self) -> None:
        p = self.proc
        if p:
            p.wait()
        if not self._stopped.is_set():
            models.unregister(self.host)
            self.error = f"The connection to {self.host} dropped. Use it again to go on."
            self.state = "dropped"
            self._kill()

    def _guard_here(self) -> None:
        """This computer has no tunnel to close: the same check, every 5 seconds, here."""
        while not self._stopped.wait(5):
            if not _owns_port(HERE, self.pid, self.port, self._ssh):
                if not self._stopped.is_set():
                    models.unregister(self.host)
                    self.error = f"The server on port {self.port} stopped. Use it again to go on."
                    self.state = "dropped"
                return

    def stop(self) -> None:
        self._stopped.set()
        self._kill()
        if self.state == "ready":
            models.unregister(self.host)
        self.state = "stopped"
        _FORWARDS.pop(self.id, None)


def _owns_port(host: str, pid: int, port: int, ssh: str) -> bool:
    try:
        r = subprocess.run(_cmd(host, ssh, PORT_OWNER, str(pid), str(port)), capture_output=True, text=True,
                           timeout=40, stdin=subprocess.DEVNULL)
        said = _last_json(r.stdout) if r.returncode == 0 else {}
        # without /proc an unprivileged lsof cannot see other users' servers: only this computer may rely on it
        return said.get("ok") is True and (said.get("how") == "proc" or host == HERE)
    except (subprocess.TimeoutExpired, ValueError):
        return False


def short_name(name: str) -> str:
    """A served model's name for runs: llama.cpp lists the file it loaded, so a path keeps only its file name."""
    if "/" in name and (name.startswith("/") or name.endswith(".gguf")):
        name = name.rsplit("/", 1)[1]
    return name[:-5] if name.endswith(".gguf") else name


def use(host: str, pid: int, port: int, *, ssh: str = "ssh") -> dict:
    """Runs here use the model a job of the user's serves on `port` there. One served model per machine."""
    if serve.serving(host) or _using(host):
        return {"id": None, "host": host, "pid": pid, "port": port, "url": None, "models": [], "state": "failed",
                "error": f"Stop the model served on {host} first.", "steps": []}
    if not _owns_port(host, pid, port, ssh):
        return {"id": None, "host": host, "pid": pid, "port": port, "url": None, "models": [], "state": "failed",
                "error": f"The server on port {port} is not a job of yours on {host}; refresh the page.", "steps": []}
    for fid in [fid for fid, old in _FORWARDS.items() if old.host == host and old.state == "dropped"]:
        _FORWARDS.pop(fid)
    f = Forward(host, pid, port, ssh)
    _FORWARDS[f.id] = f
    f._run()
    if f.state != "ready":
        _FORWARDS.pop(f.id, None)
    return f.as_dict()


def _using(host: str) -> bool:
    return any(f.host == host and f.state in ("connecting", "ready") for f in list(_FORWARDS.values()))


serve.USED_CHECKS.append(_using)


def forward_url(fid: str) -> str | None:
    """The address here of a server in use, while it answers."""
    f = _FORWARDS.get(fid)
    return f.url if f is not None and f.state == "ready" else None


def forwards() -> list[dict]:
    """Those in use, and any whose connection dropped (with the reason) until used again or dismissed."""
    return [f.as_dict() for f in list(_FORWARDS.values()) if f.state in ("ready", "dropped")]


def stop_forward(fid: str) -> bool:
    f = _FORWARDS.get(fid)
    if f is None:
        return False
    f.stop()
    return True


def stop_forwards() -> None:
    for f in list(_FORWARDS.values()):
        f.stop()
