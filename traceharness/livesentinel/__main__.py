"""python -m traceharness.livesentinel --watch [--server URL] [--path DIR ...]

Forwards live coding-agent sessions to a TraceHarness server. The early-warning
Sentinel (Harnesses › Sentinel) and ``traceharness capture`` are separate.

  --watch         stay up and forward new lines until interrupted
  --once          one pass, print a JSON report, exit
  --server        the console to forward to (default http://127.0.0.1:8765)
  --path          a session file or directory (repeatable). Without it, the
                  capture allow-list is used, or --allow-defaults for the
                  usual folders that exist on this machine.
  --from-start    also forward what is already in each file (the default is to
                  start at the end and follow new lines only)
  --yes           do not ask at the terminal

Exit 0 on success, 1 when a pass reported an error, 2 on bad usage or no
consent, 130 on interrupt.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

from traceharness.shared import contract


NO_TERMINAL = (
    "The live sentinel reads coding-agent sessions on this machine, and there is no terminal "
    "here to ask. Pass --yes to confirm this start."
)


def build_parser() -> argparse.ArgumentParser:
    os.environ.setdefault("PYTHON_COLORS", "0")
    p = argparse.ArgumentParser(
        allow_abbrev=False,
        prog="python -m traceharness.livesentinel",
        description="Forward live coding-agent sessions to a TraceHarness server.",
    )
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument("--watch", action="store_true", help="stay up and forward new session lines")
    mode.add_argument("--once", action="store_true", help="one pass, then exit")
    p.add_argument("--server", default=os.environ.get("TRACEHARNESS_LIVE_SERVER", f"http://{contract.HOST}:{contract.PORT}"),
                   help="TraceHarness base URL (default http://127.0.0.1:8765)")
    p.add_argument("--path", action="append", default=[], help="session file or directory (repeatable)")
    p.add_argument("--allow-defaults", action="store_true",
                   help="watch every agent's usual folder that exists on this machine, this start only")
    p.add_argument("--from-start", action="store_true",
                   help="forward lines already in each file; the default follows only lines written after start")
    p.add_argument("--interval", type=float, default=0.5, help="seconds between passes when watching (default 0.5)")
    p.add_argument("--quiet", type=float, default=120.0,
                   help="seconds of silence that close a session as completed (default 120)")
    p.add_argument("--token", default=None,
                   help="ingest token; prefer TRACEHARNESS_LIVE_TOKEN so the secret is not in the command")
    p.add_argument("--yes", action="store_true", help="start without the terminal prompt, this start only")
    return p


def default_roots() -> list[str]:
    from traceharness.capture.adapters import REGISTRY
    out = []
    seen = set()
    for adapter in REGISTRY:
        for raw in adapter.default_roots:
            path = os.path.realpath(os.path.expanduser(raw))
            if path not in seen and os.path.isdir(path):
                seen.add(path)
                out.append(path)
    return out


def resolve_roots(args) -> list[str]:
    roots = []
    seen = set()
    for raw in args.path:
        path = os.path.realpath(os.path.expanduser(raw))
        if not os.path.lexists(path):
            raise SystemExit(f"no such path: {raw}")
        if path not in seen:
            seen.add(path)
            roots.append(path)
    if args.allow_defaults:
        for path in default_roots():
            if path not in seen:
                seen.add(path)
                roots.append(path)
    if roots:
        return roots
    from traceharness.capture.allowlist import load_paths
    for path in load_paths():
        if os.path.lexists(path) and path not in seen:
            seen.add(path)
            roots.append(path)
    return roots


def confirm(roots: list[str], server: str, assume_yes: bool, isatty: bool, ask) -> bool:
    if assume_yes:
        return True
    if not isatty:
        print(NO_TERMINAL, file=sys.stderr)
        return False
    listed = "".join(f"  {r}\n" for r in roots)
    prompt = (f"The live sentinel will read coding-agent sessions in:\n{listed}"
              f"and forward new lines to {server}.\nType yes to start: ")
    try:
        answer = ask(prompt)
    except EOFError:
        return False
    return str(answer or "").strip().lower() == "yes"


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.interval <= 0 or args.quiet <= 0:
        print("--interval and --quiet must be positive", file=sys.stderr)
        return 2
    try:
        roots = resolve_roots(args)
    except SystemExit as e:
        print(e, file=sys.stderr)
        return 2
    if not roots:
        print("nothing to watch: pass --path DIR, or --allow-defaults, or add folders with "
              "traceharness capture --allow-defaults", file=sys.stderr)
        return 2
    token = args.token if args.token is not None else (os.environ.get("TRACEHARNESS_LIVE_TOKEN") or "")
    if not confirm(roots, args.server, args.yes, sys.stdin.isatty(), input):
        print("Live sentinel did not start. Nothing was read.", file=sys.stderr)
        return 2

    from .forward import Forwarder
    from .watch import WatchState, pass_once

    forwarder = Forwarder(args.server, token=token)
    state = WatchState()
    stopping = None
    if args.watch:
        import signal
        import threading
        stopping = threading.Event()
        signal.signal(signal.SIGTERM, lambda *_: stopping.set())
        signal.signal(signal.SIGINT, lambda *_: stopping.set())

    def one() -> dict:
        return pass_once(state, roots, forwarder, now=time.time(), from_start=args.from_start, quiet_s=args.quiet)

    if args.once:
        # --from-start applies to the first pass only. A single pass is that pass.
        report = one()
        print(json.dumps(report, sort_keys=True))
        return 1 if report["errors"] else 0

    # Watching: the first pass honours --from-start; later passes follow only new bytes.
    first = True
    exit_code = 0
    while stopping is None or not stopping.is_set():
        report = pass_once(state, roots, forwarder, now=time.time(),
                           from_start=args.from_start and first, quiet_s=args.quiet)
        first = False
        if report["errors"]:
            exit_code = 1
            print(json.dumps(report["errors"]), file=sys.stderr)
        if report["opened"] or report["events"] or report["closed"]:
            print(json.dumps({k: report[k] for k in ("opened", "events", "closed")}, sort_keys=True), flush=True)
        if stopping is not None and stopping.wait(args.interval):
            break
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
