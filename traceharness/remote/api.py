"""The console's routes for working on another machine (docs/REMOTE.md).

  GET  /api/remote/hosts       the Host aliases and patterns of ~/.ssh/config
  POST /api/remote/check       {host, folder?}: what the machine has (Python, the folder, its datasets, the install)
  POST /api/remote/connect     {host, folder?}: start (or reuse) the connection; its steps
  GET  /api/remote/status?id=  the connection's steps, then its address; with no id, every connection still open
  POST /api/remote/disconnect  {id}: stop it, and the helper on the machine

  POST /api/remote/gpus                {host}: the machine's GPUs, whether it has Ollama, where models would go
  POST /api/remote/serve               {host, gpu, folder?}: start (or reuse) Ollama on that GPU, or a list of GPUs; its steps
  GET  /api/remote/served?id=          its steps, models and downloads; with no id, every one serving, and what
                                       failed or dropped since, with the reason
  POST /api/remote/machine             {host}: its GPUs, chip and jobs now (`here` is this computer)
  POST /api/remote/machine/stop        {host, pid, started, cmd}: stop a job of yours, if it is still that job
  POST /api/remote/machine/picks       {host, field, free_gb, mine_gb}: the models llmfit says fit there
  POST /api/remote/machine/pause/preview  {host, pid, started, cmd}: what pausing that job would stop (it, or its run)
  POST /api/remote/machine/pause       {host, pid, started, cmd, whole, gpus}: stop it, keeping how to start it again
  POST /api/remote/machine/paused      {host}: the pauses on that machine (a POST: it logs in to the machine)
  POST /api/remote/machine/resume      {host, id}: start a paused job again; /machine/forget drops the pause
  GET  /api/remote/hub/search?q=       GGUF repositories on Hugging Face whose name matches, most downloaded first
  GET  /api/remote/hub/files?repo=     one repository's quantizations and their file sizes
  GET  /api/remote/kept?host=          the models that machine's page remembers
  POST /api/remote/kept                {host, name, gguf?, ollama?, quant?, gb?, pictures?}: remember one
  POST /api/remote/kept/forget         {host, name, quant?}
  POST /api/remote/machine/use         {host, pid, port}: runs here use the model a job of yours serves
  GET  /api/remote/machine/used        those in use, and any whose connection dropped
  POST /api/remote/machine/unuse       {id}: stop using it (the job goes on)
  POST /api/remote/serve-here          {gguf, quant}: llama.cpp serves a GGUF pick on this computer
  POST /api/remote/served/pull         {id, name}: download a model there
  GET  /api/remote/served/size?id=&name=  its download size from the Ollama registry, and whether it fits the GPU
  POST /api/remote/served/stop         {id}: stop Ollama there; its models leave the model list

A console that is itself on another machine answers 404 here: it does not connect further.
"""
from __future__ import annotations

import os

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, field_validator

from . import connect, fit, hub, load, machine, mode, models, pause as P, serve, ssh as S

DEFAULT_FOLDER = "~/traceharness-lab"
router = APIRouter(prefix="/api/remote")


class HostIn(BaseModel):
    host: str
    folder: str | None = None


class IdIn(BaseModel):
    id: str


class HereServeIn(BaseModel):
    gguf: str
    quant: str


class ServeIn(BaseModel):
    host: str
    gpu: int | list[int]     # one GPU, or several that one Ollama splits a model across
    folder: str | None = None

    @field_validator("gpu")
    @classmethod
    def _gpus(cls, v):
        return models.gpu_list(v)


class PullIn(BaseModel):
    id: str
    name: str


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


def _host(host: str) -> str:
    _here_only()
    if not S.valid_host(host, _hosts()):
        raise HTTPException(400, "That machine is not in your SSH config.")
    return host


def _machine(host: str) -> str:
    """`here` is this computer; any other name must be in the SSH config."""
    if host == machine.HERE:
        _here_only()
        return host
    return _host(host)


def _folder(folder: str) -> str:
    folder = folder.strip()
    if not folder or len(folder) > 1024 or any(c in folder for c in "\x00\n\r"):
        raise HTTPException(400, "That folder name cannot be used.")
    return folder


def _checked(body: HostIn) -> tuple[str, str]:
    return _host(body.host), _folder(body.folder or DEFAULT_FOLDER)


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


def _served(sid: str) -> serve.Served:
    _here_only()
    s = serve.get(sid)
    if s is None:
        raise HTTPException(404, "Nothing is being served under that id.")
    return s


@router.post("/machine")      # a POST: it logs in to the machine
def machine_status(body: HostIn):
    return machine.status(_machine(body.host), ssh=_ssh())


class JobIn(BaseModel):
    host: str
    pid: int
    started: str
    cmd: str


@router.post("/machine/stop")
def machine_stop(body: JobIn):
    host = _machine(body.host)
    if body.pid <= 1 or any(len(x) > 200 or "\n" in x for x in (body.started, body.cmd)):
        raise HTTPException(400, "That is not a job TraceHarness can stop.")
    return machine.stop_job(host, body.pid, body.started, body.cmd, ssh=_ssh())


def _job(body: JobIn) -> str:
    host = _machine(body.host)
    if body.pid <= 1 or any(len(x) > 200 or "\n" in x for x in (body.started, body.cmd)):
        raise HTTPException(400, "That is not a job TraceHarness can pause.")
    return host


class PauseIn(JobIn):
    whole: bool = True
    gpus: list[int] = []
    root_pid: int | None = None        # the run the page showed: it must still be the run
    root_started: str | None = None


class PauseIdIn(BaseModel):
    host: str
    id: str


@router.post("/machine/pause/preview")
def machine_pause_preview(body: JobIn):
    return P.preview(_job(body), body.pid, body.started, body.cmd, ssh=_ssh())


@router.post("/machine/pause")
def machine_pause(body: PauseIn):
    host = _job(body)
    if len(body.gpus) > models.MAX_GPUS or any(not 0 <= g < 64 for g in body.gpus):
        raise HTTPException(400, "Those are not GPUs of that machine.")
    root = None
    if body.root_pid is not None and body.root_started is not None:
        if body.root_pid <= 1 or len(body.root_started) > 40 or not body.root_started.isdigit():
            raise HTTPException(400, "That is not a run TraceHarness can pause.")
        root = (body.root_pid, body.root_started)
    return P.pause(host, body.pid, body.started, body.cmd, body.whole, sorted(set(body.gpus)), root, ssh=_ssh())


@router.post("/machine/paused")
def machine_paused(body: HostIn):
    return P.paused(_machine(body.host), ssh=_ssh())


@router.post("/machine/resume")
def machine_resume(body: PauseIdIn):
    return P.resume(_machine(body.host), body.id, ssh=_ssh())


@router.post("/machine/forget")
def machine_forget(body: PauseIdIn):
    return P.forget(_machine(body.host), body.id, ssh=_ssh())


class PicksIn(BaseModel):
    host: str
    field: str
    free_gb: float
    mine_gb: float = 0


@router.post("/machine/picks")
def machine_picks(body: PicksIn):
    host = _machine(body.host)
    if body.field not in fit.FIELDS:
        raise HTTPException(400, "Choose coding, browser or computer.")
    if not (0 <= body.free_gb <= 100000 and 0 <= body.mine_gb <= 100000):
        raise HTTPException(400, "That memory size cannot be right.")
    return fit.picks(host, body.field, free_gb=body.free_gb, mine_gb=body.mine_gb, ssh=_ssh())


@router.get("/hub/search")
def hub_search(q: str = ""):
    _here_only()
    if len(q) > hub.MAX_QUERY:
        raise HTTPException(400, "That is too long to search for.")
    return hub.search(q)


@router.get("/hub/files")
def hub_files(repo: str):
    _here_only()
    return hub.files(repo)


class KeptIn(BaseModel):
    host: str
    name: str
    gguf: str | None = None
    ollama: str | None = None
    quant: str = ""
    gb: float | None = None
    pictures: bool = False


class ForgetIn(BaseModel):
    host: str
    name: str
    quant: str = ""


@router.get("/kept")
def kept_models(host: str):
    return {"models": hub.kept(_machine(host))}


@router.post("/kept")
def keep_model(body: KeptIn):
    host = _machine(body.host)
    try:
        return {"models": hub.keep(host, body.model_dump(exclude={"host"}))}
    except ValueError as e:
        raise HTTPException(400, str(e)[:200].capitalize() + ".") from None


@router.post("/kept/forget")
def forget_model(body: ForgetIn):
    return {"models": hub.forget(_machine(body.host), body.name, body.quant)}


class UseIn(BaseModel):
    host: str
    pid: int
    port: int


@router.post("/machine/use")
def machine_use(body: UseIn):
    host = _machine(body.host)
    if body.pid <= 1 or not (1024 <= body.port <= 65535):
        raise HTTPException(400, "That is not a model server TraceHarness can use.")
    return machine.use(host, body.pid, body.port, ssh=_ssh())


@router.get("/machine/used")
def machine_used():
    _here_only()
    return {"used": machine.forwards()}


@router.post("/machine/unuse")
def machine_unuse(body: IdIn):
    _here_only()
    return {"stopped": machine.stop_forward(body.id)}


@router.post("/serve-here")
def serve_here(body: HereServeIn):
    _here_only()
    try:
        return serve.serve_here(body.gguf, body.quant).as_dict()
    except ValueError as e:
        raise HTTPException(409, str(e))


@router.post("/gpus")      # a POST: it logs in to the machine, and the cross-site guard covers writes only
def gpus(body: HostIn):
    return serve.probe(_host(body.host), ssh=_ssh())


@router.post("/serve")
def start_serving(body: ServeIn):
    host = _host(body.host)
    folder = _folder(body.folder) if body.folder else None
    try:
        return serve.serve(host, body.gpu, folder, ssh=_ssh()).as_dict()
    except ValueError as e:
        raise HTTPException(409, str(e))


@router.get("/load")
def server_load(id: str):
    """The load a served model's server, or a server in use, reports now. Takes an id: the address is the one this
    server started or forwarded, never one from the request."""
    _here_only()
    s = serve.get(id)
    url = s.url if s is not None and s.state == "ready" else machine.forward_url(id)
    if not url:
        raise HTTPException(404, "Nothing is being served under that id.")
    try:
        return load.read(url)
    except ValueError:
        raise HTTPException(404, "Nothing is being served under that id.") from None


@router.get("/served")
def served(id: str | None = None):
    _here_only()
    return {"served": serve.shown()} if id is None else _served(id).as_dict()


@router.post("/served/pull")
def pull(body: PullIn):
    s = _served(body.id)
    try:
        return s.pull(body.name)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/served/size")
def size(id: str, name: str):
    """`fits` compares the download, plus room for the context, with the GPU's free memory when it was checked: an
    estimate, which the page says."""
    s = _served(id)
    got = serve.registry_size(name)
    frees = [c.get("free_mib") for c in s.cards]
    free = sum(frees) if frees and None not in frees else None
    fits = None if got is None or free is None else got * serve.FITS_FACTOR <= free * 2 ** 20
    return {"name": name, "bytes": got, "fits": fits, "estimate": True}


@router.post("/served/stop")
def stop_serving(body: IdIn):
    _here_only()
    s = serve.get(body.id)
    if s is None:
        return {"stopped": False}
    s.stop()
    return {"stopped": True}
