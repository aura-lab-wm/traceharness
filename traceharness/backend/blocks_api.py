"""Block builder: list the common harnesses, compile a stack, run it.

A live model runs only when the request carries the caller's own key.
The key is handed to the job runner and is not part of the JSON this
module returns.
"""
from __future__ import annotations

import json
import os
import urllib.parse
import urllib.request

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from traceharness.core.blocks import catalog_public, compile_blocks, palette, safe_preset_id

router = APIRouter(prefix="/api/blocks")


class CompileIn(BaseModel):
    blocks: list
    preset_id: str | None = None


class RunIn(BaseModel):
    blocks: list
    preset_id: str | None = None
    model: str
    task: str = "t01_slugify"
    repeats: int = 1
    out: str = ""
    api_key: str | None = None


class FetchIn(BaseModel):
    url: str


FETCH_HOSTS = {"huggingface.co", "raw.githubusercontent.com", "github.com"}
FETCH_MAX = 256 * 1024
NOT_ALLOWED = "Import from a https link on huggingface.co or GitHub."


class _SameHosts(urllib.request.HTTPRedirectHandler):
    """Redirects stay on Hugging Face or GitHub (their file servers included)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        host = urllib.parse.urlsplit(newurl).hostname or ""
        if urllib.parse.urlsplit(newurl).scheme != "https" or not (
                host in FETCH_HOSTS or host.endswith((".hf.co", ".huggingface.co", ".githubusercontent.com"))):
            raise HTTPException(400, NOT_ALLOWED)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _open(url: str) -> bytes:
    opener = urllib.request.build_opener(_SameHosts)
    with opener.open(urllib.request.Request(url, headers={"User-Agent": "traceharness"}), timeout=15) as r:
        return r.read(FETCH_MAX + 1)


def fetch_url(url: str) -> dict:
    """{name, blocks} from a JSON file at a Hugging Face or GitHub link: an object with "blocks", or the list itself."""
    u = urllib.parse.urlsplit((url or "").strip())
    if u.scheme != "https" or u.hostname not in FETCH_HOSTS or u.port not in (None, 443) or u.username or u.password:
        raise HTTPException(400, NOT_ALLOWED)
    path = u.path
    if u.hostname == "github.com":
        parts = path.strip("/").split("/")
        if len(parts) < 5 or parts[2] != "blob":
            raise HTTPException(400, "Link to one file on GitHub (a page that shows the file).")
        target = "https://raw.githubusercontent.com/" + "/".join(parts[:2] + parts[3:])
    else:
        if u.hostname == "huggingface.co":
            path = path.replace("/blob/", "/resolve/", 1)
        target = urllib.parse.urlunsplit(("https", u.hostname, path, "", ""))
    try:
        data = _open(target)
    except HTTPException:
        raise
    except OSError as e:
        raise HTTPException(400, f"Could not read that link: {e}") from e
    if len(data) > FETCH_MAX:
        raise HTTPException(400, "That file is larger than 256 KB.")
    try:
        raw = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as e:
        raise HTTPException(400, "That file is not JSON.") from e
    blocks = raw.get("blocks") if isinstance(raw, dict) else raw
    if not isinstance(blocks, list) or not blocks or not all(isinstance(b, dict) and "type" in b for b in blocks):
        raise HTTPException(400, "That file is not a list of harness blocks.")
    name = os.path.splitext(os.path.basename(path))[0][:60] or "imported"
    return {"name": name, "blocks": blocks}


@router.post("/fetch")
def post_fetch(body: FetchIn):
    return fetch_url(body.url)


@router.get("/catalog")
def get_catalog():
    rows = catalog_public()
    by_hash: dict[str, list[str]] = {}
    for row in rows:
        by_hash.setdefault(row["hash"], []).append(row["id"])
    for row in rows:
        others = [i for i in by_hash[row["hash"]] if i != row["id"]]
        row["same_loop_as"] = others
    return {"harnesses": rows}


@router.get("/palette")
def get_palette():
    return palette()


@router.post("/compile")
def post_compile(body: CompileIn):
    try:
        preset = safe_preset_id(body.preset_id)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    try:
        compiled = compile_blocks(body.blocks, preset_id=preset)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    if not compiled["ok"]:
        raise HTTPException(400, "; ".join(compiled["errors"]))
    return compiled


@router.post("/run")
def post_run(body: RunIn):
    model = (body.model or "").strip()
    if (not model or len(model) > 120 or model.count("/") > 1
            or any(c in model for c in " \n\r\t\\")):
        raise HTTPException(400, "bad model id")
    if body.repeats < 1 or body.repeats > 5:
        raise HTTPException(400, "repeats must be from 1 to 5")
    task = body.task.strip()
    if not task or "/" in task or task.startswith("."):
        raise HTTPException(400, "bad task id")
    try:
        preset = safe_preset_id(body.preset_id)
        compiled = compile_blocks(body.blocks, preset_id=preset)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    if not compiled["ok"]:
        raise HTTPException(400, "; ".join(compiled["errors"]))
    harness = compiled["harness"]
    out = body.out.strip() or ("built_" + compiled["hash"][:8])
    if "/" in out or out.startswith(".") or len(out) > 64:
        raise HTTPException(400, "bad results dir name")
    # Imported here: app includes this router at the bottom, after the job helpers exist.
    from traceharness.backend.app import JobIn, create_job

    job = create_job(JobIn(
        out=out,
        models=[model],
        harnesses=[harness["id"]],
        tasks=[task],
        repeats=body.repeats,
        parallel=1,
        api_key=body.api_key,
        harness_inline={harness["id"]: harness},
    ))
    return {
        "job": job,
        "harness_id": harness["id"],
        "hash": compiled["hash"],
        "warnings": compiled["warnings"],
        "model": model,
        "task": task,
    }
