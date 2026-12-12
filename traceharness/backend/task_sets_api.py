"""The task sets over HTTP (backend/task_sets.py):

  GET  /api/task-sets          the lab's tasks and the sets beside them, and the benchmarks of the Hub read as tasks
  POST /api/task-sets/import   {name, zip_b64, filename?, trusted: true}: a zip of task folders, kept as the set `name`
  POST /api/task-sets/hub      {dataset, limit?, trusted: true}: the first rows of a function benchmark of the Hub, kept as a set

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

    @router.post("/api/task-sets/hub")
    def import_hub(body: HubIn, request: Request):
        from ..catalog.hf_fetch import HFError
        _gate(request)
        _must_trust(body.trusted)
        try:
            made = T.import_from_hub(store, body.dataset.strip(), body.limit)
        except T.Refused as e:
            raise HTTPException(400, str(e)) from None
        except HFError as e:
            raise HTTPException(502, f"Hugging Face: {e}") from None
        except OSError as e:
            raise HTTPException(500, f"Could not keep the tasks (error id {log_error('task set from the hub', e)}).") from None
        changed()
        return made

    return router
