"""Browser-use runs from a machine's page (docs/BROWSER.md). This computer's console only.

  GET  /api/browser/setup        {ready, why, benchmarks: [{id, label, tasks, max_steps}]}
  POST /api/browser/runs         {model, benchmark, tasks, runs, temperature, out, at_once, keep_on?}: start one
                                 (keep_on {host, folder}: a copy is kept in that machine's lab folder); its progress
  GET  /api/browser/runs?id=     one run's progress and a row per episode, or {runs: [...]} without an id
  GET  /api/browser/runs/episode?id=&run=&task=         one episode's steps so far (action, reasoning, tokens)
  GET  /api/browser/runs/screen?id=&run=&task=&step=    the screenshot the agent saw at that step
  POST /api/browser/runs/stop    {id}
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator

from traceharness.remote import mode

from . import jobs

router = APIRouter(prefix="/api/browser")


def _here_only() -> None:
    if mode.REMOTE:
        raise HTTPException(404, "Not found")


class KeepIn(BaseModel):
    host: str = Field(max_length=80)
    folder: str = Field(max_length=1024)


class RunIn(BaseModel):
    model: str = Field(max_length=300)
    benchmark: str = Field(max_length=80)
    tasks: list[str] = Field(min_length=1, max_length=1000)
    runs: int = Field(3, ge=1, le=10)
    temperature: float = Field(1.0, ge=0, le=2)
    out: str
    at_once: int = Field(4, ge=1, le=8)
    keep_on: KeepIn | None = None      # the machine and its lab folder: a copy of the run is kept there

    @field_validator("out")
    @classmethod
    def _name(cls, v):
        if not jobs.NAME.fullmatch(v or ""):
            raise ValueError("a dataset name is letters, digits, '_', '-' or '.', up to 80, starting with a letter or digit")
        return v


class IdIn(BaseModel):
    id: str


@router.get("/setup")
def setup():
    _here_only()
    return jobs.setup()


@router.post("/runs")
def start(body: RunIn):
    _here_only()
    keep_on = None
    if body.keep_on:
        # the same checks a connection to that machine gets: a Host of the SSH config, a one-line folder
        from traceharness.remote import api as remote_api
        keep_on = (remote_api._host(body.keep_on.host), remote_api._folder(body.keep_on.folder))
    try:
        return jobs.start(body.model, body.benchmark, body.tasks, body.runs, body.temperature, body.out,
                          body.at_once, keep_on).as_dict()
    except jobs.Refused as e:
        raise HTTPException(e.status, str(e))


@router.get("/runs")
def runs(id: str | None = None):
    _here_only()
    if id is None:
        return {"runs": jobs.shown()}
    r = jobs.get(id)
    if r is None:
        raise HTTPException(404, "No such browser run.")
    return r.as_dict()


def _run(id: str):
    _here_only()
    r = jobs.get(id)
    if r is None:
        raise HTTPException(404, "No such browser run.")
    return r


@router.get("/runs/episode")
def episode(id: str, run: int, task: str):
    e = _run(id).episode(run, task)
    if e is None:
        raise HTTPException(404, "That episode has not started in this run.")
    return e


@router.get("/runs/screen")
def screen(id: str, run: int, task: str, step: int):
    path = _run(id).screen(run, task, step)
    if path is None:
        raise HTTPException(404, "No screenshot for that step yet.")
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.post("/runs/stop")
def stop(body: IdIn):
    _here_only()
    r = jobs.get(body.id)
    if r is None:
        raise HTTPException(404, "No such browser run.")
    r.stop()
    return {"stopped": True}
