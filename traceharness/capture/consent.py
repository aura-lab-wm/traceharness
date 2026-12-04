"""Permission before live capture reads sessions on this machine.

`--watch` and `--backfill` read real coding-agent sessions into data/runs/captured/. They start only
with a yes:

  * typed at a terminal, which is then recorded in ~/.traceharness/capture.json as
    {"consent": {"given_at": "<UTC ISO time>", "how": "terminal"}}, so a later start with no terminal
    (a LaunchAgent, cron, a script) may proceed;
  * `--yes`, the same answer given on the command line, for that start only (it is not recorded);
  * a yes recorded earlier.

With no terminal to ask and no yes, capture does not start. The website cannot give this answer.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone

PROMPT = (
    "Live capture reads coding-agent sessions on this machine into "
    "data/runs/captured/. Type yes to start: "
)


def _tilde(path: str) -> str:
    home = os.path.expanduser("~").rstrip(os.sep)
    return "~" + path[len(home):] if home and (path == home or path.startswith(home + os.sep)) else path


def prompt_for(roots, dest: str) -> str:
    """The question, naming every folder capture will read and where the runs go."""
    listed = "".join(f"  {_tilde(r)}\n" for r in roots)
    return (f"Live capture will read coding-agent sessions in these folders:\n{listed}"
            f"and write them as private runs to {dest}.\nType yes to start: ")

NO_TERMINAL = (
    "Live capture reads coding-agent sessions on this machine, and there is no terminal here to ask. "
    "Pass --yes to confirm, or run it once at a terminal and type yes (that answer is remembered)."
)


def confirm_live_capture(*, assume_yes: bool, isatty: bool, ask, recorded: bool = False, record=None,
                         roots=None, dest: str = "") -> bool:
    """True only when capture may read. `ask` is called only for a person at a terminal, and a yes
    typed there is passed to `record`; a record that cannot be written does not undo the yes."""
    if assume_yes or recorded:
        return True
    if not isatty:
        return False
    try:
        answer = ask(prompt_for(roots, dest) if roots else PROMPT)
    except EOFError:
        return False
    if not (isinstance(answer, str) and answer.strip().lower() == "yes"):
        return False
    if record is not None:
        try:
            record()
        except OSError:
            pass
    return True


def recorded(path: str | None = None) -> bool:
    from .allowlist import _load_doc
    given = _load_doc(path).get("consent")
    return isinstance(given, dict) and isinstance(given.get("given_at"), str) and bool(given["given_at"])


def record(path: str | None = None) -> None:
    from .allowlist import _load_doc, _save_doc
    doc = _load_doc(path)
    when = datetime.now(timezone.utc).isoformat(timespec="seconds")
    _save_doc(dict(doc, consent={"given_at": when, "how": "terminal"}), path)
