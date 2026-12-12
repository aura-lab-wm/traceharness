"""Pause a GPU job of yours on a machine to free its GPU, and start it again (docs/REMOTE.md).

The work is done on the machine by pause_job.py, sent there the way the other machine scripts are; this module
runs it and reads its one JSON line. What starting a job again needs (its command, folder and environment) stays
on that machine.
"""
from __future__ import annotations

import os
import re
import subprocess

from .machine import CHANGED, _cmd, _last_json

SCRIPT_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pause_job.py")
ID_RE = re.compile(r"p\d{8}-\d{6}-\d{1,9}")
TIMEOUT_S = 60          # a pause waits up to 10 s for the job to stop, then reads the machine again


def _script() -> str:
    with open(SCRIPT_PATH, encoding="utf-8") as f:
        return f.read()


def _run(host: str, ssh: str, *args: str) -> dict:
    try:
        r = subprocess.run(_cmd(host, ssh, _script(), *args), capture_output=True, text=True, timeout=TIMEOUT_S,
                           stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"error": f"{host} did not answer in time; refresh the page to see where the job is."}
    if r.returncode != 0:
        from .connect import _said
        return {"error": _said(host, r.stderr, r.returncode)}
    try:
        return _last_json(r.stdout)
    except ValueError:
        return {"error": f"{host} gave no answer TraceHarness could read."}


def preview(host: str, pid: int, started: str, cmd: str, *, ssh: str = "ssh") -> dict:
    """What pausing that job would stop: the job alone, or the run it belongs to."""
    return _run(host, ssh, "preview", str(pid), started, cmd)


def pause(host: str, pid: int, started: str, cmd: str, whole: bool, gpus: list[int], root: tuple[int, str] | None = None,
          *, ssh: str = "ssh") -> dict:
    """`root`: (pid, start) of the run the page showed; the machine refuses if the run is no longer that one."""
    extra = [str(root[0]), root[1]] if whole and root else []
    return _run(host, ssh, "pause", str(pid), started, cmd, "1" if whole else "0", ",".join(str(g) for g in gpus), *extra)


def paused(host: str, *, ssh: str = "ssh") -> dict:
    return _run(host, ssh, "list")


def resume(host: str, rid: str, *, ssh: str = "ssh") -> dict:
    if not ID_RE.fullmatch(rid or ""):
        return {"error": "That is not a pause TraceHarness made."}
    return _run(host, ssh, "resume", rid)


def forget(host: str, rid: str, *, ssh: str = "ssh") -> dict:
    if not ID_RE.fullmatch(rid or ""):
        return {"error": "That is not a pause TraceHarness made."}
    return _run(host, ssh, "forget", rid)


__all__ = ["CHANGED", "preview", "pause", "paused", "resume", "forget"]
