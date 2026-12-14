"""The task sets over HTTP (backend/task_sets.py):

  GET  /api/task-sets          the lab's tasks and the sets beside them, and the benchmarks of the Hub read as tasks
  POST /api/task-sets/import   {name, zip_b64, filename?, trusted: true}: a zip of task folders, kept as the set `name`
  GET  /api/task-sets/hub/search?q=   datasets of the Hub matching q, most downloaded first
  GET  /api/task-sets/hub/check?dataset=  whether a Hub dataset is function tasks this can run, and if not, what it holds
  POST /api/task-sets/hub      {dataset, limit?, trusted: true}: the first rows of a function benchmark of the Hub, kept as a set
  POST /api/task-sets/folder   {name, path, trusted: true}: a folder of task folders on this computer
  POST /api/task-sets/remote   {name, host, folder, trusted: true}: a folder of task folders on a machine of the SSH config

Both writes put code on this computer that runs when a run is graded, so both pass the settings key's gate first.
"""
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, StrictInt

from . import task_sets as T
from .confine import log_error


class ZipIn(BaseModel):
    name: str
    zip_b64: str
    filename: Optional[str] = None
    trusted: bool = False         # the caller's word that this code may run on this computer


class HubIn(BaseModel):
    dataset: str
    limit: StrictInt = 20
    trusted: bool = False


class FolderIn(BaseModel):
    name: str
    path: str
    trusted: bool = False


class RemoteIn(BaseModel):
    name: str
    host: str
    folder: str
    trusted: bool = False


def _gate(request: Request) -> None:
    """The gate of every write that can put code on this computer, the same as the settings key's: a console
    reachable beyond this computer wants its pause token; a local one, the live token when one is set."""
    from . import pause_api, live_sessions_api
    if pause_api.token_required():
        pause_api._check_token(request.headers.get(pause_api.TOKEN_HEADER))
    else:
        live_sessions_api.require_writer(request)


def _must_trust(trusted: bool) -> None:
    if trusted is not True:
        raise HTTPException(400, "A task's tests are code that runs on this computer when a run is graded: say you trust it (trusted: true).")


def make_router(store: T.Store, changed=lambda: None) -> APIRouter:
    """`changed` is called after a set is kept, so the task list other pages read is fresh."""
    router = APIRouter()

    @router.get("/api/task-sets")
    def sets():
        return {"sets": store.sets(),
                "hub": [{"dataset": d, "label": k["label"], "set": k["set"], "have": k["set"] in {s["id"] for s in store.sets()}} for d, k in T.HUB.items()],
                "max_zip": T.MAX_ZIP}

    @router.post("/api/task-sets/import")
    def import_zip(body: ZipIn, request: Request):
        _gate(request)
        _must_trust(body.trusted)
        try:
            made = store.import_zip_b64(body.name.strip(), body.zip_b64, body.filename or "")
        except T.Refused as e:
            raise HTTPException(400, str(e)) from None
        changed()
        return made

    @router.get("/api/task-sets/hub/search")
    def hub_search(q: str = ""):
        from ..catalog import hf_fetch as H
        try:
            return {"datasets": H.search(q.strip(), limit=20) if q.strip() else []}
        except H.HubError as e:
            raise HTTPException(502, f"Hugging Face: {e}") from None
        except H.HFError as e:
            raise HTTPException(400, str(e)) from None

    @router.get("/api/task-sets/hub/check")
    def hub_check(dataset: str):
        from ..catalog import hf_fetch as H
        try:
            return T.hub_check(dataset.strip())
        except H.HubError as e:
            raise HTTPException(502, f"Hugging Face: {e}") from None
        except H.HFError as e:
            raise HTTPException(400, str(e)) from None

    @router.post("/api/task-sets/hub")
    def import_hub(body: HubIn, request: Request):
        from ..catalog import hf_fetch as H
        _gate(request)
        _must_trust(body.trusted)
        try:
            made = T.import_from_hub(store, body.dataset.strip(), body.limit)
        except T.Refused as e:
            raise HTTPException(400, str(e)) from None
        except H.HubError as e:
            raise HTTPException(502, f"Hugging Face: {e}") from None
        except H.HFError as e:
            raise HTTPException(400, str(e)) from None
        except OSError as e:
            raise HTTPException(500, f"Could not keep the tasks (error id {log_error('task set from the hub', e)}).") from None
        changed()
        return made

    @router.post("/api/task-sets/folder")
    def import_folder(body: FolderIn, request: Request):
        _gate(request)
        _must_trust(body.trusted)
        try:
            made = store.import_folder(body.name.strip(), body.path.strip())
        except T.Refused as e:
            raise HTTPException(400, str(e)) from None
        changed()
        return made

    @router.post("/api/task-sets/remote")
    def import_remote(body: RemoteIn, request: Request):
        import base64
        import subprocess
        from ..remote import api as RA, ssh as S
        _gate(request)
        _must_trust(body.trusted)
        host, folder = RA._host(body.host), RA._folder(body.folder)
        try:
            r = subprocess.run([*S.ssh_args(host, RA._ssh()), T.pack_command(folder)], capture_output=True, timeout=120, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise HTTPException(504, f"{host} did not answer within two minutes.") from None
        except OSError as e:
            raise HTTPException(500, f"Could not run ssh on this computer (error id {log_error('task set over ssh', e)}).") from None
        if r.returncode == T.PACK_NO_FOLDER:
            raise HTTPException(400, f"There is no folder {folder} on {host}.")
        if r.returncode == T.PACK_TOO_BIG:
            raise HTTPException(400, "That folder holds more than 3000 files or 20 MB, or packs to more than 1.4 MB.")
        if r.returncode != 0:
            raise HTTPException(502, f"{host} could not pack the folder (python3 is needed there).")
        try:
            made = store.import_zip(body.name.strip(), base64.b64decode(r.stdout, validate=True), f"{host}:{folder}")
        except (ValueError, T.Refused) as e:
            raise HTTPException(400, str(e)) from None
        changed()
        return made

    return router
