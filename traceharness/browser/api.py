"""Browser-use runs from a machine's page (docs/BROWSER.md). This computer's console only.

  GET  /api/browser/setup        {ready, why, benchmarks: [{id, label, tasks, max_steps}]}
  POST /api/browser/runs         {model, benchmark, tasks, runs, temperature, out, at_once}: start one; its progress
  GET  /api/browser/runs?id=     one run's progress, or {runs: [...]} without an id
  POST /api/browser/runs/stop    {id}
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator

from traceharness.remote import mode

from . import jobs

router = APIRouter(prefix="/api/browser")


def _here_only() -> None:
    if mode.REMOTE:
        raise HTTPException(404, "Not found")


class RunIn(BaseModel):
    model: str = Field(max_length=300)
    benchmark: str = Field(max_length=80)
    tasks: list[str] = Field(min_length=1, max_length=1000)
    runs: int = Field(3, ge=1, le=10)
    temperature: float = Field(1.0, ge=0, le=2)
    out: str
    at_once: int = Field(4, ge=1, le=8)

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
    try:
        return jobs.start(body.model, body.benchmark, body.tasks, body.runs, body.temperature, body.out,
                          body.at_once).as_dict()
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


@router.post("/runs/stop")
def stop(body: IdIn):
    _here_only()
    r = jobs.get(body.id)
    if r is None:
        raise HTTPException(404, "No such browser run.")
    r.stop()
    return {"stopped": True}
