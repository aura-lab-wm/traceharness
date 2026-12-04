"""Saved workspaces: one dataset and what the reader did with it, one JSON file each.

  GET    /api/workspaces               summaries, last opened first
  POST   /api/workspaces               {dir, name?, state?} -> the new workspace; its id is made here
  GET    /api/workspaces/trash         deleted workspaces, restorable
  GET    /api/workspaces/{id}          the whole document
  POST   /api/workspaces/{id}/open     stamps opened_at and returns the document
  PUT    /api/workspaces/{id}          {revision, name, state}: replaces both
  PATCH  /api/workspaces/{id}          {revision, name?, state?}: replaces only the state parts given
  DELETE /api/workspaces/{id}          moves the file to trash/
  POST   /api/workspaces/{id}/restore  moves it back

A write names the revision it was read at; when the file has moved on since, it is refused with 409 and
the current revision, so two windows never silently overwrite each other.

Storage, in the lab folder and never uploaded: data/workspaces/<id>.json (0600, written to a temp file and
renamed), index.json (the list's summaries, rebuilt from the files when missing or out of step) and
trash/<id>.json. Every document carries `version` (SCHEMA_VERSION).

A workspace on a private results directory (the captured store) is created and listed with its counts only
for a request that carries the private opt-in header, like every other read of private runs.
"""
from __future__ import annotations

import contextlib
import json
import math
import os
import secrets
import tempfile
import threading
from datetime import datetime, timezone
from typing import Callable, Optional

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool
from pydantic import ValidationError

from traceharness.core.analysis import load_index

from .confine import resolve_under
from .dataset_meta import describe, source_of
from .private_guard import OPT_IN_HEADER
from .results_scope import is_private
from .workspace_schema import (  # noqa: F401  (re-exported for callers and tests)
    DIR_RE, ID_RE, LIMITS, MAX_BYTES, MAX_WORKSPACES, NAME_MAX, SCHEMA_VERSION, STATE_PARTS, TEXT_MAX, _CONTROL,
    CreateIn, PatchIn, PutIn, State,
)

#: the most cards and lines a summary's board map carries (My Workspaces draws it small)
MAP_CARDS = 80
MAP_LINKS = 160


def _num(v, default: float) -> Optional[float]:
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else default


def _map_of(st: dict) -> dict:
    """{cards: [[kind, x, y, w, h]], links: [[i, j, kind]] by card index, more: cards left out}. A file edited by
    hand may hold cards the schema would refuse: those are left out of the map."""
    canvas = st.get("canvas") if isinstance(st.get("canvas"), dict) else {}
    raw = canvas.get("cards") if isinstance(canvas.get("cards"), list) else []
    cards = [c for c in raw if isinstance(c, dict) and isinstance(c.get("id"), str) and isinstance(c.get("kind"), str)
             and _num(c.get("x"), None) is not None and _num(c.get("y"), None) is not None]
    kept = cards[:MAP_CARDS]
    at = {c["id"]: i for i, c in enumerate(kept)}
    links = [[at[x["from"]], at[x["to"]], x.get("kind")] for x in (canvas.get("links") if isinstance(canvas.get("links"), list) else [])
             if isinstance(x, dict) and x.get("from") in at and x.get("to") in at]
    return {"cards": [[c["kind"], round(c["x"]), round(c["y"]), round(_num(c.get("w"), 240)), round(_num(c.get("h"), 160))] for c in kept],
            "links": links[:MAP_LINKS], "more": len(cards) - len(kept)}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _clean_name(v: Optional[str]) -> Optional[str]:
    if v is None:
        return None
    v = " ".join(v.split())
    if not v or len(v) > NAME_MAX or _CONTROL.search(v):
        raise HTTPException(422, f"a workspace name is 1 to {NAME_MAX} characters of one line")
    return v


async def _body(request: Request, model):
    raw = await request.body()
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, f"a workspace is at most {MAX_BYTES // (1024 * 1024)} MB")
    try:
        return model.model_validate(json.loads(raw or b"null"))
    except ValueError as e:                       # json.JSONDecodeError and ValidationError are ValueErrors
        detail = e.errors(include_url=False, include_input=False) if isinstance(e, ValidationError) else "not JSON"
        raise HTTPException(422, json.loads(json.dumps(detail, default=str))) from None


class WorkspaceStore:
    """The workspace files under <data>/workspaces, one lock for every read-modify-write."""

    def __init__(self, data_root_of: Callable[[], str], runs_root_of: Callable[[], str]):
        self._data_root_of = data_root_of
        self._runs_root_of = runs_root_of
        self._lock = threading.RLock()
        self._facts: dict[str, tuple] = {}

    # -------------------------------------------------------------- paths and files
    @property
    def dir(self) -> str:
        return os.path.join(self._data_root_of(), "workspaces")

    @property
    def trash(self) -> str:
        return os.path.join(self.dir, "trash")

    def _path(self, wid: str, trash: bool = False) -> str:
        if not ID_RE.match(wid or ""):
            raise HTTPException(404, "no such workspace")
        return os.path.join(self.trash if trash else self.dir, wid + ".json")

    @staticmethod
    def _write(path: str, doc: dict) -> None:
        data = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(data) > MAX_BYTES:
            raise HTTPException(413, f"a workspace is at most {MAX_BYTES // (1024 * 1024)} MB")
        os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".tmp-", suffix=".json")   # 0600
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(tmp)
            raise

    @staticmethod
    def _read(path: str) -> Optional[dict]:
        try:
            if os.path.getsize(path) > MAX_BYTES:
                return None
            with open(path, encoding="utf-8") as f:
                doc = json.load(f)
        except (OSError, ValueError):
            return None
        if not isinstance(doc, dict) or doc.get("version") != SCHEMA_VERSION or not ID_RE.match(str(doc.get("id"))):
            return None
        return doc

    def _ids(self, trash: bool = False) -> list[str]:
        d = self.trash if trash else self.dir
        try:
            names = os.listdir(d)
        except OSError:
            return []
        return sorted(n[:-5] for n in names if n.endswith(".json") and ID_RE.match(n[:-5]))

    def _load(self, wid: str) -> dict:
        doc = self._read(self._path(wid))
        if doc is None or doc["id"] != wid:
            raise HTTPException(404, "no such workspace")
        return doc

    # -------------------------------------------------------------- the dataset behind a workspace
    def dataset_dir(self, name: str, private_ok: bool) -> str:
        if not isinstance(name, str) or not DIR_RE.match(name):
            raise HTTPException(400, "bad dataset name")
        runs_root = self._runs_root_of()
        try:
            d = resolve_under(runs_root, name)
        except ValueError:
            raise HTTPException(400, "bad dataset name") from None
        # a private folder is answered as absent to a request that did not opt in
        if not os.path.exists(os.path.join(d, "index.jsonl")) or (is_private(runs_root, name) and not private_ok):
            raise HTTPException(404, f"no dataset named {name}")
        return d

    def dataset_facts(self, name: str) -> Optional[dict]:
        """{display_name, runs, tasks, models, harnesses, source} of a dataset, or None when it is gone.
        Kept until its index.jsonl changes."""
        runs_root = self._runs_root_of()
        try:
            d = resolve_under(runs_root, name)
            st = os.stat(os.path.join(d, "index.jsonl"))
        except (OSError, ValueError):
            return None
        stamp = (d, st.st_size, st.st_mtime_ns)
        hit = self._facts.get(name)
        if hit and hit[0] == stamp:
            return hit[1]
        rows = load_index(d)
        described = describe(runs_root, name, rows)
        facts = {"display_name": described.get("display_name"), "runs": len(rows),
                 "tasks": len({r.get("task_id") for r in rows if r.get("task_id")}),
                 "models": len({r.get("model") for r in rows if r.get("model")}),
                 "harnesses": len({r.get("harness_id") for r in rows if r.get("harness_id")}),
                 "source": source_of(runs_root, name, rows, described)}
        self._facts[name] = (stamp, facts)
        return facts

    # -------------------------------------------------------------- the index
    @staticmethod
    def _summary(doc: dict) -> dict:
        st = doc.get("state") or {}
        return {"id": doc["id"], "name": doc.get("name"), "dir": doc.get("dir"), "source": doc.get("source"),
                "created_at": doc.get("created_at"), "opened_at": doc.get("opened_at"),
                "updated_at": doc.get("updated_at"), "revision": doc.get("revision"),
                "counts": {"pins": len(st.get("pins") or []), "notes": len(st.get("notes") or []),
                           "cards": len((st.get("canvas") or {}).get("cards") or [])},
                "map": _map_of(st)}

    def _index_path(self) -> str:
        return os.path.join(self.dir, "index.json")

    def _rebuild_index(self) -> dict:
        entries = {}
        for wid in self._ids():
            doc = self._read(os.path.join(self.dir, wid + ".json"))
            if doc and doc["id"] == wid:
                entries[wid] = self._summary(doc)
        index = {"version": SCHEMA_VERSION, "workspaces": entries}
        if os.path.isdir(self.dir):
            self._write(self._index_path(), index)
        return index

    def _index(self) -> dict:
        try:
            with open(self._index_path(), encoding="utf-8") as f:
                index = json.load(f)
            ok = (isinstance(index, dict) and index.get("version") == SCHEMA_VERSION
                  and isinstance(index.get("workspaces"), dict) and sorted(index["workspaces"]) == self._ids()
                  and all("map" in e for e in index["workspaces"].values()))
        except (OSError, ValueError):
            ok = False
        return index if ok else self._rebuild_index()

    def _put_index(self, doc: Optional[dict], remove: Optional[str] = None) -> None:
        index = self._index()
        if remove:
            index["workspaces"].pop(remove, None)
        if doc:
            index["workspaces"][doc["id"]] = self._summary(doc)
        self._write(self._index_path(), index)

    # -------------------------------------------------------------- operations
    def list(self, private_ok: bool, trash: bool = False) -> list[dict]:
        with self._lock:
            if trash:
                docs = [self._read(os.path.join(self.trash, w + ".json")) for w in self._ids(trash=True)]
                rows = [self._summary(d) for d in docs if d]
            else:
                rows = list(self._index()["workspaces"].values()) if os.path.isdir(self.dir) else []
        runs_root = self._runs_root_of()
        out = []
        for r in rows:
            hidden = is_private(runs_root, r["dir"]) and not private_ok
            facts = None if hidden else self.dataset_facts(r["dir"])
            out.append({**r, "private": hidden or None, "dataset": facts, "missing": facts is None and not hidden})
        return sorted(out, key=lambda r: (r.get("opened_at") or r.get("created_at") or ""), reverse=True)

    def create(self, body: CreateIn, private_ok: bool) -> dict:
        d = self.dataset_dir(body.dir, private_ok)
        facts = self.dataset_facts(body.dir) or {}
        with self._lock:
            if len(self._ids()) >= MAX_WORKSPACES:
                raise HTTPException(409, f"at most {MAX_WORKSPACES} workspaces; delete one first")
            name = _clean_name(body.name) or self._suggest(facts.get("display_name") or os.path.basename(d))
            wid = "w-" + secrets.token_hex(6)
            while os.path.exists(self._path(wid)):
                wid = "w-" + secrets.token_hex(6)
            now = _now()
            doc = {"version": SCHEMA_VERSION, "id": wid, "name": name, "dir": body.dir,
                   "source": facts.get("source"), "created_at": now, "opened_at": None, "updated_at": now,
                   "revision": 1, "state": (body.state or State()).model_dump(by_alias=True)}
            self._write(self._path(wid), doc)
            self._put_index(doc)
            return doc

    def _suggest(self, base: str) -> str:
        base = _clean_name(base[:NAME_MAX]) or "Workspace"
        taken = {r.get("name") for r in self._index()["workspaces"].values()} if os.path.isdir(self.dir) else set()
        if base not in taken:
            return base
        def numbered(n: int) -> str:
            # shorten the base, never the number, or a full-length name repeats forever
            tail = f" {n}"
            return base[:NAME_MAX - len(tail)].rstrip() + tail
        n = 2
        while numbered(n) in taken:
            n += 1
        return numbered(n)

    def get(self, wid: str, private_ok: bool) -> dict:
        doc = self._load(wid)
        if is_private(self._runs_root_of(), doc.get("dir") or "") and not private_ok:
            raise HTTPException(404, "no such workspace")
        return doc

    def _commit(self, doc: dict, **changes) -> dict:
        nxt = {**doc, **changes, "revision": int(doc.get("revision") or 0) + 1, "updated_at": _now()}
        self._write(self._path(doc["id"]), nxt)
        self._put_index(nxt)
        return nxt

    def open(self, wid: str, private_ok: bool) -> dict:
        with self._lock:
            doc = self.get(wid, private_ok)
            return self._commit(doc, opened_at=_now())

    def _check(self, doc: dict, revision: int) -> None:
        if revision != doc.get("revision"):
            raise HTTPException(409, {"message": "this workspace changed since it was read",
                                      "revision": doc.get("revision")})

    def put(self, wid: str, body: PutIn, private_ok: bool) -> dict:
        with self._lock:
            doc = self.get(wid, private_ok)
            self._check(doc, body.revision)
            return self._commit(doc, name=_clean_name(body.name), state=body.state.model_dump(by_alias=True))

    def patch(self, wid: str, body: PatchIn, private_ok: bool) -> dict:
        with self._lock:
            doc = self.get(wid, private_ok)
            self._check(doc, body.revision)
            changes = {}
            if body.name is not None:
                changes["name"] = _clean_name(body.name)
            if body.state is not None:
                merged = {**(doc.get("state") or {}), **body.state}
                try:
                    changes["state"] = State.model_validate(merged).model_dump(by_alias=True)
                except ValidationError as e:
                    raise HTTPException(422, json.loads(json.dumps(e.errors(include_url=False, include_input=False),
                                                                   default=str))) from None
            return self._commit(doc, **changes)

    def delete(self, wid: str, private_ok: bool) -> dict:
        with self._lock:
            doc = self.get(wid, private_ok)
            os.makedirs(self.trash, mode=0o700, exist_ok=True)
            os.replace(self._path(wid), self._path(wid, trash=True))
            self._put_index(None, remove=wid)
            return {"id": wid, "trashed": True}

    def restore(self, wid: str, private_ok: bool) -> dict:
        with self._lock:
            src = self._path(wid, trash=True)
            doc = self._read(src)
            if doc is None or doc["id"] != wid or (is_private(self._runs_root_of(), doc.get("dir") or "") and not private_ok):
                raise HTTPException(404, "no such workspace in the trash")
            if os.path.exists(self._path(wid)):
                raise HTTPException(409, "a workspace with this id already exists")
            os.replace(src, self._path(wid))
            self._put_index(doc)
            return doc


def workspaces_router(data_root_of: Callable[[], str], runs_root_of: Callable[[], str]) -> APIRouter:
    store = WorkspaceStore(data_root_of, runs_root_of)
    router = APIRouter(prefix="/api/workspaces")
    opted = lambda request: request.headers.get(OPT_IN_HEADER) == "1"   # noqa: E731

    @router.get("")
    def list_workspaces(request: Request):
        return {"workspaces": store.list(opted(request))}

    @router.post("")
    async def create_workspace(request: Request):
        return await run_in_threadpool(store.create, await _body(request, CreateIn), opted(request))

    @router.get("/trash")
    def list_trash(request: Request):
        return {"workspaces": store.list(opted(request), trash=True)}

    @router.get("/{wid}")
    def get_workspace(wid: str, request: Request):
        return store.get(wid, opted(request))

    @router.post("/{wid}/open")
    def open_workspace(wid: str, request: Request):
        return store.open(wid, opted(request))

    @router.put("/{wid}")
    async def put_workspace(wid: str, request: Request):
        return await run_in_threadpool(store.put, wid, await _body(request, PutIn), opted(request))

    @router.patch("/{wid}")
    async def patch_workspace(wid: str, request: Request):
        return await run_in_threadpool(store.patch, wid, await _body(request, PatchIn), opted(request))

    @router.delete("/{wid}")
    def delete_workspace(wid: str, request: Request):
        return store.delete(wid, opted(request))

    @router.post("/{wid}/restore")
    def restore_workspace(wid: str, request: Request):
        return store.restore(wid, opted(request))

    router.store = store
    return router
