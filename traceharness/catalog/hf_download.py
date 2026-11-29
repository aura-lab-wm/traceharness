"""Download a public Hugging Face dataset's files to this computer.

    plan(dataset_id, include)      -> the files that would be downloaded, their total size, the licence
    download(dataset_id, include)  -> data/downloads/<owner>__<name>/files/<path> + provenance.json

The file list comes from the Hub's tree API at the dataset's current revision; every file is fetched from that
same revision, so the copy is one consistent snapshot. Only data files (parquet, jsonl, json, their .gz forms,
zip, Inspect .eval) and the dataset card and licence files are taken by default; `include` (glob patterns) narrows
that. Each file streams to `<path>.part` and is renamed only after its hash matches the Hub's (sha256 for LFS
files, the git blob hash otherwise), so an interrupted download resumes from the bytes it has and a file is never
half-written under its own name. The licence travels with the data: provenance.json records it, whether it allows
redistribution, the revision and every file's sha256.

No token is sent and nothing is uploaded. A path from the Hub is checked (no absolute path, no `..`, no
backslash, no control character) and kept inside the dataset's folder.
"""
from __future__ import annotations

import datetime as _dt
import fcntl
import fnmatch
import hashlib
import json
import os
import re
import shutil
import time
import urllib.parse

from . import hf_fetch as F

DATA_SUFFIXES = (".parquet", ".jsonl", ".json", ".jsonl.gz", ".json.gz", ".zip", ".eval")
DOC_NAMES = ("readme.md", "license", "license.md", "license.txt", "notice", "notice.md", "notice.txt", "citation.cff")
MAX_FILES = 100_000
MAX_PATTERNS = 32
CHUNK = 1024 * 1024
DISK_MARGIN = 1024 * 1024 * 1024        # leave this much free on the disk
PROVENANCE = "provenance.json"
DONE_LOG = ".done.jsonl"
LICENSE_NOTE = ("not stated as a permissive licence: keep this copy on this computer; a default export and the "
                "school package leave its runs out")
_PATTERN_RE = re.compile(r"[A-Za-z0-9._/*?\[\]!-]{1,200}")


class Cancelled(F.HFError):
    status = 409


def folder(dataset_id: str) -> str:
    """owner__name: the dataset's folder under data/downloads."""
    owner, name = F.check_id(dataset_id).split("/")
    return f"{owner}__{name}"


def downloads_root() -> str:
    from traceharness.backend import paths
    return os.path.join(paths.DATA_ROOT, "downloads")


def safe_rel(path) -> str | None:
    """A repository path that may be written under the dataset's folder, else None."""
    if not isinstance(path, str) or not path or len(path) > 512 or "\\" in path or path.startswith("/"):
        return None
    if any(ord(c) < 32 or ord(c) == 127 for c in path):
        return None
    parts = path.split("/")
    if any(p in ("", ".", "..") or len(p) > 255 for p in parts):
        return None
    return path


def check_patterns(include) -> list:
    if include is None:
        return []
    if not isinstance(include, list) or len(include) > MAX_PATTERNS:
        raise F.HFError(f"include must be a list of at most {MAX_PATTERNS} patterns")
    for p in include:
        if not isinstance(p, str) or ".." in p or p.startswith("/") or not _PATTERN_RE.fullmatch(p):
            raise F.HFError("an include pattern may use letters, digits, '.', '_', '-', '/', '*', '?' and [] only")
    return list(include)


def _is_doc(path: str) -> bool:
    return "/" not in path and path.lower() in DOC_NAMES


def _is_data(path: str) -> bool:
    return path.lower().endswith(DATA_SUFFIXES) and not os.path.basename(path).startswith(".")


def list_files(dataset_id: str, revision: str, page=None) -> tuple:
    """([{path, size, oid, sha256}], number of entries refused as unsafe paths) of every file at `revision`."""
    page = page or F.http_page
    url = (f"{F.HUB}/api/datasets/{dataset_id}/tree/{urllib.parse.quote(revision, safe='')}"
           "?recursive=true&expand=false")
    files, unsafe = [], 0
    while url:
        data, url = page(url)
        if not isinstance(data, list):
            raise F.HubError("the Hub's file list is not a list")
        for e in data:
            if not isinstance(e, dict) or e.get("type") != "file":
                continue
            path = safe_rel(e.get("path"))
            size = e.get("size")
            if path is None or not isinstance(size, int) or isinstance(size, bool) or size < 0:
                unsafe += 1
                continue
            lfs = e.get("lfs") if isinstance(e.get("lfs"), dict) else None
            sha = lfs.get("oid") if lfs and isinstance(lfs.get("oid"), str) else None
            files.append({"path": path, "size": size, "oid": str(e.get("oid") or ""), "sha256": sha})
            if len(files) > MAX_FILES:
                raise F.HFError(f"this dataset has more than {MAX_FILES:,} files; pick some with include patterns")
    return files, unsafe


def select(files: list, include=None) -> list:
    """The data files (or those matching `include`), plus the card and licence files, which always travel."""
    pats = check_patterns(include)
    out = []
    for f in files:
        p = f["path"]
        if _is_doc(p) or (any(fnmatch.fnmatchcase(p, x) for x in pats) if pats else _is_data(p)):
            out.append(f)
    return out


def plan(dataset_id: str, include=None, fetch=None, page=None, sleep=time.sleep) -> dict:
    """What a download would fetch, before anything is fetched."""
    F.check_id(dataset_id)
    check_patterns(include)
    fetch = fetch or F.http_fetch
    info = F.hub_info(dataset_id, fetch, sleep)
    if not info["revision"]:
        raise F.HFError("the Hub states no revision for this dataset, so a download could not be pinned to one")
    files, unsafe = list_files(dataset_id, info["revision"], page)
    chosen = select(files, include)
    by: dict = {}
    for f in chosen:
        ext = next((s for s in DATA_SUFFIXES if f["path"].lower().endswith(s)), "doc" if _is_doc(f["path"]) else "other")
        b = by.setdefault(ext, {"files": 0, "bytes": 0})
        b["files"] += 1
        b["bytes"] += f["size"]
    return {"dataset": dataset_id, "url": f"{F.HUB}/datasets/{dataset_id}", "revision": info["revision"],
            "license": info["license"], "redistributable": F.is_redistributable(info["license"]),
            "files": chosen, "n_files": len(chosen), "total_bytes": sum(f["size"] for f in chosen),
            "n_repo_files": len(files), "unsafe_paths": unsafe, "by_type": by, "include": include or None}


# ------------------------------------------------------------------ the download
def _now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _done(base: str) -> dict:
    out = {}
    try:
        with open(os.path.join(base, DONE_LOG), encoding="utf-8") as f:
            for line in f:
                try:
                    d = json.loads(line)
                    out[d["path"]] = d
                except (ValueError, KeyError, TypeError):
                    continue
    except OSError:
        pass
    return out


def _hashers(size: int):
    sha256, git = hashlib.sha256(), hashlib.sha1()
    git.update(b"blob %d\x00" % size)
    return sha256, git


def _write_json(path: str, doc) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=1, sort_keys=True)
        f.write("\n")
    os.replace(tmp, path)


def _fetch_file(dataset_id, revision, f, dest, opener, cancel, tick, sleep) -> str:
    """Stream one file to dest (via dest.part, resuming from what is there); return its sha256."""
    part = dest + ".part"
    have = os.path.getsize(part) if os.path.exists(part) else 0
    if have > f["size"]:
        os.remove(part)
        have = 0
    sha256, git = _hashers(f["size"])
    if have:
        with open(part, "rb") as r:
            while True:
                b = r.read(CHUNK)
                if not b:
                    break
                sha256.update(b)
                git.update(b)
    url = f"{F.HUB}/datasets/{dataset_id}/resolve/{revision}/{urllib.parse.quote(f['path'])}"
    if have < f["size"] or f["size"] == 0:
        for attempt in (1, 2):
            try:
                resp = opener(url, have)
                break
            except F.RateLimited:
                if attempt == 2:
                    raise
                sleep(F.RETRY_PAUSE)
        with resp:
            if have and getattr(resp, "status", 200) != 206:     # the Hub sent the whole file: start over
                have = 0
                sha256, git = _hashers(f["size"])
                open(part, "wb").close()
            with open(part, "ab") as w:
                got = have
                while True:
                    if cancel is not None and cancel.is_set():
                        raise Cancelled("the download was cancelled; what was fetched is kept and resumes next time")
                    b = resp.read(CHUNK)
                    if not b:
                        break
                    got += len(b)
                    if got > f["size"]:
                        raise F.HubError(f"{f['path']}: the Hub sent more bytes than the file list states")
                    w.write(b)
                    sha256.update(b)
                    git.update(b)
                    tick(len(b))
        if got != f["size"]:
            raise F.HubError(f"{f['path']}: the download ended at {got:,} of {f['size']:,} bytes; run it again to resume")
    digest = sha256.hexdigest()
    ok = (digest == f["sha256"]) if f.get("sha256") else (not f.get("oid") or git.hexdigest() == f["oid"])
    if not ok:
        os.remove(part)
        raise F.HubError(f"{f['path']}: the bytes do not match the Hub's hash; the partial file was removed")
    os.replace(part, dest)
    return digest


def download(dataset_id: str, include=None, root=None, confirm_bytes=None, replace: bool = False, fetch=None, page=None,
             opener=None, progress=None, cancel=None, sleep=time.sleep, free_bytes=None) -> dict:
    """Download the planned files into <root>/<owner>__<name>/files/ and write provenance.json (see the module
    docstring). Raises HFError for a refusal, HubError for a failure (both leave finished files in place, and
    a rerun resumes), Cancelled when `cancel` is set."""
    from traceharness.core.safe_paths import confine
    p = plan(dataset_id, include, fetch=fetch, page=page, sleep=sleep)
    if confirm_bytes is not None and p["total_bytes"] > confirm_bytes:
        raise F.HFError(f"the selection is now {p['total_bytes']:,} bytes, more than the {confirm_bytes:,} confirmed; "
                        "look at the plan again")
    root = root or downloads_root()
    base = os.path.join(root, folder(dataset_id))
    files_dir = os.path.join(base, "files")
    os.makedirs(files_dir, exist_ok=True)
    os.chmod(base, 0o700)
    lock = open(os.path.join(base, ".lock"), "w")
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise F.HFError("this dataset is already being downloaded") from None
        old = _read_json(os.path.join(base, PROVENANCE))
        if old and old.get("revision") not in (None, p["revision"]):
            if not replace:
                raise F.HFError(f"a copy of revision {str(old['revision'])[:12]} is here and the Hub now has "
                                f"{p['revision'][:12]}; pass replace to download the new revision over it")
            shutil.rmtree(files_dir)
            os.makedirs(files_dir)
            for fn in (DONE_LOG, PROVENANCE):
                if os.path.exists(os.path.join(base, fn)):
                    os.remove(os.path.join(base, fn))
        done = _done(base)
        todo = [f for f in p["files"] if not (f["path"] in done and done[f["path"]].get("size") == f["size"]
                                                and os.path.isfile(os.path.join(files_dir, f["path"])))]
        need = sum(f["size"] - _part_size(files_dir, f["path"]) for f in todo)
        free = free_bytes if free_bytes is not None else shutil.disk_usage(base).free
        if need + DISK_MARGIN > free:
            raise F.HFError(f"this needs {need:,} more bytes and the disk has {free:,} free (1 GB is kept free)")
        prov = _provenance(p, done, complete=False)
        _write_json(os.path.join(base, PROVENANCE), prov)
        state = {"done": sum(f["size"] for f in p["files"]) - need}
        total = p["total_bytes"]

        def tick(n):
            state["done"] += n
            if progress:
                progress(state["done"], total, "bytes")

        opener = opener or F.http_open
        for f in todo:
            dest = confine(files_dir, *f["path"].split("/"))
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            digest = _fetch_file(dataset_id, p["revision"], f, dest, opener, cancel, tick, sleep)
            entry = {"path": f["path"], "size": f["size"], "sha256": digest, "lfs": bool(f.get("sha256"))}
            done[f["path"]] = entry
            with open(os.path.join(base, DONE_LOG), "a", encoding="utf-8") as w:
                w.write(json.dumps(entry) + "\n")
        prov = _provenance(p, done, complete=True)
        _write_json(os.path.join(base, PROVENANCE), prov)
        if progress:
            progress(total, total, "bytes")
        return {"dataset": dataset_id, "folder": folder(dataset_id), "path": base, "revision": p["revision"],
                "n_files": p["n_files"], "fetched_files": len(todo), "total_bytes": total, "license": p["license"],
                "redistributable": p["redistributable"], "provenance": prov}
    finally:
        lock.close()


def _part_size(files_dir: str, path: str) -> int:
    try:
        return os.path.getsize(os.path.join(files_dir, *path.split("/")) + ".part")
    except OSError:
        return 0


def _read_json(path: str):
    try:
        with open(path, encoding="utf-8") as f:
            v = json.load(f)
        return v if isinstance(v, dict) else None
    except (OSError, ValueError):
        return None


def _provenance(p: dict, done: dict, complete: bool) -> dict:
    doc = {"source": "huggingface", "method": "download", "dataset": p["dataset"], "url": p["url"],
           "revision": p["revision"], "license": p["license"], "redistributable": p["redistributable"],
           "include": p["include"], "complete": complete, "total_bytes": p["total_bytes"],
           "files": [{"path": f["path"], "size": f["size"], "sha256": (done.get(f["path"]) or {}).get("sha256")}
                     for f in p["files"]],
           "card": next((f["path"] for f in p["files"] if f["path"].lower() == "readme.md"), None),
           "downloaded_at": _now()}
    if not p["redistributable"]:
        doc["license_note"] = LICENSE_NOTE
    return doc


def local(root=None) -> list:
    """The datasets downloaded here: one summary per folder that has a provenance.json."""
    root = root or downloads_root()
    out = []
    if not os.path.isdir(root):
        return out
    for name in sorted(os.listdir(root)):
        prov = _read_json(os.path.join(root, name, PROVENANCE))
        if not prov or prov.get("source") != "huggingface":
            continue
        out.append({"folder": name, **{k: prov.get(k) for k in ("dataset", "revision", "license", "redistributable",
                                                                 "complete", "total_bytes", "downloaded_at", "license_note")},
                    "n_files": len(prov.get("files") or [])})
    return out


def local_copy(dataset_id: str, root=None) -> dict:
    """The provenance of a downloaded dataset, or HFError when it is not here (or not complete)."""
    base = os.path.join(root or downloads_root(), folder(dataset_id))
    prov = _read_json(os.path.join(base, PROVENANCE))
    if not prov:
        raise F.HFError("this dataset has not been downloaded; download it first")
    if not prov.get("complete"):
        raise F.HFError("this dataset's download did not finish; run the download again to resume it")
    return dict(prov, path=base, files_dir=os.path.join(base, "files"))
