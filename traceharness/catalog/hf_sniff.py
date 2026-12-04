"""What a dataset's files hold, judged from their first bytes.

The Hub's row viewer can show a tree of raw agent sessions as rows of its own making (format:agent-traces): its
columns then name a row format (OpenAI messages) that no file holds, and a load, which reads the files, fails.
Inspect and a load without a chosen format therefore look at the files themselves: a file's first record is
tried as a row of a row format; when it is not one, the sample is sniffed whole by the file adapters (their own
content sniffers, which use the local session importers) and then by the local importers alone, so a format only
a local importer reads is named, and a load reads it with that importer (local:<NAME>, catalog/hf_local).

    judge(rel, data, complete, rm=None) -> {"path", "as": "rows" | "files" | None, "adapter", "local", "first"}
    verdict(judged)                     -> the format most sampled files read as, with how many read it
    refusal(judged)                     -> the sentence that says why nothing here reads the files
    local_of(judged)                    -> (the local importer most sampled files read as, how many), or (None, 0)
    sample_hub(dataset_id, revision, files, rm=None) -> judge() of the first files of a Hub dataset
    sample_copy(copy_dir, rels, rm=None)             -> the same for a downloaded copy
"""
from __future__ import annotations

import json
import os
import tempfile
import urllib.parse
from typing import Iterable, Optional

from . import hf_adapters as A
from . import hf_fetch as F

#: bytes read from the start of each sampled file, and how many files are sampled
SAMPLE_BYTES = 64 * 1024
SAMPLE_FILES = 4
#: a .json file is one document, which no head of it parses: one listed at most this big is read whole
WHOLE_JSON = 4 * 1024 * 1024
#: files a load reads line by line (or as one JSON list) and whose first record can be judged here
PLAIN = (".jsonl", ".json")


def is_plain(rel: str) -> bool:
    return rel.lower().endswith(PLAIN)


def _first_record(data: bytes, complete: bool):
    """The first JSON object of a sample: a JSON Lines record from a whole line, or the first element of a whole
    JSON list. None when the sample holds no whole record."""
    text = data.decode("utf-8", errors="replace")
    # a line cut by the sample never parses (its object is not closed), so it ends the search like any bad line
    for line in text.split("\n"):
        line = line.strip()
        if not line:
            continue
        try:
            v = json.loads(line)
        except ValueError:
            break
        return v if isinstance(v, dict) else None
    if complete:
        try:
            v = json.loads(text)
        except ValueError:
            return None
        if isinstance(v, list) and v and isinstance(v[0], dict):
            return v[0]
        return v if isinstance(v, dict) else None
    # a JSON list longer than the sample: its first element, when the sample holds it whole
    body = text.lstrip()
    if body.startswith("["):
        try:
            v, _ = json.JSONDecoder().raw_decode(body, len(body) - len(body[1:].lstrip()))
        except ValueError:
            return None
        return v if isinstance(v, dict) else None
    return None


def _shape(rec) -> Optional[str]:
    """A few words on what a record is: its "type", else its first keys."""
    if not isinstance(rec, dict):
        return None
    t = rec.get("type")
    if isinstance(t, str) and t:
        return f'records of type "{t[:40]}"'
    keys = [str(k)[:30] for k in list(rec)[:6]]
    return "records with the keys " + ", ".join(keys) if keys else None


def reads_row(m, row: dict) -> bool:
    """Does row adapter `m` take this row and read it whole?"""
    try:
        if float(m.score(sorted(row), row)) < A.THRESHOLD:
            return False
        m.session(row, "0", "sniff/row")
    except Exception:
        return False
    return True


def _local(path: str) -> Optional[str]:
    """The local session importer that reads this file, if any (Import files reads with it)."""
    from traceharness.backend import importers
    try:
        name, score = importers._file_winner(importers._file_scores(path))
    except Exception:
        return None
    return name if name and score >= A.THRESHOLD else None


def judge(rel: str, data: bytes, complete: bool, rm=None) -> dict:
    """What a load would make of one file from its first bytes. `complete` says the sample is the whole file;
    `rm` is the row format the viewer shows, tried first."""
    rec = _first_record(data, complete)
    out = {"path": rel, "as": None, "adapter": None, "local": None, "first": _shape(rec)}
    if isinstance(rec, dict):
        for m in ([rm] if rm is not None else []) + [A.choose_rows(sorted(rec), rec)]:
            if m is not None and reads_row(m, rec):
                return {**out, "as": "rows", "adapter": m.NAME}
    if not complete and b"\n" in data:
        data = data[: data.rindex(b"\n") + 1]
    suffix = next((s for s in PLAIN if rel.lower().endswith(s)), ".jsonl")
    with tempfile.TemporaryDirectory(prefix="th-hf-sniff-") as d:
        p = os.path.join(d, "sample" + suffix)
        with open(p, "wb") as f:
            f.write(data)
        fm = A.sniff_file(p)
        if fm is not None:
            return {**out, "as": "files", "adapter": fm.NAME}
        out["local"] = _local(p)
    return out


def verdict(judged: list) -> dict:
    """The format most sampled files read as ({"as", "adapter", "read", "of"}); "as" None when none reads."""
    counts: dict = {}
    for j in judged:
        if j["as"]:
            counts[(j["as"], j["adapter"])] = counts.get((j["as"], j["adapter"]), 0) + 1
    if not counts:
        return {"as": None, "adapter": None, "read": 0, "of": len(judged)}
    (kind, name), n = max(counts.items(), key=lambda kv: kv[1])
    return {"as": kind, "adapter": name, "read": n, "of": len(judged)}


def refusal(judged: list) -> str:
    """Why nothing here reads the files, what they hold, and the way in when only Import files reads them. (What
    the Hub's row viewer shows is inspect's own `viewer` field.)"""
    first = next((j["first"] for j in judged if j["first"]), None)
    local = next((j["local"] for j in judged if j["local"]), None)
    words = "the files are not rows or session logs this console reads" + (f" (they hold {first})" if first else "")
    if local:
        from traceharness.backend import importers
        title = getattr(importers._ADAPTER.get(local), "DESCRIPTION", local)
        words += (f". They are {title} files: Download them, then import data/downloads/<folder>/files under "
                  f"A file or folder")
    return words


def local_of(judged: list) -> tuple:
    """(the local importer most sampled files read as, how many files), or (None, 0). A load reads them with it
    as local:<NAME>."""
    names = [j["local"] for j in judged if j["local"]]
    if not names:
        return None, 0
    name = max(sorted(set(names)), key=names.count)
    return name, names.count(name)


def _limit(rel: str, size) -> int:
    """Bytes to read of one file: a small enough .json whole, anything else its first SAMPLE_BYTES."""
    whole = rel.lower().endswith(".json") and isinstance(size, int) and not isinstance(size, bool) and 0 < size <= WHOLE_JSON
    return max(SAMPLE_BYTES, size) if whole else SAMPLE_BYTES


def _head(url: str, limit: int = SAMPLE_BYTES) -> tuple:
    """(the first `limit` bytes of a file on the Hub, whether that is the whole file)."""
    r = F.http_open(url)
    try:
        data = r.read(limit + 1)
    finally:
        r.close()
    return data[:limit], len(data) <= limit


def sample_hub(dataset_id: str, revision: str, files: Iterable[dict], rm=None) -> list:
    """judge() the first SAMPLE_FILES plain data files of a Hub dataset at one revision. A file that cannot be read
    is left out."""
    out = []
    for f in [f for f in files if is_plain(f["path"])][:SAMPLE_FILES]:
        url = f"{F.HUB}/datasets/{dataset_id}/resolve/{revision}/{urllib.parse.quote(f['path'])}"
        try:
            data, whole = _head(url, _limit(f["path"], f.get("size")))
        except (F.HFError, OSError):
            continue                            # a file that cannot be sampled is not judged
        out.append(judge(f["path"], data, whole, rm))
        if out[-1]["as"] == "rows" and len(out) == 1:
            break                               # the files are the rows themselves: one look is enough
    return out


def sample_copy(copy_dir: str, rels: Iterable[str], rm=None) -> list:
    """judge() the first SAMPLE_FILES plain files of a downloaded copy."""
    out = []
    for rel in [r for r in rels if is_plain(r)][:SAMPLE_FILES]:
        p = os.path.join(copy_dir, rel)
        try:
            limit = _limit(rel, os.path.getsize(p))
            with open(p, "rb") as fh:
                data = fh.read(limit + 1)
        except OSError:
            continue
        out.append(judge(rel, data[:limit], len(data) <= limit, rm))
    return out
