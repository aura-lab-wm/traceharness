"""The ssh commands that reach another machine (docs/REMOTE.md). Pure: they build argument lists, nothing runs here.

A machine is a Host alias of ~/.ssh/config, or a name a Host pattern there matches (bg* takes bg6). Every call is an
argument list for the local ssh (no local shell) and every path in the remote command goes through shlex.quote.
"""
from __future__ import annotations

import fnmatch
import hashlib
import re
import shlex

NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$")
OPTIONS = ("-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3")
# a Unix socket path must stay under 104 bytes on macOS and 108 on Linux
SOCK_MAX = 100

PROBE = r"""
import json, os, sys
folder = os.path.abspath(os.path.expanduser(sys.argv[1]))
tag = sys.argv[2]
exists = os.path.isdir(folder)
probe = folder
while not os.path.exists(probe) and os.path.dirname(probe) != probe:
    probe = os.path.dirname(probe)
runs = os.path.join(folder, "data", "runs")
datasets = sorted(d for d in os.listdir(runs) if os.path.isdir(os.path.join(runs, d)) and not d.startswith(".")) if os.path.isdir(runs) else []
v = sys.version_info
root = os.path.join(folder, ".traceharness-remote", tag)
unsafe = None
# an install is trusted only if no one else could have changed it: every folder on the way ours, no link, not
# writable by group or others (a shared folder could hold a planted python)
for p in (os.path.dirname(root), root, os.path.join(root, "venv"), os.path.join(root, "venv", "bin"), os.path.join(root, "installed")):
    if not os.path.lexists(p):
        break
    st = os.lstat(p)
    if os.path.islink(p) or st.st_uid != os.getuid() or st.st_mode & 0o022:
        unsafe = p
        break
installed = unsafe is None and os.path.exists(os.path.join(root, "installed"))
print(json.dumps({"python": "%d.%d.%d" % v[:3], "ok_python": v >= (3, 10), "folder": folder, "exists": exists,
                  "home": os.path.expanduser("~"), "writable": os.access(probe, os.W_OK), "datasets": datasets,
                  "installed": installed, "unsafe": unsafe}))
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


def layout(folder: str, tag: str, home: str | None = None) -> dict:
    """Where the helper lives on the machine, for an absolute `folder`, a build `tag` and the user's `home` there.
    A socket path too long for Unix goes to the user's own home, never a shared /tmp another user could claim first."""
    root = f"{folder}/.traceharness-remote/{tag}"
    sock_dir = f"{root}/run"
    if len(sock_dir) + 2 > SOCK_MAX and home:
        sock_dir = f"{home}/.traceharness-run/{hashlib.sha256(root.encode()).hexdigest()[:12]}"
    return {"root": root, "venv": f"{root}/venv", "python": f"{root}/venv/bin/python", "sock_dir": sock_dir,
            "sock": f"{sock_dir}/s", "marker": f"{root}/installed"}


def _remote(*words: str) -> str:
    return " ".join(shlex.quote(w) for w in words)


def probe_args(host: str, folder: str, tag: str, ssh: str = "ssh") -> list[str]:
    """One JSON line: python, ok_python, folder (absolute), exists, writable, datasets, installed."""
    return [*ssh_args(host, ssh), _remote("python3", "-c", PROBE, folder, tag)]


def install_args(host: str, folder: str, tag: str, wheel_name: str, ssh: str = "ssh") -> list[str]:
    """The wheel arrives on stdin; a venv in the folder takes it, dependencies from PyPI."""
    L = layout(folder, tag)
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
               home: str | None = None) -> list[str]:
    """One ssh process: runs the helper on the machine and forwards 127.0.0.1:<local_port> here to its socket."""
    L = layout(folder, tag, home)
    forward = ("-o", "ExitOnForwardFailure=yes", "-L", f"127.0.0.1:{int(local_port)}:{L['sock']}")
    # no way back when started from a terminal (traceharness remote): no console here to return to
    cmd = "exec " + _remote(L["python"], "-m", "traceharness", "serve", "--uds", L["sock"], "--lab", folder,
                            "--remote-label", host, *(("--remote-back", back) if back else ()), "--no-browser")
    return [*ssh_args(host, ssh, forward), cmd]
