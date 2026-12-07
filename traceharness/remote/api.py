"""The console's routes for working on another machine (docs/REMOTE.md).

  GET  /api/remote/hosts       the Host aliases and patterns of ~/.ssh/config
  POST /api/remote/check       {host, folder?}: what the machine has (Python, the folder, its datasets, the install)
  POST /api/remote/connect     {host, folder?}: start (or reuse) the connection; its steps
  GET  /api/remote/status?id=  the connection's steps, then its address; with no id, every connection still open
  POST /api/remote/disconnect  {id}: stop it, and the helper on the machine

A console that is itself on another machine answers 404 here: it does not connect further.
"""
from __future__ import annotations

import os

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from . import connect, mode, ssh as S

DEFAULT_FOLDER = "~/traceharness-lab"
router = APIRouter(prefix="/api/remote")


class HostIn(BaseModel):
    host: str
    folder: str | None = None


class IdIn(BaseModel):
    id: str


def _here_only() -> None:
    if mode.REMOTE:
        raise HTTPException(404, "Not found")


def _hosts() -> dict:
    path = os.path.join(os.path.expanduser("~"), ".ssh", "config")
    try:
        with open(path, encoding="utf-8") as f:
            return S.read_hosts(f.read())
    except OSError:
        return {"aliases": [], "patterns": []}


def _ssh() -> str:
    return os.environ.get("TRACEHARNESS_SSH", "ssh")


def _checked(body: HostIn) -> tuple[str, str]:
    _here_only()
    if not S.valid_host(body.host, _hosts()):
        raise HTTPException(400, "That machine is not in your SSH config.")
    folder = (body.folder or DEFAULT_FOLDER).strip()
    if not folder or len(folder) > 1024 or any(c in folder for c in "\x00\n\r"):
        raise HTTPException(400, "That folder name cannot be used.")
    return body.host, folder


@router.get("/hosts")
def hosts():
    _here_only()
    return _hosts()


@router.post("/check")
def check(body: HostIn):
    host, folder = _checked(body)
    return connect.check(host, folder, ssh=_ssh())


@router.post("/connect")
def start(body: HostIn, request: Request):
    host, folder = _checked(body)
    from traceharness.backend.guard import _BOUND_PORT
    port = _BOUND_PORT["value"] or request.url.port or 8765
    return connect.connect(host, folder, f"http://127.0.0.1:{port}", ssh=_ssh()).as_dict()


@router.get("/status")
def status(id: str | None = None):
    """One connection's steps, or with no id every connection still open (the badge lists them)."""
    _here_only()
    if id is None:
        return {"connections": connect.live()}
    c = connect.get(id)
    if c is None:
        raise HTTPException(404, "No such connection.")
    return c.as_dict()


@router.post("/disconnect")
def disconnect(body: IdIn):
    _here_only()
    c = connect.get(body.id)
    if c is None:
        return {"stopped": False}
    c.stop()
    return {"stopped": True}
