"""The capture allow-list: which directories the spine may read.

Stored in ~/.traceharness/capture.json (TRACEHARNESS_CAPTURE_CONFIG overrides the location):

    {"paths": ["~/.claude/projects", "/Users/me/work/sessions"]}

Each entry is a folder (or one session file). `~` is expanded when the list is read. A source's default
folder may be listed by name before its tool has ever run; `--allow-defaults` adds only the ones that
exist. Other keys in the file are kept by every
writer. Writers: `python -m traceharness.capture --allow DIR | --allow-defaults | --disallow DIR`, and
POST /api/capture/allowlist from the console. Paths are compared after `realpath`, so a symlink or a
worktree path cannot point the spine at a directory that was never added. A missing, corrupt or
malformed config allows nothing. The console may add less than the CLI (update_from_console), and
every change is kept, old and new, under "changes" (the last MAX_CHANGES).
"""
from __future__ import annotations

import json
import os
import tempfile

#: refuse a list or an entry past these; a real allow-list is a handful of folders
MAX_ENTRIES = 64
MAX_PATH = 4096
#: how many allow-list changes the file remembers (old and new list, when, and from where)
MAX_CHANGES = 20
#: folders under the home folder the console may never add, whatever links lead there
SENSITIVE = (".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store",
             os.path.join(".config", "gcloud"), os.path.join("Library", "Keychains"), ".traceharness")


def config_path() -> str:
    return (os.environ.get("TRACEHARNESS_CAPTURE_CONFIG")
            or os.path.join(os.path.expanduser("~"), ".traceharness", "capture.json"))


def load_paths(path: str | None = None) -> list[str]:
    raw = _entries(_load_doc(path))
    return [os.path.realpath(os.path.expanduser(x)) for x in raw]


def is_allowed(candidate: str, roots: list[str]) -> bool:
    return inside(os.path.realpath(candidate), roots)


def inside(real: str, roots: list[str]) -> bool:
    """is_allowed for a path already resolved by realpath."""
    for r in roots:
        base = r.rstrip(os.sep) or os.sep
        if real == base or real.startswith(base.rstrip(os.sep) + os.sep):
            return True
    return False


# --------------------------------------------------------------------------- writing
def default_roots() -> list[str]:
    """Every source's home folder, as written in the registry (with `~`)."""
    from .adapters import REGISTRY      # adapters imports this module
    out: list[str] = []
    for a in REGISTRY:
        for r in a.default_roots:
            if r not in out:
                out.append(r)
    return out


def existing_defaults() -> list[str]:
    """The default folders that are on this computer: what `defaults` adds, from the CLI or the console."""
    return [r for r in default_roots() if os.path.isdir(_real(r))]


def describe(path: str | None = None) -> dict:
    """The allow-list as the CLI prints it and the API serves it."""
    defaults = {os.path.realpath(os.path.expanduser(r)) for r in default_roots()}
    entries = []
    for raw in _entries(_load_doc(path)):
        real = os.path.realpath(os.path.expanduser(raw))
        entries.append({"path": raw, "exists": os.path.exists(real), "default": real in defaults})
    changes = _load_doc(path).get("changes")
    return {"file": path or config_path(), "paths": entries,
            "changes": changes[-MAX_CHANGES:] if isinstance(changes, list) else []}


def update(add: list = (), remove: list = (), defaults: bool = False, path: str | None = None,
           via: str = "cli") -> list[str]:
    """Add and remove entries in one write; returns the stored list. Raises ValueError, writing
    nothing, on any bad entry or on removing one that is not listed. A change is logged with the old
    and the new list, and `via` (cli or console)."""
    doc = _load_doc(path)
    current = _entries(doc)
    before = list(current)
    known = {_real(x) for x in current}
    for entry in [_checked(p) for p in [*(existing_defaults() if defaults else []), *add]]:
        if _real(entry) not in known:
            current.append(entry)
            known.add(_real(entry))
    for p in remove:
        if not isinstance(p, str) or not p.strip():
            raise ValueError("an allow-list entry must be a non-empty path")
        drop = _real(p)
        if not any(_real(x) == drop for x in current):
            raise ValueError(f"{p} is not on the allow-list")
        current = [x for x in current if _real(x) != drop]
    if len(current) > MAX_ENTRIES:
        raise ValueError(f"the allow-list holds at most {MAX_ENTRIES} entries")
    if current == before:
        return current
    from datetime import datetime, timezone
    log = doc.get("changes") if isinstance(doc.get("changes"), list) else []
    log = log[-(MAX_CHANGES - 1):] + [{"at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                       "via": via, "old": before, "new": current}]
    _save_doc(dict(doc, paths=current, changes=log), path)
    return current


def update_from_console(add: list = (), remove: list = (), defaults: bool = False,
                        path: str | None = None) -> list[str]:
    """The console's narrower write. It may add only an agent's session folder, or a folder below
    one, that exists inside the home folder (console_entry); with `defaults`, only the session
    folders that exist. It may remove any listed entry. Broader folders are added at a terminal."""
    entries = [console_entry(p) for p in [*(existing_defaults() if defaults else []), *add]]
    return update(add=entries, remove=remove, path=path, via="console")


def console_entry(p) -> str:
    """The stored form of a folder the console asks to add, or ValueError saying why it may not."""
    if not isinstance(p, str) or not p.strip() or "\x00" in p or len(p) > MAX_PATH:
        raise ValueError("an allow-list entry must be a path")
    full = os.path.normpath(os.path.expanduser(p))
    if not os.path.isabs(full):
        raise ValueError(f"{p} is not an absolute path")
    real = os.path.realpath(full)
    home = os.path.realpath(os.path.expanduser("~"))
    if real == os.sep:
        raise ValueError(f"{p} is the root folder")
    if real == home:
        raise ValueError(f"{p} is your home folder")
    for name in SENSITIVE:
        guarded = os.path.realpath(os.path.join(home, name))
        if real == guarded or real.startswith(guarded + os.sep):
            raise ValueError(f"{p} is a sensitive folder (~/{name}); capture never reads it")
    if not real.startswith(home + os.sep):
        raise ValueError(f"{p} is outside your home folder")
    if not os.path.isdir(real):
        raise ValueError(f"{p} does not exist")
    roots = {_real(r): r for r in default_roots()}
    if real in roots:
        return roots[real]
    if any(r.startswith(real + os.sep) for r in roots):
        raise ValueError(f"{p} holds an agent's session folder; add the session folder itself")
    if not any(real.startswith(r + os.sep) for r in roots):
        raise ValueError(f"{p} is not inside an agent's session folder ({', '.join(default_roots())}). "
                         f"Add a broader folder from a terminal: python -m traceharness.capture --allow DIR")
    return real


def add(paths: list, path: str | None = None) -> list[str]:
    return update(add=paths, path=path)


def add_defaults(path: str | None = None) -> list[str]:
    return update(defaults=True, path=path)


def remove(paths: list, path: str | None = None) -> list[str]:
    return update(remove=paths, path=path)


def _real(p: str) -> str:
    return os.path.realpath(os.path.expanduser(p))


def _checked(p) -> str:
    """The form an entry is stored in, or ValueError. A default folder keeps its `~` spelling and
    may be missing (its tool has not run yet); anything else must be an absolute path that exists."""
    if not isinstance(p, str) or not p.strip():
        raise ValueError("an allow-list entry must be a non-empty path")
    if "\x00" in p or len(p) > MAX_PATH:
        raise ValueError("an allow-list entry has a NUL byte or is too long")
    if p in default_roots():
        return p
    full = os.path.expanduser(p)
    if not os.path.isabs(full):
        raise ValueError(f"{p} is not an absolute path")
    full = os.path.normpath(full)
    if _real(full) in {_real(r) for r in default_roots()}:
        return next(r for r in default_roots() if _real(r) == _real(full))
    if not os.path.exists(full):
        raise ValueError(f"{p} does not exist")
    return full


def _entries(doc: dict) -> list[str]:
    raw = doc.get("paths") if isinstance(doc, dict) else None
    if not isinstance(raw, list):
        return []
    return [x for x in raw if isinstance(x, str) and x.strip()]


def _load_doc(path: str | None = None) -> dict:
    p = path or config_path()
    try:
        with open(p, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save_doc(doc: dict, path: str | None = None) -> None:
    p = path or config_path()
    directory = os.path.dirname(os.path.abspath(p))
    os.makedirs(directory, mode=0o700, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".tmp-capture-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.chmod(tmp, 0o600)
        os.replace(tmp, p)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
