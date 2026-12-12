"""The ssh commands that reach another machine (docs/REMOTE.md). Pure: they build argument lists, nothing runs here.

A machine is a Host alias of ~/.ssh/config, or a name a Host pattern there matches (gpu* takes gpu6). Every call is an
argument list for the local ssh (no local shell) and every path in the remote command goes through shlex.quote.
"""
from __future__ import annotations

import fnmatch
import re
import shlex

NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$")
# LogLevel=ERROR keeps a machine's login banner out of what the page reads as its answer or its error
OPTIONS = ("-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3",
           "-o", "LogLevel=ERROR")

# Who could change the path to the helper? Every folder from / down: none a link; none writable by others unless it
# has the sticky bit and the next one is ours or root's; and from home down, all ours. A shared folder on the way could
# otherwise have the helper swapped for someone else's program, which would then run as this user.
CHAIN = r"""
import os, stat, sys
def unsafe_on_the_way(target):
    uid, home = os.getuid(), os.path.realpath(os.path.expanduser("~"))
    path, sticky = os.sep, False
    names = [n for n in os.path.abspath(target).split(os.sep) if n]
    for i, name in enumerate([""] + names):
        path = os.path.join(path, name) if name else os.sep
        if not os.path.lexists(path):
            return None
        st = os.lstat(path)
        # a venv's python is a link to the system's; any other link under home could point anywhere
        if stat.S_ISLNK(st.st_mode) and path.startswith(home + os.sep) and not (i == len(names) and st.st_uid == uid):
            return path
        if sticky and st.st_uid not in (uid, 0):
            return path
        if path.startswith(home + os.sep) and st.st_uid != uid:
            return path
        if stat.S_ISLNK(st.st_mode):
            st = os.stat(path)
        sticky = False
        if st.st_mode & 0o022:
            if not st.st_mode & stat.S_ISVTX:
                return path
            sticky = True
    return None
"""

CHAIN_CHECK = CHAIN + r"""
bad = unsafe_on_the_way(sys.argv[1])
if bad:
    sys.stderr.write(bad + " can be changed by other users; TraceHarness will not run from it.\n")
    sys.exit(1)
"""

PROBE = CHAIN + r"""
import json
folder = os.path.abspath(os.path.expanduser(sys.argv[1]))
tag = sys.argv[2]
exists = os.path.isdir(folder)
probe = folder
while not os.path.exists(probe) and os.path.dirname(probe) != probe:
    probe = os.path.dirname(probe)
def held(d):
    runs = os.path.join(d, "data", "runs")
    try:
        return sorted(x for x in os.listdir(runs) if os.path.isdir(os.path.join(runs, x)) and not x.startswith("."))
    except OSError:
        return []
datasets = held(folder)
home = os.path.realpath(os.path.expanduser("~"))
# other folders of this user that hold datasets, so a first connection can be pointed at the data: the home, and the
# user's own folders right under the usual shared roots. Read only, a few levels deep, and it stops after a few seconds.
import time
SKIP = {"node_modules", "site-packages", "__pycache__", "venv", "env", "envs", "miniconda3", "anaconda3", "conda", "lib", "bin", "include", "share"}
def mine_under(parent, limit=4000):
    out = []
    try:
        with os.scandir(parent) as it:
            for i, e in enumerate(it):
                if i >= limit:
                    break
                try:
                    if e.is_dir(follow_symlinks=False) and e.stat(follow_symlinks=False).st_uid == os.getuid():
                        out.append(e.path)
                except OSError:
                    pass
    except OSError:
        pass
    return sorted(out)
parents = [p for p in os.environ.get("TRACEHARNESS_PROBE_ROOTS", "/scratch:/data:/work:/mnt:/srv").split(":") if p]
queue = [(home, 0)] + [(d, 0) for p in parents for d in mine_under(p)]
found, seen, t0 = [], 0, time.time()
while queue and seen < 6000 and time.time() - t0 < 3 and len(found) < 20:
    d, depth = queue.pop(0)
    seen += 1
    n = len(held(d)) if d != folder else 0
    if n:
        found.append({"folder": d, "datasets": n})
        continue
    if depth >= 3:
        continue
    try:
        names = sorted(os.listdir(d))
    except OSError:
        continue
    for x in names:
        p = os.path.join(d, x)
        if not x.startswith(".") and x not in SKIP and p != folder and os.path.isdir(p) and not os.path.islink(p):
            queue.append((p, depth + 1))
found = sorted(found, key=lambda r: (-r["datasets"], r["folder"]))[:5]
root = os.path.join(home, ".traceharness-remote", tag)
marker = os.path.join(root, "installed")
unsafe = unsafe_on_the_way(marker) or unsafe_on_the_way(os.path.join(root, "venv", "bin", "python"))
installed = unsafe is None and os.path.isfile(marker)
v = sys.version_info
print(json.dumps({"python": "%d.%d.%d" % v[:3], "ok_python": v >= (3, 10), "folder": folder, "exists": exists,
                  "home": home, "writable": os.access(probe, os.W_OK), "datasets": datasets,
                  "found": found, "installed": installed, "unsafe": unsafe}))
"""


def read_hosts(text: str) -> dict:
    """{"aliases": [...], "patterns": [...]} from the text of an ssh config, in file order. `Match` blocks, negations,
    a lone `*` and `Include` files are left out."""
    aliases, patterns = [], []
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        m = re.match(r"(?i)^host\s*(?:=|\s)\s*(.+)$", line)
        if not m:
            continue
        for name in m.group(1).split():
            if name.startswith("!") or name == "*":
                continue
            target = patterns if any(c in name for c in "*?") else aliases
            if name not in target:
                target.append(name)
    return {"aliases": aliases, "patterns": patterns}


def valid_host(name: str, hosts: dict) -> bool:
    if not isinstance(name, str) or not NAME.fullmatch(name):
        return False
    return name in hosts.get("aliases", []) or any(fnmatch.fnmatchcase(name, p) for p in hosts.get("patterns", []))


def ssh_args(host: str, ssh: str = "ssh", extra: tuple = ()) -> list[str]:
    return [ssh, *OPTIONS, *extra, host]


def layout(home: str, tag: str) -> dict:
    """Where the helper lives on the machine: in the user's own home, never in the data folder, which may be shared."""
    root = f"{home}/.traceharness-remote/{tag}"
    return {"root": root, "venv": f"{root}/venv", "python": f"{root}/venv/bin/python", "sock_dir": f"{root}/run",
            "sock": f"{root}/run/s", "marker": f"{root}/installed"}


def _remote(*words: str) -> str:
    return " ".join(shlex.quote(w) for w in words)


def probe_args(host: str, folder: str, tag: str, ssh: str = "ssh") -> list[str]:
    """One JSON line: python, ok_python, folder (absolute), exists, writable, datasets, found (other folders of the
    user's that hold datasets: [{folder, datasets}]), installed."""
    return [*ssh_args(host, ssh), _remote("python3", "-c", PROBE, folder, tag)]


def install_args(host: str, home: str, tag: str, wheel_name: str, ssh: str = "ssh") -> list[str]:
    """The wheel arrives on stdin; a venv in the user's home there takes it, dependencies from PyPI."""
    L = layout(home, tag)
    wheel = f"{L['root']}/{wheel_name}"
    # umask 077: the install is the user's alone, even in a folder others can write
    cmd = "umask 077 && " + " && ".join([
        _remote("mkdir", "-p", L["root"]),
        f"cat > {shlex.quote(wheel)}",
        _remote("python3", "-m", "venv", L["venv"]),
        _remote(f"{L['venv']}/bin/pip", "install", "--quiet", "--disable-pip-version-check", wheel),
        _remote("touch", L["marker"]),
    ])
    return [*ssh_args(host, ssh), cmd]


def start_args(host: str, folder: str, tag: str, local_port: int, back: str | None, ssh: str = "ssh",
               home: str | None = None, sock_name: str = "s") -> list[str]:
    """One ssh process: checks no one else could have changed the helper, runs it on the machine, and forwards
    127.0.0.1:<local_port> here to its socket. `home` is the user's home there, as the probe reported it."""
    if not home:
        raise ValueError("start_args needs the machine's home (from the probe)")
    if not re.fullmatch(r"[a-z0-9]{1,16}", sock_name):
        raise ValueError(f"not a socket name: {sock_name!r}")
    L = layout(home, tag)
    # one socket per connection: two helpers of one build (two folders, a reconnect) never share one
    L["sock"] = f"{L['sock_dir']}/{sock_name}"
    forward = ("-o", "ExitOnForwardFailure=yes", "-L", f"127.0.0.1:{int(local_port)}:{L['sock']}")
    # no way back when started from a terminal (traceharness remote): no console here to return to
    cmd = _remote("python3", "-c", CHAIN_CHECK, L["python"]) + " && exec " + _remote(L["python"], "-m", "traceharness", "serve", "--uds", L["sock"], "--lab", folder,
                            "--remote-label", host, *(("--remote-back", back) if back else ()), "--no-browser")
    return [*ssh_args(host, ssh, forward), cmd]
