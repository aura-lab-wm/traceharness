"""Connecting this console to another machine (docs/REMOTE.md).

check() asks the machine, through one ssh call, what it has: Python, the folder, its datasets and whether this build
of TraceHarness is already there. A Connection then copies TraceHarness the first time, starts it on a private socket
through one ssh process that also forwards 127.0.0.1:<port> here to that socket, and stops it again. A dropped ssh
connection stops the helper too: its input closes.
"""
from __future__ import annotations

import json
import queue
import secrets
import socket
import subprocess
import threading
import time
import urllib.request

from traceharness.backend.confine import log_error
from . import package, ssh as S
from .mode import READY_LINE

FIRST_PORT = 8810
STEPS = (("check", "Checking the machine"), ("copy", "Copying TraceHarness there (first time only)"),
         ("start", "Starting it there"), ("tunnel", "Opening the private tunnel"))
TIMEOUT = {"check": 40, "copy": 900, "start": 90, "tunnel": 15}

_LOCK = threading.Lock()
_ALL: dict[str, "Connection"] = {}


# what ssh itself prints when it cannot log in without a prompt (it then exits 255)
LOGIN = ("Permission denied (", "Host key verification failed", "Too many authentication failures")
HEARTBEAT = 15   # seconds between the bytes that tell the helper this computer is still there


def _said(host: str, text: str, code: int | None) -> str:
    """A failure in words. Only ssh failing to log in is a login problem; anything the machine itself said is its own."""
    text = (text or "").strip()
    last = text.splitlines()[-1] if text else "no answer"
    if code == 255 and any(k in text for k in LOGIN):
        return (f"Could not log in to {host} without a prompt. Connect once in a terminal (ssh {host}) and make sure "
                f"your key is loaded (ssh-add), then try again.")
    if code == 255:
        return f"Could not reach {host}: {last}"
    return f"{host} answered with an error: {last}"


def check(host: str, folder: str, *, ssh: str = "ssh", tag: str | None = None) -> dict:
    """What the machine has, or {"error": sentence}."""
    tag = tag or package.local_tag()
    try:
        r = subprocess.run(S.probe_args(host, folder, tag, ssh), capture_output=True, text=True,
                           timeout=TIMEOUT["check"], stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"host": host, "error": f"{host} did not answer within {TIMEOUT['check']} seconds."}
    except OSError as e:
        # the details go to the server log; the page gets a sentence and the id to find them
        return {"host": host, "error": f"Could not run ssh on this computer (error id {log_error('remote check', e)})."}
    if r.returncode != 0:
        return {"host": host, "error": _said(host, r.stderr, r.returncode)}
    try:
        info = json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return {"host": host, "error": f"{host} answered something unexpected; is python3 installed there?"}
    return {**info, "host": host, "tag": tag}


def _free_port(start: int = FIRST_PORT) -> int:
    for port in range(start, start + 200):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("no free port for the tunnel")


class Tunnel:
    """One ssh process that runs something on the machine and forwards a port here, shown as steps. It hears from
    this computer every HEARTBEAT seconds; a stop, or the ssh process ending, ends what it runs there."""

    def __init__(self, host: str, steps: tuple, ssh: str = "ssh"):
        self.id = secrets.token_hex(6)
        self.host, self._ssh = host, ssh
        self.steps = [{"id": i, "label": label, "state": "todo", "detail": ""} for i, label in steps]
        self.url: str | None = None
        self.error: str | None = None
        self.proc: subprocess.Popen | None = None
        self._stopped = threading.Event()
        self.state = "connecting"
        self._tail: list[str] = []

    def alive(self) -> bool:
        return self.state in ("connecting", "ready") and (self.proc is None or self.proc.poll() is None)

    def start(self) -> None:
        threading.Thread(target=self._run, daemon=True).start()

    def _step(self, sid: str, state: str, detail: str = "") -> None:
        for s in self.steps:
            if s["id"] == sid:
                s["state"], s["detail"] = state, detail

    def _fail(self, sid: str, why: str) -> None:
        if self._stopped.is_set():
            return self._kill()
        self._step(sid, "failed", why)
        self.error, self.state = why, "failed"
        self._kill()

    def _cancelled(self) -> bool:
        """Stopped while connecting: whatever was started is ended, and nothing more starts."""
        if self._stopped.is_set():
            self._kill()
            return True
        return False

    def _launch(self, args: list[str], ready_line: str, seconds: float) -> bool:
        """Start the ssh process, keep talking to it, and wait for its ready line. False when it ended first, took
        too long, or was stopped meanwhile."""
        self.proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     text=True)
        if self._cancelled():
            return False
        threading.Thread(target=self._heartbeat, daemon=True).start()
        lines: queue.Queue = queue.Queue()
        threading.Thread(target=self._drain, args=(self.proc.stdout, lines), daemon=True).start()
        threading.Thread(target=self._drain, args=(self.proc.stderr, None), daemon=True).start()
        deadline = time.time() + seconds
        while not self._stopped.is_set():
            try:
                if lines.get(timeout=0.2).strip() == ready_line:
                    return True
            except queue.Empty:
                pass
            if self.proc.poll() is not None or time.time() > deadline:
                return False
        return False

    def _why(self, otherwise: str) -> str:
        """What the machine said as the ssh process ended, else `otherwise`."""
        return _said(self.host, "\n".join(self._tail), self.proc.poll() if self.proc else None) if self._tail else otherwise

    def _heartbeat(self) -> None:
        p = self.proc
        while p and p.poll() is None and not self._stopped.is_set():
            try:
                p.stdin.write("\n")
                p.stdin.flush()
            except (OSError, ValueError):
                return
            self._stopped.wait(HEARTBEAT)

    def _drain(self, stream, lines) -> None:
        for line in stream:
            if lines is not None:
                lines.put(line)
            self._tail = (self._tail + [line.rstrip()])[-20:]

    def _kill(self) -> None:
        p = self.proc
        if p and p.poll() is None:
            p.terminate()
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait(timeout=5)
        if p:
            for stream in (p.stdin, p.stdout, p.stderr):
                try:
                    if stream:
                        stream.close()
                except OSError:
                    pass



class Connection(Tunnel):
    def __init__(self, host: str, folder: str, back: str, *, ssh: str = "ssh", wheel=package.local_wheel):
        super().__init__(host, STEPS, ssh)
        self.folder, self.back = folder, back
        self.asked = folder        # as typed (~/lab); folder becomes the machine's absolute path after the check
        self._wheel = wheel

    def as_dict(self) -> dict:
        return {"id": self.id, "host": self.host, "folder": self.folder, "url": self.url, "error": self.error,
                "state": self.state, "steps": [dict(s) for s in self.steps]}

    def _run(self) -> None:
        sid = "check"
        try:
            self._step(sid, "doing")
            info = check(self.host, self.folder, ssh=self._ssh)
            if info.get("error"):
                return self._fail(sid, info["error"])
            if not info["ok_python"]:
                return self._fail(sid, f"TraceHarness needs Python 3.10 or newer on {self.host}; it has {info['python']}.")
            if info.get("unsafe"):
                return self._fail(sid, f"{info['unsafe']} on {self.host} can be changed by other users, so TraceHarness "
                                       f"will not run from it. Remove it, or pick a folder only you can write.")
            if not info["writable"]:
                return self._fail(sid, f"TraceHarness cannot write to {info['folder']} on {self.host}.")
            folder, tag, home = info["folder"], info["tag"], info.get("home")
            self.folder = folder
            if self._cancelled():
                return
            n = len(info["datasets"])
            self._step(sid, "done", f"Python {info['python']} · {n} dataset{'' if n == 1 else 's'}")

            sid = "copy"
            if info["installed"]:
                self._step(sid, "done", "already there")
            else:
                self._step(sid, "doing")
                wheel, wtag = self._wheel()
                with open(wheel, "rb") as f:
                    r = subprocess.run(S.install_args(self.host, home, wtag, wheel.name, self._ssh), stdin=f,
                                       capture_output=True, text=True, timeout=TIMEOUT["copy"])
                if r.returncode != 0:
                    return self._fail(sid, _said(self.host, (r.stdout or "") + "\n" + (r.stderr or ""), r.returncode))
                tag = wtag
                self._step(sid, "done", f"{wheel.stat().st_size / 1e6:.1f} MB")

            sid = "start"
            if self._cancelled():
                return
            self._step(sid, "doing")
            port = _free_port()
            if not self._launch(S.start_args(self.host, folder, tag, port, self.back, self._ssh, home=home,
                                             sock_name=self.id), READY_LINE, TIMEOUT["start"]):
                return self._fail(sid, self._why(f"TraceHarness did not start on {self.host}."))
            self._step(sid, "done")

            sid = "tunnel"
            self._step(sid, "doing")
            url = f"http://127.0.0.1:{port}/"
            deadline = time.time() + TIMEOUT["tunnel"]
            while True:
                try:
                    here = json.load(urllib.request.urlopen(url + "api/remote/here", timeout=3)).get("remote") or {}
                    # this connection's own helper: its machine and its folder
                    if here.get("label") == self.host and here.get("folder") == folder:
                        break
                except (OSError, ValueError):
                    pass
                if time.time() > deadline:
                    return self._fail(sid, f"The tunnel to {self.host} did not answer.")
                time.sleep(0.2)
            if self._cancelled():
                return
            self.url, self.state = url, "ready"
            self._step(sid, "done", url)
            threading.Thread(target=self._watch, daemon=True).start()
        except Exception as e:   # nothing is left running; the details go to the server log
            self._fail(sid, f"Connecting to {self.host} failed (error id {log_error('remote connect', e)}).")

    def _watch(self) -> None:
        """The ssh process ending by itself (the network, sleep, the machine) ends the helper there, so the page
        stops showing the machine as connected and offers to connect again."""
        p = self.proc
        if p:
            p.wait()
        if not self._stopped.is_set():
            self.error = f"The connection to {self.host} dropped. Connect again to go on."
            self.state = "dropped"
            self._kill()

    def stop(self) -> None:
        self._stopped.set()
        self._kill()
        self.state = "stopped"
        with _LOCK:
            _ALL.pop(self.id, None)


def connect(host: str, folder: str, back: str, **kw) -> Connection:
    """The live connection to `host` and `folder`, or a new one, started."""
    folder = folder.rstrip("/") or "/"
    with _LOCK:
        for c in _ALL.values():
            if c.host == host and folder in (c.asked, c.folder) and c.alive():
                return c
        c = Connection(host, folder, back, **kw)
        _ALL[c.id] = c
    c.start()
    return c


def live() -> list[dict]:
    """Every connection connecting or ready, as the page shows them."""
    return [c.as_dict() for c in list(_ALL.values()) if c.state in ("connecting", "ready")]


def get(cid: str) -> Connection | None:
    return _ALL.get(cid)


def stop_all() -> None:
    for c in list(_ALL.values()):
        c.stop()
