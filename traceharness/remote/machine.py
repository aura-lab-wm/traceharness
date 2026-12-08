"""A machine's page (docs/REMOTE.md): what the machine has right now (its GPUs with the jobs on them, or its Apple chip,
or its CPU and memory), read by one script run over the user's ssh, or here for this computer.

Jobs of other users carry no name and no command: only that the memory is taken."""
from __future__ import annotations

import json
import subprocess
import sys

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
            "server": server(pid, words) if mine else None}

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
os.kill(pid, signal.SIGTERM)
deadline = time.time() + grace
while time.time() < deadline and proc(pid) is not None:
    time.sleep(0.2)
if proc(pid) is not None:
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
print(json.dumps({"stopped": True}))
""".replace("@CHANGED@", CHANGED)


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
    from traceharness.remote.connect import _said
    try:
        r = subprocess.run(_cmd(host, ssh, MACHINE_PROBE), capture_output=True, text=True, timeout=40, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"host": host, "error": f"{host} did not answer within 40 seconds."}
    if r.returncode != 0:
        return {"host": host, "error": _said(host, r.stderr, r.returncode)}
    try:
        return {**parse_machine(r.stdout), "host": host}
    except ValueError as e:
        return {"host": host, "error": f"{host}: {e}."}


def stop_job(host: str, pid: int, started: str, cmd: str, *, ssh: str = "ssh", grace: float = 10) -> dict:
    """Stops one of the user's jobs if it is still the one listed: {stopped: True} or {error: sentence}."""
    from traceharness.remote.connect import _said
    try:
        r = subprocess.run(_cmd(host, ssh, STOP_SCRIPT, str(pid), started, cmd, str(grace)), capture_output=True,
                           text=True, timeout=grace + 40, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"error": f"{host} did not answer in time; refresh the page to see whether the job stopped."}
    if r.returncode != 0:
        return {"error": _said(host, r.stderr, r.returncode)}
    try:
        return _last_json(r.stdout)
    except ValueError as e:
        return {"error": f"{host}: {e}."}
