"""``python -m traceharness`` / the ``traceharness`` console script.

Flags are parsed *before* the backend is imported, because
``traceharness.backend.paths`` resolves the lab root at import time from the environment.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import time

from traceharness.shared import contract

__version__ = "0.6.0"


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="traceharness",
        description="traceharness -- the web platform over traceharness.core: run coding-agent cells, watch the "
                    "ledger live, compare harnesses, and train the sentinel.",
        epilog="subcommands: `traceharness run ...` sweeps the lab's own harnesses; "
               "`traceharness agents build|list|run` runs third-party agents (mini-SWE-agent, Codex, Claude Code) "
               "on the same tasks in containers without network, and grades them the same way; "
               "`traceharness watch [<dir>[/<run_id>]]` follows a run's ledger in the terminal as it "
               "is written; `traceharness paused` lists runs waiting for a human decision (harness `pause`) and "
               "`traceharness decide <run> approve|deny|edit|inject|abort` answers one; `traceharness import <path>` reads another harness's trace into the "
               "ledger (`--detect` first, to see what it is); `traceharness oracle <dir>`, `traceharness patterns <dir> [--query REGEX]`, "
               "`traceharness comparisons <dir> [--baseline B]` and `traceharness fit <dir> [--hold COLUMN=VALUE]` print the "
               "same canonical study-aggregate statistics as GET /api/results/<dir>/{oracle,"
               "comparisons,experiment} as JSON; `traceharness sources` lists the grids on disk, the import "
               "adapters, and the benchmarks that are not loaded; `traceharness serve` is this, the default. "
               "`traceharness capture export --out FILE.zip` writes the captured sessions on this machine "
               "(redacted) to one zip, and `traceharness capture import FILE.zip` (or `traceharness import "
               "FILE.zip`) reads one on another machine. "
               "`traceharness runner setup|status|verify` builds and checks the local runner (Docker). "
               "`traceharness native-prompts inventory|profile|experiment ...` inspects native prompt inventories and authors "
               "profiles offline. `traceharness doctor [--json]` checks that the package, "
               "the UI build and the shared sources agree and reports whether the local runner is set up (offline; exit 0 "
               "aligned, 1 drift, 2 could not check; the runner is optional and never changes the exit code).",
    )
    p.add_argument("--host", default=os.environ.get("TRACEHARNESS_HOST", "127.0.0.1"),
                   help="interface to bind (default 127.0.0.1; use 0.0.0.0 in a container)")
    p.add_argument("--port", type=int, default=int(os.environ.get("TRACEHARNESS_PORT", str(contract.PORT))),
                   help=f"port to bind (default {contract.PORT})")
    p.add_argument("--lab", default=None, metavar="DIR",
                   help="lab root holding harnesses/, tasks/ and data/runs/. Defaults to the "
                        "checkout when running from one, else ~/.traceharness (seeded on first run).")
    # what the SSH connection starts on another machine (docs/REMOTE.md); not for typing by hand
    p.add_argument("--uds", default=None, metavar="PATH", help=argparse.SUPPRESS)
    p.add_argument("--remote-label", default=None, metavar="NAME", help=argparse.SUPPRESS)
    p.add_argument("--remote-back", default=None, metavar="URL", help=argparse.SUPPRESS)
    p.add_argument("--remote-idle", type=int, default=60, metavar="SECONDS", help=argparse.SUPPRESS)
    p.add_argument("--no-browser", action="store_true",
                   help="do not open a browser window on startup")
    p.add_argument("--log-level", default="warning", choices=["critical", "error", "warning", "info", "debug"])
    p.add_argument("--export", metavar="FILE.html", default=None,
                   help="write one self-contained HTML file with the data embedded, and exit. "
                        "Opens from disk with no server; live actions are absent by construction. "
                        "Run details go in by whole tasks (see --export-runs).")
    p.add_argument("--export-results", metavar="A,B", default=None,
                   help="comma-separated results directories to embed (default: all of them)")
    p.add_argument("--export-field", metavar="FILE.html", default=None,
                   help="write one self-contained Field (the projector cold-open) with its corpus "
                        "embedded, and exit. Opens from disk with no server.")
    p.add_argument("--export-runs", type=int, default=None, metavar="N",
                   help="how many per-run detail payloads to embed per dataset for the Trajectories page "
                        "(default 40; 0 embeds none and keeps the file small). They are taken by whole tasks: "
                        "every run of the first tasks (one model, harness and task, the runs an all-runs view "
                        "shows) while they fit in N, so each task in the file opens with all its runs; raise N "
                        "to include more tasks")
    p.add_argument("--export-compress-data", action="store_true",
                   help="gzip the embedded snapshot to keep large exports smaller; requires "
                        "a browser with native DecompressionStream support")
    p.add_argument("--yes", action="store_true",
                   help="confirm exporting private results (captured sessions) without a prompt")
    p.add_argument("--paths", action="store_true", help="print the resolved paths as JSON and exit")
    p.add_argument("--version", action="version", version=f"traceharness {__version__}")
    return p


def suggest_results_dir(source: str, path: str) -> str:
    """The results directory an import falls back to when nobody named one.

    The import screen offers the same name from the same rule (frontend/src/method/importing.js),
    so running the import from the command line and running it from the UI cannot quietly file the
    same trace under two different studies. The name is always a legal results dir: one path
    segment, no leading dot.
    """
    base = os.path.basename(os.path.normpath(os.path.expanduser(path or "")))
    slug = re.sub(r"[^a-z0-9]+", "_", base.lower()).strip("_")[:24].strip("_")
    src = re.sub(r"[^a-z0-9]+", "_", (source or "").lower()).strip("_") or "trace"
    return f"imported_{src}" + (f"_{slug}" if slug else "")


def build_import_parser() -> argparse.ArgumentParser:
    return argparse.ArgumentParser(
        prog="traceharness import",
        description="Read a coding-agent trace recorded by some other harness into this lab's "
                    "ledger format, so every page measures it the way it measures a lab run.",
        epilog="Capture (`python -m traceharness.capture --watch`) already follows the five "
               "interactive CLIs on this machine by itself. This command is the other road in: "
               "batch traces -- SWE-agent, Inspect, OpenHands, Trajectory v1 -- that no watcher "
               "will ever see, plus any session store sitting somewhere capture does not look.",
    )


def _add_import_args(p: argparse.ArgumentParser) -> argparse.ArgumentParser:
    p.add_argument("path", help="a trace file, or a directory of them")
    p.add_argument("--detect", action="store_true",
                   help="say what the detector makes of this path -- the adapter it would pick and "
                        "every adapter's confidence -- and import nothing")
    p.add_argument("--source", default=None, metavar="ADAPTER",
                   help="force an adapter instead of sniffing (see --detect for the list)")
    p.add_argument("--results-dir", dest="results_dir", default=None, metavar="NAME",
                   help="the results directory to write into, under data/runs/ "
                        "(default: imported_<source>_<path slug>)")
    p.add_argument("--lab", default=None, metavar="DIR",
                   help="lab root to import into (default: the same one `traceharness serve` uses)")
    p.add_argument("--refresh", action="store_true",
                   help="capture export zips only: replace a session this lab already has even when the "
                        "zip's copy does not simply extend it")
    return p


#: `data/runs/captured/` has one writer at a time (capture spine spec 5.7): the watcher's batch,
#: or an import, never both. Contention is normal operation, not a failure of this command.
LOCKED_SENTENCE = ("another capture writer holds the captured directory -- the watcher mid-batch, "
                   "or another import. Wait for it, or pause the watcher first:\n"
                   "  python -m traceharness.capture --pause")


class _NoLock(Exception):
    """Stands in for CaptureLocked where traceharness.capture cannot be imported at all."""


try:                                             # capture is part of this package; be safe anyway
    from traceharness.capture.lock import CaptureLocked as CAPTURE_LOCKED
except Exception:                                # pragma: no cover - only on a broken install
    CAPTURE_LOCKED = _NoLock


def _fmt_sessions(n) -> str:
    return "unknown sessions" if n is None else f"{n} session{'' if n == 1 else 's'}"


def _print_adapters(adapters: list[dict]) -> None:
    print("\nthe adapters, any of which you can force with --source:")
    for a in adapters:
        print(f"  {a['name']:<16}{a['description']}")


def import_cli(argv: list[str]) -> int:
    """`traceharness import <path>` -- the command line over the import adapters.

    Exit codes: 0 did it, 1 the answer was no (nothing there, nothing recognised, nothing
    imported), 2 the invocation was wrong (unknown adapter, illegal results dir).
    """
    args = _add_import_args(build_import_parser()).parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))

    from traceharness.backend import paths                      # noqa: E402  (after TRACEHARNESS_LAB)
    from traceharness.backend import importers as I             # noqa: E402

    adapters = I.list_sources()
    known = [a["name"] for a in adapters]
    path = os.path.abspath(os.path.expanduser(args.path))

    from traceharness.capture import exchange                    # noqa: E402
    if not args.detect and not args.source and os.path.isfile(path) and exchange.is_export_archive(path):
        return exchange.import_path(path, paths.RUNS_ROOT, refresh=args.refresh)   # a capture export

    if args.source and args.source not in known:
        print(f"unknown adapter {args.source!r}", file=sys.stderr)
        _print_adapters(adapters)
        return 2
    if not os.path.exists(path):
        print(f"no such file or directory: {path}", file=sys.stderr)
        return 1

    if args.detect:
        d = I.detect_detail(path)
        kind = "directory" if d["is_dir"] else "file"
        print(f"path       {d['path']}")
        print(f"kind       {kind}" + (f" · {_fmt_sessions(d['sessions'])}" if d["source"] else ""))
        if not d["source"]:
            print("detected   nothing -- no adapter scored this path at 0.50 or better")
        else:
            desc = next((a["description"] for a in adapters if a["name"] == d["source"]), "")
            print(f"detected   {d['source']}")
            print(f"           {desc}")
        if d["candidates"]:
            print("\nper-adapter confidence" + ("  (mean over the files each one won)" if d["is_dir"] else ""))
            for c in d["candidates"]:
                over = f"  over {c['files']} file{'' if c['files'] == 1 else 's'}" if d["is_dir"] else ""
                print(f"  {c['source']:<16}{c['confidence']:.2f}{over}")
        if d["error"]:
            print(f"\n{d['error']}", file=sys.stderr)
        if not d["source"]:
            _print_adapters(adapters)
            return 1
        out = args.results_dir or suggest_results_dir(d["source"], path)
        print(f"\nimport it with:\n  traceharness import {path} --results-dir {out}")
        return 0

    src = args.source or I.detect(path)
    if not src:
        print(f"no adapter recognises {path}", file=sys.stderr)
        print("run it through --detect to see the scores, or name one with --source", file=sys.stderr)
        _print_adapters(adapters)
        return 1

    out = args.results_dir or suggest_results_dir(src, path)
    if not out or "/" in out or os.sep in out or out.startswith("."):
        print(f"bad results dir name {out!r}: it is one directory under data/runs/, "
              f"not a path", file=sys.stderr)
        return 2

    print(f"source     {src}  ({'forced' if args.source else 'detected'})")
    print(f"path       {path}")
    print(f"into       {os.path.join(paths.RUNS_ROOT, out)}")

    def progress(done, total, label):
        if sys.stderr.isatty():
            print(f"\r  {done} read", end="", file=sys.stderr, flush=True)

    try:
        r = I.import_path(path, out, source=src, progress=progress, runs_root=paths.RUNS_ROOT)
    except (FileNotFoundError, ValueError) as e:
        print(f"\n{e}", file=sys.stderr)
        return 1
    except CAPTURE_LOCKED as e:
        # CaptureLocked is a RuntimeError, so it used to leave here as a traceback with a flock
        # path in it -- which is what a person got whenever the watcher happened to be mid-batch.
        # The lock is expected contention, not a bug: say so, and say what to do about it.
        print(f"\n{LOCKED_SENTENCE}", file=sys.stderr)
        print(f"  ({e})", file=sys.stderr)
        return 1
    finally:
        if sys.stderr.isatty():
            print("\r          \r", end="", file=sys.stderr, flush=True)

    known_v, unknown_v = r["outcomes_known"], r["outcomes_unknown"]
    print(f"imported   {r['imported']} run{'' if r['imported'] == 1 else 's'}")
    print(f"skipped    {r['skipped']} already in this results directory")
    print(f"tasks      {r['n_tasks']}")
    # The honesty rule the adapters are built on, said out loud: a run whose trace carries no
    # verdict imports with hidden_pass = None, and every outcome page reads that as "not passed".
    print(f"verdicts   {known_v} of {known_v + unknown_v} runs carry a real one"
          + (f"; the other {unknown_v} import with an unknown outcome, which the outcome pages "
             f"read as not passed -- treat pass@1 here as a lower bound" if unknown_v else ""))
    for h in r["harnesses"]:
        f = h.get("fingerprint") or {}
        print(f"harness    {h['harness_id']}  {h['runs']} run{'' if h['runs'] == 1 else 's'}  "
              f"hash {h['hash']}  tools {' '.join(f.get('lab_tools') or []) or '--'}")
    if r["errors"]:
        print(f"\n{len(r['errors'])} session(s) failed:", file=sys.stderr)
        for e in r["errors"][:10]:
            print(f"  {e}", file=sys.stderr)
        return 1
    if not r["imported"] and not r["skipped"]:
        print("\nnothing to import: the adapter found no sessions under that path", file=sys.stderr)
        return 1
    return 0


def build_watch_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="traceharness watch",
        description="Follow a run's ledger in the terminal as it is written -- two lanes, what the "
                    "agent asked for │ what the harness returned -- and exit when the run ends.",
        epilog="`traceharness watch` alone lists the runs written in the last 24 hours and their state "
               "(running / finished / abandoned); `traceharness watch <dir>` follows the newest run in "
               "progress in that results directory; `traceharness watch <dir>/<run_id>` (or a run "
               "directory path) follows that run. Exit 0 when the run finished, 2 when it was "
               "abandoned (no span for --idle-timeout seconds), 1 when there is nothing to follow.",
    )
    p.add_argument("target", nargs="?", default=None, help="<dir>, <dir>/<run_id>, or a run directory path")
    p.add_argument("--from-seq", type=int, default=0, help="skip spans below this seq (default 0: replay all)")
    p.add_argument("--idle-timeout", type=float, default=None, metavar="SECONDS",
                   help="give up after this long without a new span (default 600, the grace the run list uses)")
    p.add_argument("--poll", type=float, default=0.25, metavar="SECONDS", help="how often to look for new spans")
    p.add_argument("--recent", type=float, default=86400.0, metavar="SECONDS",
                   help="for the listing: how far back to look (default 86400)")
    p.add_argument("--lab", default=None, metavar="DIR", help="lab root (default: the one `traceharness serve` uses)")
    return p


def _watch_target(target: str, runs_root: str, is_private, live):
    """(ledger path, error message). A run directory path (or its ledger.jsonl) is taken as-is;
    otherwise `<dir>` or `<dir>/<run_id>` under the runs root, never a private directory."""
    t = os.path.expanduser(target)
    if os.path.isdir(t) and os.path.isfile(os.path.join(t, "ledger.jsonl")):
        return os.path.join(t, "ledger.jsonl"), ""
    if os.path.isfile(t) and os.path.basename(t) == "ledger.jsonl":
        return t, ""
    parts = [p for p in target.strip("/").split("/") if p]
    if not 1 <= len(parts) <= 2 or any(p.startswith(".") for p in parts):
        return None, f"not a run: {target!r} (expected <dir>, <dir>/<run_id>, or a run directory path)"
    if is_private(runs_root, parts[0]):
        return None, f"{parts[0]} holds captured sessions, which watch never lists; give the run directory path explicitly"
    if len(parts) == 1:
        rows = [r for r in live.scan(runs_root, recent=live.RUNNING_GRACE_S, exclude=())
                if r["dir"] == parts[0] and r["state"] == "running"]
        if not rows:
            return None, f"no run in progress in {parts[0]}"
        return os.path.join(runs_root, parts[0], rows[0]["run_id"], "ledger.jsonl"), ""
    p = os.path.join(runs_root, parts[0], parts[1], "ledger.jsonl")
    real_root = os.path.realpath(runs_root)
    if os.path.commonpath([real_root, os.path.realpath(p)]) != real_root or not os.path.isfile(p):
        return None, f"no such run: {parts[0]}/{parts[1]}"
    return p, ""


def watch_cli(argv: list[str], runs_root: str | None = None) -> int:
    """`traceharness watch` -- see build_watch_parser. `runs_root` is for tests; the command line
    resolves it through traceharness.backend.paths after --lab is applied."""
    args = build_watch_parser().parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))
    from traceharness.backend.results_scope import PRIVATE_DIRS, is_private   # noqa: E402
    from traceharness.core import live                                         # noqa: E402
    if runs_root is None:
        from traceharness.backend import paths                                 # noqa: E402  (after TRACEHARNESS_LAB)
        runs_root = paths.RUNS_ROOT

    if not args.target:
        rows = live.scan(runs_root, recent=args.recent, exclude=PRIVATE_DIRS)
        if not rows:
            print(f"no runs written in the last {int(args.recent)} s under {runs_root}")
            return 0
        print(f"{'state':<10} {'dir/run_id':<44} {'task':<22} {'harness':<16} {'model':<24} {'seq':>4}  last write")
        for r in rows:
            seq = "-" if r["last_seq"] is None else str(r["last_seq"])
            print(f"{r['state']:<10} {(r['dir'] + '/' + r['run_id'])[:44]:<44} {str(r['task_id'] or '?')[:22]:<22} "
                  f"{str(r['harness_id'] or '?')[:16]:<16} {str(r['model'] or '?')[:24]:<24} {seq:>4}  {r['last_ts'] or ''}")
        return 0

    path, err = _watch_target(args.target, runs_root, is_private, live)
    if path is None:
        print(err, file=sys.stderr)
        return 1
    rc = 0
    idle = args.idle_timeout if args.idle_timeout is not None else live.RUNNING_GRACE_S
    if args.idle_timeout is None and live.state_of(path) == "abandoned":
        idle = 0.0                                   # already silent past the grace: replay, say so, exit 2
    for rec in live.tail(path, from_seq=args.from_seq, poll=args.poll, idle_timeout=idle):
        print(live.render_line(rec), flush=True)
        if rec.get("span") == "live_status" and rec.get("status") == "abandoned":
            rc = 2
    return rc


def build_paused_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="traceharness paused",
        description="List the runs that are waiting for a human decision (a harness with `pause` set stops "
                    "before a step's tool calls and waits). Decide with `traceharness decide`.")
    p.add_argument("--out", default=None, metavar="DIR",
                   help="the results directory a `traceharness run --out DIR` is writing (default: every results "
                        "directory under the lab's data/runs/)")
    p.add_argument("--json", action="store_true", help="print the rows as JSON")
    p.add_argument("--lab", default=None, metavar="DIR", help="lab root (default: the one `traceharness serve` uses)")
    return p


def paused_cli(argv: list[str], runs_root: str | None = None) -> int:
    """`traceharness paused [--out DIR]`. Exit 0 always (an empty list is a normal answer)."""
    args = build_paused_parser().parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))
    import json
    from traceharness.core import pause                           # noqa: E402
    from traceharness.backend.results_scope import PRIVATE_DIRS    # noqa: E402
    if args.out:
        out = os.path.abspath(os.path.expanduser(args.out))
        rows = pause.list_paused(os.path.dirname(out), exclude=PRIVATE_DIRS, only_dir=os.path.basename(out))
    else:
        if runs_root is None:
            from traceharness.backend import paths                 # noqa: E402  (after TRACEHARNESS_LAB)
            runs_root = paths.RUNS_ROOT
        rows = pause.list_paused(runs_root, exclude=PRIVATE_DIRS)
    if args.json:
        print(json.dumps(rows, indent=2))
        return 0
    if not rows:
        print("no run is waiting for a decision")
        return 0
    for r in rows:
        left = max(0, int((r.get("deadline_ts") or 0) - time.time()))
        print(f"{r['dir']}/{r['run_id']}  task={r['task_id']}  harness={r['harness_id']}  step={r['step']}  "
              f"times out in {left}s -> {r['on_timeout']}")
        print(f"  why: {pause.clean_text('; '.join(map(str, r['reason'])), keep_newlines=False)}")
        for c in r["pending"]:
            args = {pause.clean_text(k, keep_newlines=False): pause.clean_text(v, keep_newlines=False)
                    for k, v in (c.get("arguments") or {}).items()}
            a = json.dumps(args, ensure_ascii=False)
            print(f"  [{c.get('index')}] {pause.clean_text(str(c.get('name')), keep_newlines=False)} {a}")
    return 0


def build_decide_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="traceharness decide",
        description="Answer a run that is waiting for a human decision: approve, deny, edit one pending call's "
                    "arguments, inject a message, or abort. The decision goes into the run's decision.json "
                    "mailbox; the run records it as an `intervention` span.",
        epilog="approve runs the pending calls; deny skips them (--call N: only that one) and tells the model "
               "a reviewer denied it, with --note; edit replaces the arguments of one call (--call, default 0) "
               "with --args JSON -- the edited call still goes through the permission policy; inject approves "
               "and adds --message as a user message; abort ends the run (exit_reason human_abort).")
    p.add_argument("target", help="a run directory (the one holding ledger.jsonl) or a run id")
    p.add_argument("decision", choices=["approve", "deny", "edit", "inject", "abort"])
    p.add_argument("--note", default="", help="a note for the record (and, for deny, for the model)")
    p.add_argument("--args", default=None, metavar="JSON", help="edit: the new arguments of the call, as a JSON object")
    p.add_argument("--call", type=int, default=None, metavar="N", help="which pending call (0-based; see `traceharness paused`)")
    p.add_argument("--message", default=None, help="inject: the user message to add")
    p.add_argument("--out", default=None, metavar="DIR", help="where to look for a bare run id (default: the lab's data/runs/)")
    p.add_argument("--lab", default=None, metavar="DIR", help="lab root (default: the one `traceharness serve` uses)")
    return p


def decide_cli(argv: list[str], runs_root: str | None = None) -> int:
    """`traceharness decide <run_dir_or_run_id> approve|deny|edit|inject|abort ...`.
    Exit 0 decided, 1 no such run / not waiting, 2 a bad decision."""
    args = build_decide_parser().parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))
    import json
    from traceharness.core import pause                           # noqa: E402
    roots = []
    if args.out:
        roots.append(os.path.abspath(os.path.expanduser(args.out)))
    if runs_root is None:
        from traceharness.backend import paths                     # noqa: E402  (after TRACEHARNESS_LAB)
        runs_root = paths.RUNS_ROOT
    roots.append(runs_root)
    run_dir = pause.find_run_dir(args.target, roots)
    if run_dir is None:
        print(f"no run {args.target!r} (looked in {', '.join(roots)})", file=sys.stderr)
        return 1
    payload = {"decision": args.decision, "note": args.note}
    if args.call is not None:
        payload["call"] = args.call
    if args.message is not None:
        payload["message"] = args.message
    if args.args is not None:
        try:
            payload["args"] = json.loads(args.args)
        except ValueError as exc:
            print(f"--args is not JSON: {exc}", file=sys.stderr)
            return 2
    try:
        dec = pause.submit_decision(run_dir, payload, "cli")
    except pause.NotPaused as exc:
        print(f"{exc} ({run_dir})", file=sys.stderr)
        return 1
    except ValueError as exc:
        print(f"bad decision: {exc}", file=sys.stderr)
        return 2
    print(f"decided: {dec['decision']} for step {dec['step']} of {run_dir}")
    return 0


def _study_rows_or_die(dir_name: str, runs_root: str):
    """`(rows, "")` for a results directory's index.jsonl, or `(None, message)` when there is no
    such study -- the one loader every study-aggregate subcommand below shares, so `oracle`,
    `comparisons` and `fit` fail the same legible way `_dir()` does for the HTTP routes."""
    d = os.path.join(runs_root, dir_name)
    if not os.path.exists(os.path.join(d, "index.jsonl")):
        return None, f"no results dir {dir_name!r} under {runs_root}"
    from traceharness.core.analysis import load_index          # noqa: E402
    return load_index(d), ""


def _add_include_human(p: argparse.ArgumentParser) -> argparse.ArgumentParser:
    p.add_argument("--include-human", action="store_true",
                   help="also count runs a person intervened in (human_intervened); by default the aggregate "
                        "statistics leave them out")
    return p


def build_oracle_parser() -> argparse.ArgumentParser:
    return _add_include_human(argparse.ArgumentParser(
        prog="traceharness oracle",
        description="Agreement between the hidden-test verdict and the strong-suite verdict over "
                    "every run in a results directory (Cohen's kappa, chance-corrected; null with a "
                    "reason when undefined, never NaN) -- the SAME canonical traceharness.core.analysis."
                    "cohens_kappa GET /api/results/<dir>/oracle serves, printed as JSON.",
    ))


def _add_dir_and_lab_args(p: argparse.ArgumentParser) -> argparse.ArgumentParser:
    p.add_argument("dir", help="results directory name under data/runs/")
    p.add_argument("--lab", default=None, metavar="DIR", help="lab root (default: the one `traceharness serve` uses)")
    return p


def oracle_cli(argv: list[str]) -> int:
    """`traceharness oracle <dir>` -- see build_oracle_parser. Exit 0 printed the JSON, 1 no such dir."""
    args = _add_dir_and_lab_args(build_oracle_parser()).parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))
    from traceharness.backend import paths                      # noqa: E402  (after TRACEHARNESS_LAB)
    from traceharness.backend import metrics as M                # noqa: E402
    import json                                                # noqa: E402
    rows, err = _study_rows_or_die(args.dir, paths.RUNS_ROOT)
    if rows is None:
        print(err, file=sys.stderr)
        return 1
    print(json.dumps(M.oracle(rows, include_human=args.include_human), indent=2))
    return 0


def build_comparisons_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="traceharness comparisons",
        description="Every model's task-paired bootstrap comparison of each HARNESS against a "
                    "baseline HARNESS, as {model: {harness: comparison}} -- the SAME "
                    "harness_comparison -> paired_bootstrap path GET /api/results/<dir>/comparisons "
                    "and /metrics's own comparison run, printed as JSON.",
    )
    p.add_argument("--baseline", default=None, metavar="HARNESS",
                   help="baseline harness id (default: 'baseline' when the study has one, else the "
                        "alphabetically first harness -- same fallback as the HTTP route)")
    return _add_include_human(p)


def comparisons_cli(argv: list[str]) -> int:
    """`traceharness comparisons <dir> [--baseline B]` -- see build_comparisons_parser."""
    args = _add_dir_and_lab_args(build_comparisons_parser()).parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))
    from traceharness.backend import paths                      # noqa: E402  (after TRACEHARNESS_LAB)
    from traceharness.backend import metrics as M                # noqa: E402
    import json                                                # noqa: E402
    rows, err = _study_rows_or_die(args.dir, paths.RUNS_ROOT)
    if rows is None:
        print(err, file=sys.stderr)
        return 1
    baseline = M.resolve_baseline_harness(rows, args.baseline)
    print(json.dumps(M.comparisons(rows, baseline, include_human=args.include_human), indent=2))
    return 0


def build_integrity_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="traceharness integrity",
        description="The judge step's integrity read over a results directory -- leakage probes with "
                    "each task's hidden AND strengthened pass@1, weak tests, the agent's self-report "
                    "against the suite, and the Ochiai ranking -- the SAME metrics.integrity "
                    "GET /api/results/<dir>/integrity serves, printed as JSON.",
    )
    p.add_argument("--harness", default="baseline", metavar="HARNESS",
                   help="harness the per-task rows are read under (default 'baseline'; falls back to "
                        "the alphabetically first harness, same as the HTTP route)")
    return p


def integrity_cli(argv: list[str]) -> int:
    """`traceharness integrity <dir> [--harness H]` -- see build_integrity_parser."""
    args = _add_dir_and_lab_args(build_integrity_parser()).parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))
    from traceharness.backend import paths                      # noqa: E402  (after TRACEHARNESS_LAB)
    from traceharness.backend import metrics as M                # noqa: E402
    import json                                                # noqa: E402
    rows, err = _study_rows_or_die(args.dir, paths.RUNS_ROOT)
    if rows is None:
        print(err, file=sys.stderr)
        return 1
    print(json.dumps(M.integrity(args.dir, rows, args.harness), indent=2))
    return 0


def build_patterns_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="traceharness patterns",
        description="Sets of runs over the action alphabet (L list, R read, F search, W write, E edit, "
                    "T run tests, B bash, S submit): the distinct action sequences with their pass rates, "
                    "where the runs of each task diverge, transitions and clusters -- the SAME "
                    "metrics.patterns GET /api/results/<dir>/patterns serves, printed as JSON. With "
                    "--query, the runs whose action string matches a regex against the rest (pass rate "
                    "inside and outside, Ochiai, risk ratio), as GET /api/results/<dir>/query.",
        epilog="example: traceharness patterns prerecorded_mock --harness baseline --query '[WE](?!.*T)' "
               "--unittest > trajectory_tests/test_edit_never_tested.py",
    )
    p.add_argument("--harness", default=None, metavar="HARNESS", help="only runs under this harness (default: all)")
    p.add_argument("--query", default=None, metavar="REGEX", help="a regex over each run's action string")
    p.add_argument("--unittest", action="store_true",
                   help="with --query: print the generated unittest (the query as a regression test) instead of the JSON")
    return p


def patterns_cli(argv: list[str]) -> int:
    """`traceharness patterns <dir> [--harness H] [--query REGEX [--unittest]]` -- see build_patterns_parser.
    Exit 1: no such directory, no runs for the selection, or a bad regex."""
    args = _add_dir_and_lab_args(build_patterns_parser()).parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))
    from traceharness.backend import paths                      # noqa: E402  (after TRACEHARNESS_LAB)
    from traceharness.backend import metrics as M                # noqa: E402
    import json                                                # noqa: E402
    rows, err = _study_rows_or_die(args.dir, paths.RUNS_ROOT)
    if rows is None:
        print(err, file=sys.stderr)
        return 1
    out = M.run_query(args.dir, args.query, args.harness) if args.query is not None else M.patterns(args.dir, args.harness)
    if "error" in out:
        print(out["error"], file=sys.stderr)
        return 1
    if args.query is not None and args.unittest:
        print(out["unittest"], end="")
        return 0
    print(json.dumps(out, indent=2))
    return 0


def build_fit_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="traceharness fit",
        description="The factorial fit summary (leading factor, each factor's SS share and level "
                    "range, interaction share) over a results directory's model x harness design -- "
                    "the SAME factor_summary(anova) the `fit` key of GET /api/results/<dir>/experiment "
                    "carries, printed as JSON. It only summarizes the existing ANOVA table; it never "
                    "refits or adds a second significance test.",
    )
    p.add_argument("--a", dest="a_key", default="model", metavar="KEY", help="factor A column (default: model)")
    p.add_argument("--b", dest="b_key", default="harness_id", metavar="KEY", help="factor B column (default: harness_id)")
    p.add_argument("--outcome", default="hidden_pass", metavar="KEY", help="outcome column (default: hidden_pass)")
    p.add_argument("--hold", action="append", default=[], metavar="COLUMN=VALUE",
                   help="keep rows where COLUMN equals VALUE, then refit. Repeat to hold more than one column")
    return _add_include_human(p)


def _fit_inspection(result: dict) -> dict:
    """Cells and the fit, for a hold or for a grid whose two-factor table cannot be built."""
    return {
        "cells": result.get("cells") or [],
        "contrasts": result.get("contrasts") or [],
        "a_key": result.get("a_key"),
        "b_key": result.get("b_key"),
        "outcome": result.get("outcome"),
        "held": result.get("held"),
        "n_before": result.get("n_before"),
        "n_after": result.get("n_after"),
        "fit": result.get("fit"),
    }


def fit_cli(argv: list[str]) -> int:
    """`traceharness fit <dir>` -- see build_fit_parser.

    A finished model × harness fit with no --hold prints only the `fit` object and exits 0.
    `--hold`, or an insufficient fit that still has cells, prints cells, contrasts, the factor
    names, the hold, and the fit, and exits 0. Exit 1 when no graded row remains or the hold
    matches nothing (stderr). Exit 2 when the hold itself is malformed or names a verdict.
    """
    args = _add_dir_and_lab_args(build_fit_parser()).parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))
    from traceharness.backend import paths                      # noqa: E402  (after TRACEHARNESS_LAB)
    from traceharness.backend import metrics as M                # noqa: E402
    import json                                                # noqa: E402
    rows, err = _study_rows_or_die(args.dir, paths.RUNS_ROOT)
    if rows is None:
        print(err, file=sys.stderr)
        return 1
    try:
        holds = [M.parse_hold(spec) for spec in (args.hold or [])]
        M.validate_holds(rows, holds, args.a_key, args.b_key, args.outcome)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    result = M.experiment(rows, args.a_key, args.b_key, args.outcome, holds=holds, include_human=args.include_human)
    fit = result.get("fit") if isinstance(result.get("fit"), dict) else {}
    cells = result.get("cells") or []
    reason = fit.get("reason")
    # No graded rows, a hold that matched nothing, or a bad hold that reached the fitter.
    if reason in ("hold_excluded_every_row", "no_graded_runs", "bad_hold") or (
            not cells and "leading_factor" not in fit):
        print(json.dumps(result, indent=2), file=sys.stderr)
        return 1
    # A successful no-hold fit keeps the previous stdout: the fit object alone.
    if not args.hold and "leading_factor" in fit:
        print(json.dumps(fit, indent=2))
        return 0
    print(json.dumps(_fit_inspection(result), indent=2))
    return 0


def sources_cli(argv: list[str]) -> int:
    """`traceharness sources` -- included grids, import adapters, and benchmarks that are not loaded.

    Read-only. Does not read data/runs/captured and does not start a server."""
    p = argparse.ArgumentParser(
        prog="traceharness sources",
        description="List the result grids on disk, the import adapters, and the benchmarks this "
                    "lab does not load. captured is not listed and is not read.",
    )
    p.add_argument("--lab", default=None, metavar="DIR", help="lab root (default: the one `traceharness serve` uses)")
    args = p.parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))
    from traceharness.backend import paths                      # noqa: E402  (after TRACEHARNESS_LAB)
    from traceharness.backend import metrics as M                # noqa: E402
    import json                                                # noqa: E402
    print(json.dumps(M.source_catalog(paths.RUNS_ROOT), indent=2))
    return 0



def _port_is_explicit(argv: list[str] | None) -> bool:
    """True when the user named a port (flag or TRACEHARNESS_PORT): then we never move it."""
    args = sys.argv[1:] if argv is None else argv
    return "TRACEHARNESS_PORT" in os.environ or any(a == "--port" or a.startswith("--port=") for a in args)


def _port_free(host: str, port: int) -> bool:
    import socket
    fam = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(fam, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((host, port))
            return True
        except OSError:
            return False


def _pick_port(host: str, port: int, explicit: bool) -> int | None:
    """The port to serve on. A busy default port used to fail inside uvicorn *after* the browser
    had been told to open it, so the tab showed whatever else was listening there (often an older
    traceharness). Now: a busy default moves to the next free port and says so; a busy port the user
    asked for by name is an error, stated before anything opens."""
    if _port_free(host, port):
        return port
    if explicit:
        print(f"traceharness: port {port} is already in use. Stop the other server, or pick another "
              f"port with --port.", file=sys.stderr)
        return None
    for alt in range(port + 1, port + 21):
        if _port_free(host, alt):
            print(f"  port {port} is busy (another server, perhaps an older traceharness); using {alt}.",
                  file=sys.stderr)
            return alt
    print(f"traceharness: ports {port}-{port + 20} are all in use; pick one with --port.", file=sys.stderr)
    return None

def main(argv: list[str] | None = None) -> int:
    # The project was called holdstill until 2026-09-03. Honour the old environment variables so
    # existing scripts and shells keep working; the new names win when both are set.
    for new, olds in (("TRACEHARNESS_LAB", ("SINGLETREE_LAB", "ARGUS_LAB", "HOLDSTILL_LAB")),
                      ("TRACEHARNESS_PORT", ("SINGLETREE_PORT", "ARGUS_PORT", "HOLDSTILL_PORT")),
                      ("TRACEHARNESS_HOST", ("SINGLETREE_HOST", "ARGUS_HOST", "HOLDSTILL_HOST")),
                      ("TRACEHARNESS_NO_BROWSER", ("SINGLETREE_NO_BROWSER", "ARGUS_NO_BROWSER", "HOLDSTILL_NO_BROWSER"))):
        for old in olds:
            if old in os.environ and new not in os.environ:
                os.environ[new] = os.environ[old]

    # One name, one command. `traceharness run ...` forwards to the runner so nobody has to type
    # `python -m traceharness.core.runner`; `traceharness import <path>` forwards to the import
    # adapters, which until now could only be reached over HTTP; `traceharness serve` is the
    # explicit form of the default. A bare invocation still serves, because the handout and the
    # lab deck both say `python3 -m traceharness --no-browser` and those must keep working.
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "run":
        from traceharness.core import runner  # noqa: E402
        sys.argv = ["traceharness run"] + argv[1:]
        return runner.main() or 0
    if argv and argv[0] == "agents":
        from traceharness.agents.run import main as agents_main  # noqa: E402
        return agents_main(argv[1:])
    if argv and argv[0] == "watch":
        return watch_cli(argv[1:])
    if argv and argv[0] == "import":
        return import_cli(argv[1:])
    if argv and argv[0] == "paused":
        return paused_cli(argv[1:])
    if argv and argv[0] == "decide":
        return decide_cli(argv[1:])
    if argv and argv[0] == "oracle":
        return oracle_cli(argv[1:])
    if argv and argv[0] == "comparisons":
        return comparisons_cli(argv[1:])
    if argv and argv[0] == "fit":
        return fit_cli(argv[1:])
    if argv and argv[0] == "integrity":
        return integrity_cli(argv[1:])
    if argv and argv[0] == "patterns":
        return patterns_cli(argv[1:])
    if argv and argv[0] == "sources":
        return sources_cli(argv[1:])
    if argv and argv[0] == "version":
        from traceharness.shared.versions import main as version_main  # noqa: E402
        return version_main(argv[1:])
    if argv and argv[0] == "hf":
        from traceharness.catalog.hf import main as hf_main  # noqa: E402
        return hf_main(argv[1:])
    if argv and argv[0] == "recommend":
        from traceharness.catalog.recommend import main as recommend_main  # noqa: E402
        return recommend_main(argv[1:])
    if argv and argv[0] == "import-swebench":
        from traceharness.importers_swebench import main as swebench_main  # noqa: E402
        return swebench_main(argv[1:])
    if argv and argv[0] == "doctor":
        from traceharness.shared.doctor import main as doctor_main  # noqa: E402
        return doctor_main(argv[1:])
    if argv and argv[0] == "livesentinel":
        from traceharness.livesentinel.__main__ import main as livesentinel_main  # noqa: E402
        return livesentinel_main(argv[1:])
    if argv and argv[0] == "capture":
        if len(argv) > 1 and argv[1] == "export":
            from traceharness.capture.exchange import export_main  # noqa: E402
            return export_main(argv[2:])
        if len(argv) > 1 and argv[1] == "import":
            from traceharness.capture.exchange import import_main  # noqa: E402
            return import_main(argv[2:])
        from traceharness.capture.__main__ import main as capture_main  # noqa: E402
        return capture_main(argv[1:])
    if argv and argv[0] == "runner":
        from traceharness.runner.cli import main as runner_main  # noqa: E402
        return runner_main(argv[1:])
    if argv and argv[0] == "native-prompts":
        from traceharness.runner_service.native_prompt_cli import main as native_prompts_main  # noqa: E402
        return native_prompts_main(argv[1:])
    if argv and argv[0] == "remote":
        from traceharness.remote.cli import main as remote_main  # noqa: E402
        return remote_main(argv[1:])
    if argv and argv[0] == "mcp":
        from traceharness.mcp_server.cli import main as mcp_main  # noqa: E402
        return mcp_main(argv[1:])
    if argv and argv[0] == "serve":
        argv = argv[1:]

    args = build_parser().parse_args(argv)
    if args.lab:
        os.environ["TRACEHARNESS_LAB"] = os.path.abspath(os.path.expanduser(args.lab))

    from traceharness.backend import paths  # noqa: E402  (after TRACEHARNESS_LAB is set)

    if args.paths:
        import json
        print(json.dumps(paths.describe(), indent=2))
        return 0

    if args.export_field:
        from traceharness.backend.field import export_field   # noqa: E402
        picked = [x.strip() for x in args.export_results.split(",")] if args.export_results else ["prerecorded_mock"]
        from traceharness.backend.results_scope import confirm_private_export  # noqa: E402
        if not confirm_private_export(picked, paths.RUNS_ROOT, args.yes, sys.stdin.isatty(), input):
            print("export cancelled: captured runs need an explicit yes (pass --yes in a script)", file=sys.stderr)
            return 1
        info = export_field(picked[0], args.export_field)
        print(f"wrote {info['path']}  ({info['bytes'] / 1e6:.1f} MB, {info['runs']} runs, "
              f"{info['harnesses']} harnesses, {info['tasks']} tasks, results: {info['results']})")
        print("  open it directly in a browser; no server needed.")
        return 0

    if args.export:
        from traceharness.backend.static_export import build  # noqa: E402
        picked = [x.strip() for x in args.export_results.split(",")] if args.export_results else None
        if picked:
            from traceharness.backend.results_scope import confirm_private_export  # noqa: E402
            if not confirm_private_export(picked, paths.RUNS_ROOT, args.yes, sys.stdin.isatty(), input):
                print("export cancelled: captured runs need an explicit yes (pass --yes in a script)", file=sys.stderr)
                return 1
        from traceharness.backend.static_export import DEFAULT_RUNS
        info = build(args.export, picked, DEFAULT_RUNS if args.export_runs is None else args.export_runs,
                     compress_data=args.export_compress_data)
        print(f"wrote {info['path']}  ({info['bytes']/1_000_000:.1f} MB, "
              f"{info['endpoints']} endpoints, {info['embedded_run_details']} run details, "
              f"limit {info['runs_embedded']} per dataset, "
              f"results: {', '.join(info['results'])})")
        if info["failed"]:
            print(f"  {len(info['failed'])} endpoint(s) not captured:", file=sys.stderr)
            for u, why in info["failed"][:8]:
                print(f"    {u} -> {why}", file=sys.stderr)
            return 1
        print("  open it directly in a browser; no server needed.")
        return 0

    from traceharness.backend.app import app  # noqa: E402
    from traceharness.backend.guard import set_bound_host  # noqa: E402
    set_bound_host(args.host)

    if args.remote_label:
        return _serve_remote(args)

    port = _pick_port(args.host, args.port, explicit=_port_is_explicit(argv))
    if port is None:
        return 1
    args.port = port
    from traceharness.backend.guard import set_bound_port, codespaces_host  # noqa: E402
    set_bound_port(port)
    url = f"http://{'127.0.0.1' if args.host in ('0.0.0.0', '::') else args.host}:{args.port}"
    cs = codespaces_host()
    if cs:
        print(f"  GitHub Codespaces: open https://{cs} (the Ports tab also links it)")
    from traceharness.backend.pause_api import startup_notice  # noqa: E402
    notice = startup_notice()
    if notice:
        print(notice)
    key = "set" if os.environ.get("OPENROUTER_API_KEY") else "NOT set"
    print(f"traceharness {__version__} -> {url}   (lab root: {paths.LAB_ROOT}; OpenRouter key: {key})")
    if not paths.describe()["dist_built"]:
        print("  note: the UI is not built; the API is still served. "
              "Build it with: cd traceharness/frontend && npm install && npm run build", file=sys.stderr)

    if not args.no_browser and os.environ.get("TRACEHARNESS_NO_BROWSER") != "1":
        try:
            import threading
            import webbrowser
            threading.Timer(1.0, lambda: webbrowser.open(url)).start()
        except Exception:  # pragma: no cover - headless hosts
            pass

    # Tell `traceharness mcp` (and anything else on this machine) where this lab's console listens.
    from traceharness.backend import console_file  # noqa: E402
    from traceharness.backend.app import SHUTDOWN_HOOKS  # noqa: E402
    import atexit
    try:
        if console_file.claim(paths.DATA_ROOT, pid=os.getpid(), port=args.port, host=args.host, url=url,
                              version=__version__, lab_root=paths.LAB_ROOT):
            pid = os.getpid()
            SHUTDOWN_HOOKS.append(lambda: console_file.release(paths.DATA_ROOT, pid))    # SIGTERM / Ctrl-C
            atexit.register(console_file.release, paths.DATA_ROOT, pid)                   # any other exit
    except OSError as e:  # a read-only lab still serves; agents then find it by probing the port
        print(f"  note: could not write {console_file.file_path(paths.DATA_ROOT)}: {e}", file=sys.stderr)

    import uvicorn
    uvicorn.run(app, host=args.host, port=args.port, log_level=args.log_level)
    return 0



def _serve_remote(args) -> int:
    """The console on another machine: one folder, a Unix socket only its owner can reach, ready line, and a stop
    when the SSH connection that started it goes away (its stdin closes)."""
    import signal
    import threading
    from traceharness.backend import paths  # noqa: E402
    from traceharness.backend.app import app  # noqa: E402
    from traceharness.remote import mode  # noqa: E402
    try:
        mode.enable(args.remote_label, os.path.realpath(paths.LAB_ROOT), args.remote_back)
    except ValueError as e:
        print(f"traceharness: {e}", file=sys.stderr)
        return 2
    if not args.uds:
        print("traceharness: --remote-label needs --uds", file=sys.stderr)
        return 2
    sock = os.path.abspath(args.uds)
    try:
        mode.private_dir(os.path.dirname(sock))
    except ValueError as e:
        print(f"traceharness: {e}", file=sys.stderr)
        return 2
    if os.path.lexists(sock):
        os.unlink(sock)

    def ready():
        for _ in range(600):
            if os.path.exists(sock):
                print(mode.READY_LINE, flush=True)
                return
            time.sleep(0.05)

    def watch_stdin():
        # the computer sends a byte every few seconds; its end of input, or a silence as long as --remote-idle (a network
        # that dropped without closing anything), stops the helper
        import select
        fd = sys.stdin.fileno()
        try:
            while True:
                ready, _, _ = select.select([fd], [], [], max(1, args.remote_idle))
                if not ready or not os.read(fd, 4096):
                    break
        except (OSError, ValueError):
            pass
        os.kill(os.getpid(), signal.SIGTERM)

    threading.Thread(target=ready, daemon=True).start()
    threading.Thread(target=watch_stdin, daemon=True).start()
    def remove_socket():
        if os.path.lexists(sock):
            os.unlink(sock)

    # uvicorn re-raises SIGTERM after its graceful shutdown, so the app's shutdown hooks are the last code that runs
    from traceharness.backend.app import SHUTDOWN_HOOKS  # noqa: E402
    SHUTDOWN_HOOKS.append(remove_socket)
    import uvicorn
    try:
        uvicorn.run(app, uds=sock, log_level=args.log_level)
    finally:
        remove_socket()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
