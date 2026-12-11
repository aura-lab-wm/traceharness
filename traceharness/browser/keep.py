"""A copy of a browser-use run on the machine whose model ran it (docs/BROWSER.md).

The run's importable files (AgentRewardBench layout: cleaned/ and screenshots/) go to
<folder>/incoming/browser/<out> on the machine, where <folder> is the lab folder the console connects to there.
If a TraceHarness helper is installed there (a console connected once), the copy is also imported into that lab,
so the dataset shows when the console connects to the machine. Every call copies the whole run: episodes are small.
"""
from __future__ import annotations

import os
import shlex
import subprocess

from traceharness.remote import ssh as S

TIMEOUT_S = 900
# the newest helper a console installed there, if any
IMPORT = ('P=$(ls -dt "$HOME"/.traceharness-remote/*/venv/bin/python 2>/dev/null | head -1); [ -n "$P" ] || exit 7; '
          '"$P" -m traceharness import --source agentrewardbench --results-dir={out} --lab={folder} -- {dest}')


def keep(src: str, host: str, folder: str, out: str, ssh: str = "ssh") -> dict:
    """{host, path, imported, error}: path is where the copy is on the machine; error is a sentence or None."""
    dest = f"{folder.rstrip('/')}/incoming/browser/{out}"
    said = {"host": host, "path": dest, "imported": False, "error": None}
    if not os.path.isdir(src):
        return {**said, "error": "Nothing is recorded yet."}
    # `--`: a folder that starts with a dash is a folder, not an option
    unpack = f"mkdir -p -- {shlex.quote(dest)} && tar -C {shlex.quote(dest)} -xf -"
    tar = None
    try:
        tar = subprocess.Popen(["tar", "-C", src, "-cf", "-", "."], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        r = subprocess.run([*S.ssh_args(host, ssh), unpack], stdin=tar.stdout, capture_output=True, text=True,
                           timeout=TIMEOUT_S)
        tar.stdout.close()
        tar.wait(timeout=30)
    except (OSError, subprocess.TimeoutExpired) as e:
        if tar is not None:                  # a copy that timed out leaves no tar waiting on a closed pipe
            tar.kill()
            tar.stdout.close()
        return {**said, "error": f"The copy to {host} did not finish: {e}"}
    if r.returncode != 0 or tar.returncode != 0:
        last = (r.stderr or "").strip().splitlines()[-1:] or ["no answer"]
        return {**said, "error": f"The copy to {host} failed: {last[0][:200]}"}
    cmd = IMPORT.format(dest=shlex.quote(dest), out=shlex.quote(out), folder=shlex.quote(folder))
    try:
        r = subprocess.run([*S.ssh_args(host, ssh), cmd], capture_output=True, text=True, timeout=TIMEOUT_S,
                           stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return said
    return {**said, "imported": r.returncode == 0}
