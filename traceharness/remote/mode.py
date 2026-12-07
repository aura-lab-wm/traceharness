"""Remote mode: the console this computer starts on another machine over SSH (docs/REMOTE.md).

There it reads and adds the datasets of one folder: workspaces, imports from inside the folder and Hugging Face
downloads. Runs, the judge, session recording, keys and the assistant are refused here, by the server, whatever the
page shows. `enable` is called once, from `traceharness serve --remote-label`, before the server starts.
"""
from __future__ import annotations

import os
import re
import stat

from fastapi import APIRouter
from starlette.requests import Request
from starlette.responses import JSONResponse

from traceharness.shared.contract import MESSAGES, REMOTE_OFF

#: Printed once the socket answers; the computer that started the helper waits for it.
READY_LINE = "traceharness remote ready"

LABEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$")
BACK = re.compile(r"^http://(127\.0\.0\.1|localhost):[0-9]{1,5}$")

#: Writes a remote console takes: workspaces, imports and Hugging Face downloads.
WRITES = ("/api/workspaces", "/api/import", "/api/hf/", "/api/real/import", "/api/harness/compile")
#: Reads it refuses too: the other machine's own coding-agent sessions are not the folder's.
CLOSED = ("/api/capture",)
SAFE = ("GET", "HEAD", "OPTIONS")

REMOTE: dict | None = None
_ROOT: str | None = None


def enable(label: str, folder: str, back: str | None) -> None:
    """Put this server in remote mode for `folder` (absolute), named `label`, with `back` the console to return to."""
    global REMOTE, _ROOT
    if not LABEL.fullmatch(label or ""):
        raise ValueError(f"not a machine name: {label!r}")
    if not folder or not os.path.isabs(folder):
        raise ValueError(f"the folder must be an absolute path: {folder!r}")
    if back is not None and not BACK.fullmatch(back):
        raise ValueError(f"the way back must be this computer's console (http://127.0.0.1:<port>): {back!r}")
    REMOTE = {"label": label, "folder": folder, "back": back}
    _ROOT = os.path.realpath(folder)


def disable() -> None:
    global REMOTE, _ROOT
    REMOTE, _ROOT = None, None


def private_dir(path: str) -> None:
    """Make `path` a directory only this user can enter, or refuse: a link in its place, or a folder someone else owns
    (on a shared machine another user could have made it first), raises ValueError."""
    os.makedirs(path, mode=0o700, exist_ok=True)
    st = os.lstat(path)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid():
        raise ValueError(f"{path} is not a folder of this user's; remove it and connect again")
    os.chmod(path, 0o700)


def reasons() -> dict:
    return {cid: "remote_off" for cid in REMOTE_OFF} if REMOTE else {}


def inside(path: str) -> bool:
    """Is `path` the folder or under it, after `~`, `..` and links are resolved?"""
    if _ROOT is None:
        return True
    real = os.path.realpath(os.path.expanduser(path))
    return real == _ROOT or real.startswith(_ROOT + os.sep)


def allowed(method: str, path: str) -> bool:
    if REMOTE is None:
        return True
    if any(path == p or path.startswith(p + "/") for p in CLOSED):
        return False
    return method.upper() in SAFE or any(path.startswith(p) for p in WRITES)


def refusal(what: str = "This") -> str:
    return MESSAGES["remote_off"].format(what=what)


def guard():
    """Middleware: refuse what remote mode leaves off. Registered inside the Host and Origin guard."""
    async def middleware(request: Request, call_next):
        if not allowed(request.method, request.url.path):
            return JSONResponse({"detail": refusal()}, status_code=403)
        return await call_next(request)
    return middleware


router = APIRouter(prefix="/api/remote")


@router.get("/here")
def here():
    """Which machine this console runs on: null here, the label, folder and way back on another machine."""
    return {"remote": REMOTE}
