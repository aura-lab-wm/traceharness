"""`traceharness remote HOST [--folder PATH]`: open the console on another machine from a terminal (docs/REMOTE.md).

Prints each step and the address to open, then holds the connection until Ctrl-C.
"""
from __future__ import annotations

import argparse
import os
import sys
import time

from . import connect, ssh as S
from .api import DEFAULT_FOLDER


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="traceharness remote", description="Work with the datasets of a folder on another machine, over SSH.")
    p.add_argument("host", help="a Host of your ~/.ssh/config (or a name one of its patterns matches)")
    p.add_argument("--folder", default=DEFAULT_FOLDER, help=f"the folder TraceHarness may use there (default {DEFAULT_FOLDER})")
    return p


def main(argv: list[str]) -> int:
    a = parser().parse_args(argv)
    config = os.path.join(os.path.expanduser("~"), ".ssh", "config")
    hosts = {"aliases": [], "patterns": []}
    if os.path.exists(config):
        with open(config, encoding="utf-8") as f:
            hosts = S.read_hosts(f.read())
    if not S.valid_host(a.host, hosts):
        print(f"traceharness remote: {a.host} is not in {config}", file=sys.stderr)
        return 2
    c = connect.connect(a.host, a.folder, None, ssh=os.environ.get("TRACEHARNESS_SSH", "ssh"))
    said = set()
    try:
        while True:
            d = c.as_dict()
            for s in d["steps"]:
                if s["state"] in ("done", "failed") and s["id"] not in said:
                    said.add(s["id"])
                    print(f"  {'✓' if s['state'] == 'done' else '✗'} {s['label']}{(': ' + s['detail']) if s['detail'] else ''}", flush=True)
            if d["state"] == "failed":
                print(f"traceharness remote: {d['error']}", file=sys.stderr)
                return 1
            if d["state"] == "ready":
                break
            time.sleep(0.2)
        print(f"traceharness on {a.host} -> {c.url}   (Ctrl-C disconnects)", flush=True)
        while c.proc and c.proc.poll() is None:
            time.sleep(0.5)
        print(f"traceharness remote: the connection to {a.host} closed", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 0
    finally:
        c.stop()
