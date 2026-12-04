"""Read a public Hugging Face dataset: a preview, and a seeded random sample of rows (package H2).

    preview(dataset_id, fetch=None)                       -> size, splits, columns, first 5 rows, license, gated, revision
    sample_rows(dataset_id, config, split, n, seed, ...)  -> {"rows", "offsets", "skipped", "meta"}

The only code in the package that talks to the Hub, and only to the two public read-only hosts below, with no
token and a generic User-Agent. Everything goes through one `fetch(url) -> parsed JSON` function that callers can
replace (tests pass a fake; nothing in the test suite touches the network).

Limits: at most 100 rows per request, 2,000 rows and 200 MB per import, 30 s per request, no redirect to another
host (a file download may follow the Hub's own CDN), one pause-and-retry on HTTP 429 and then a clear error. A
sample is spread over the split in whole blocks of neighbouring rows (single rows for a small sample), so every row
read is kept; a failed row request costs its rows (listed as skipped), up to one request in ten. A dataset id is
checked against a fixed pattern before any request is made, and a gated dataset is refused. Nothing read from a
row is executed or used as a path.
"""
from __future__ import annotations

import contextvars
import json
import os
import random
import re
import time
import urllib.error
import urllib.parse
import urllib.request

HUB = "https://huggingface.co"
SERVER = "https://datasets-server.huggingface.co"
HOSTS = ("huggingface.co", "datasets-server.huggingface.co")
USER_AGENT = "traceharness-hf/1"

ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}")
PART_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")      # a config or split name

MAX_PER_REQUEST = 100
MAX_ROWS = 2000
MAX_BYTES = 200 * 1024 * 1024
TIMEOUT = 30
CHUNK = 64 * 1024
CELL_CHARS = 300
PREVIEW_ROWS = 5
RETRY_PAUSE = 5.0

#: licenses that allow redistribution of the data (a stated, permissive one)
PERMISSIVE = ("mit", "apache-2.0", "cc0-1.0", "cc-by-4.0", "bsd-2-clause", "bsd-3-clause", "bsd-3-clause-clear")


def is_redistributable(license_id) -> bool:
    """True only when the license is exactly ONE known permissive identifier. A list, a compound or comma-joined
    string, a prefix match such as "bsd-anything", or an unknown value is not redistributable."""
    return isinstance(license_id, str) and license_id.strip().lower() in PERMISSIVE


class HFError(Exception):
    """A refusal or failure with a message fit to show a person (never a URL with a secret: there is none).
    `status` is the HTTP status the API answers with."""
    status = 400


class HubError(HFError):
    """The Hub (or the network to it) failed, as opposed to a request this module refused."""
    status = 502


class RateLimited(HubError):
    """HTTP 429 from the Hub."""
    status = 429


def check_id(dataset_id) -> str:
    """`dataset_id` unchanged when it is `owner/name` in the Hub's own alphabet, else HFError. No request is made."""
    if (not isinstance(dataset_id, str) or ".." in dataset_id or not ID_RE.fullmatch(dataset_id)):
        raise HFError("not a Hugging Face dataset id: use owner/name with letters, digits, '.', '_' or '-'")
    return dataset_id


def check_part(value, what: str) -> str:
    if not isinstance(value, str) or ".." in value or not PART_RE.fullmatch(value):
        raise HFError(f"bad {what} name")
    return value


# --------------------------------------------------------------------------------------- the network
class _SameHost(urllib.request.HTTPRedirectHandler):
    """Follow a redirect only to the host the request went to."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl).hostname != urllib.parse.urlsplit(req.full_url).hostname:
            raise HubError("the Hub answered with a redirect to another host; refused")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class _Budget:
    """Bytes actually read from the network by one import, across all its requests."""
    used = 0


_BUDGET: contextvars.ContextVar = contextvars.ContextVar("hf_budget", default=None)


def http_fetch(url: str) -> dict:
    """GET `url` (only the two Hub hosts, https) and return the parsed JSON object."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.hostname not in HOSTS:
        raise HFError("only https://huggingface.co and https://datasets-server.huggingface.co are read")
    opener = urllib.request.build_opener(_SameHost)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        budget = _BUDGET.get()
        chunks, got = [], 0
        with opener.open(req, timeout=TIMEOUT) as r:
            while True:
                chunk = r.read(CHUNK)
                if not chunk:
                    break
                got += len(chunk)
                if budget is not None:
                    budget.used += len(chunk)
                    if budget.used > MAX_BYTES:
                        raise HFError("this import has read more than the 200 MB limit from the Hub; ask for fewer rows")
                if got > MAX_BYTES:
                    raise HubError("a Hub answer was larger than the 200 MB limit")
                chunks.append(chunk)
        body = b"".join(chunks)
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise RateLimited("the Hub is rate-limiting this address (HTTP 429); wait a few minutes and try again") from None
        if e.code in (401, 403):
            raise HubError("the Hub refuses anonymous access to this dataset (private or gated)") from None
        if e.code == 404:
            raise HubError("the Hub has no such dataset, or it has no preview (HTTP 404)") from None
        raise HubError(f"the Hub answered HTTP {e.code}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise HubError(f"could not reach the Hub: {type(e).__name__}") from None
    try:
        data = json.loads(body)
    except ValueError:
        raise HubError("the Hub returned something that is not JSON") from None
    if not isinstance(data, dict):
        raise HubError("the Hub returned an unexpected answer")
    return data


#: hosts a file download may be redirected to: the Hub's own CDN, and nothing else
CDN_SUFFIXES = (".hf.co", ".huggingface.co")
_LINK_NEXT = re.compile(r'<([^>]+)>\s*;\s*rel="?next"?')


def _hub_or_cdn(url: str) -> bool:
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname or ""
    return parts.scheme == "https" and (host in HOSTS or host.endswith(CDN_SUFFIXES))


class _HubOrCdn(urllib.request.HTTPRedirectHandler):
    """Follow a redirect only to the Hub or its CDN (a file download is served from there), over https."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _hub_or_cdn(newurl):
            raise HubError("the Hub answered with a redirect to a host outside the Hub; refused")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _http_error(e: urllib.error.HTTPError) -> HFError:
    if e.code == 429:
        return RateLimited("the Hub is rate-limiting this address (HTTP 429); wait a few minutes and try again")
    if e.code in (401, 403):
        return HubError("the Hub refuses anonymous access to this dataset (private or gated)")
    if e.code == 404:
        return HubError("the Hub has no such dataset or file (HTTP 404)")
    return HubError(f"the Hub answered HTTP {e.code}")


def http_page(url: str):
    """GET a JSON answer of any shape from huggingface.co -> (data, next page url or None). The next url comes
    from the Link header and must be on huggingface.co too."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.hostname != "huggingface.co":
        raise HFError("only https://huggingface.co is listed")
    opener = urllib.request.build_opener(_SameHost)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        chunks, got = [], 0
        with opener.open(req, timeout=TIMEOUT) as r:
            link = r.headers.get("Link") or ""
            while True:
                chunk = r.read(CHUNK)
                if not chunk:
                    break
                got += len(chunk)
                if got > MAX_BYTES:
                    raise HubError("a Hub answer was larger than the 200 MB limit")
                chunks.append(chunk)
    except urllib.error.HTTPError as e:
        raise _http_error(e) from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise HubError(f"could not reach the Hub: {type(e).__name__}") from None
    try:
        data = json.loads(b"".join(chunks))
    except ValueError:
        raise HubError("the Hub returned something that is not JSON") from None
    m = _LINK_NEXT.search(link)
    nxt = m.group(1) if m else None
    if nxt and urllib.parse.urlsplit(nxt).hostname != "huggingface.co":
        nxt = None
    return data, nxt


def http_open(url: str, start: int = 0):
    """Open a file on the Hub for streaming (the caller reads it in chunks and closes it). `start` > 0 asks for
    the bytes from there on (resuming); the answer's .status is 206 when the Hub honoured that."""
    if not _hub_or_cdn(url) or urllib.parse.urlsplit(url).hostname != "huggingface.co":
        raise HFError("only files on https://huggingface.co are downloaded")
    headers = {"User-Agent": USER_AGENT}
    if start > 0:
        headers["Range"] = f"bytes={int(start)}-"
    opener = urllib.request.build_opener(_HubOrCdn)
    try:
        return opener.open(urllib.request.Request(url, headers=headers), timeout=TIMEOUT)
    except urllib.error.HTTPError as e:
        if e.code == 416:
            raise HubError("the Hub refused the resume range (HTTP 416)") from None
        raise _http_error(e) from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise HubError(f"could not reach the Hub: {type(e).__name__}") from None


def _get(fetch, url: str, sleep=time.sleep) -> dict:
    """One request; on HTTP 429 pause once and retry once, then stop."""
    try:
        return fetch(url)
    except RateLimited:
        sleep(RETRY_PAUSE)
        try:
            return fetch(url)
        except RateLimited:
            raise RateLimited("the Hub is still rate-limiting after one retry (HTTP 429); stopped, try again later") from None


def _q(**kw) -> str:
    return urllib.parse.urlencode(kw)


# --------------------------------------------------------------------------------------- Hub metadata
def _license(info: dict):
    card = info.get("cardData") if isinstance(info.get("cardData"), dict) else {}
    lic = card.get("license")
    if isinstance(lic, list):
        lic = lic[0] if len(lic) == 1 else (",".join(map(str, lic)) or None)     # several: kept joined, never permissive
    if lic is None:
        for t in info.get("tags") or []:
            if isinstance(t, str) and t.startswith("license:"):
                lic = t[len("license:"):]
                break
    return str(lic).lower() if lic else None


def hub_info(dataset_id: str, fetch, sleep=time.sleep) -> dict:
    """{revision, license, gated} from /api/datasets/<id>. Raises for a gated dataset."""
    check_id(dataset_id)
    info = _get(fetch, f"{HUB}/api/datasets/{dataset_id}", sleep)
    if info.get("gated") not in (False, None):
        raise HFError("this dataset is gated: it needs an accepted agreement and a token, and this console reads only open datasets")
    if info.get("private"):
        raise HFError("this dataset is private")
    sha = info.get("sha")
    return {"revision": sha if isinstance(sha, str) else None, "license": _license(info), "gated": False}


def sizes(dataset_id: str, fetch, sleep=time.sleep) -> dict:
    """{rows, parquet_bytes, splits: [{config, split, rows}]} from datasets-server /size."""
    data = _get(fetch, f"{SERVER}/size?" + _q(dataset=dataset_id), sleep)
    size = data.get("size") if isinstance(data.get("size"), dict) else {}
    ds = size.get("dataset") if isinstance(size.get("dataset"), dict) else {}
    splits = [{"config": s.get("config"), "split": s.get("split"), "rows": s.get("num_rows")}
              for s in size.get("splits") or [] if isinstance(s, dict) and s.get("config") and s.get("split")]
    return {"rows": ds.get("num_rows"), "parquet_bytes": ds.get("num_bytes_parquet_files"), "splits": splits}


def pick_split(splits: list, config=None, split=None) -> tuple[str, str]:
    """The (config, split) asked for, else the first `train` split, else the first split listed."""
    if not splits:
        raise HFError("the Hub lists no splits for this dataset (no preview is available)")
    if config or split:
        for s in splits:
            if (config is None or s["config"] == config) and (split is None or s["split"] == split):
                return s["config"], s["split"]
        raise HFError("that config and split are not in this dataset")
    for s in splits:
        if s["split"] == "train":
            return s["config"], s["split"]
    return splits[0]["config"], splits[0]["split"]


def _type_name(t) -> str:
    if isinstance(t, dict):
        if t.get("_type") == "Value":
            return str(t.get("dtype"))
        if t.get("_type") == "ClassLabel":
            return "class"
        if t.get("_type") == "Sequence" or "feature" in t:
            return "list<" + _type_name(t.get("feature")) + ">"
        return "struct{" + ",".join(sorted(map(str, t.keys()))[:6]) + "}"
    if isinstance(t, list):
        return "list<" + (_type_name(t[0]) if t else "?") + ">"
    return str(t)


def clip(value, n: int = CELL_CHARS) -> str:
    """A cell as text, at most `n` characters."""
    s = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    return s if len(s) <= n else s[:n] + "…"


def preview(dataset_id: str, fetch=None, sleep=time.sleep) -> dict:
    """What a person needs before importing: size, splits, columns with types, the first 5 rows (each cell
    cut to 300 characters), license, gated, revision. Three requests: /api/datasets, /size, /first-rows."""
    fetch = fetch or http_fetch
    meta = hub_info(dataset_id, fetch, sleep)
    sz = sizes(dataset_id, fetch, sleep)
    config, split = pick_split(sz["splits"])
    first = _get(fetch, f"{SERVER}/first-rows?" + _q(dataset=dataset_id, config=config, split=split), sleep)
    feats = [f for f in first.get("features") or [] if isinstance(f, dict)]
    rows = [r.get("row") for r in first.get("rows") or [] if isinstance(r, dict) and isinstance(r.get("row"), dict)][:PREVIEW_ROWS]
    return {"dataset": dataset_id, "url": f"{HUB}/datasets/{dataset_id}", **meta,
            "rows": sz["rows"], "parquet_bytes": sz["parquet_bytes"], "splits": sz["splits"],
            "config": config, "split": split,
            "columns": [{"name": str(f.get("name")), "type": _type_name(f.get("type"))} for f in feats],
            "first_rows": [{str(k): clip(v) for k, v in r.items()} for r in rows]}


def first_rows(dataset_id: str, config: str, split: str, fetch=None, sleep=time.sleep) -> list:
    """The first rows of a split as the Hub stores them (not cut), each {"row", "truncated"}: `truncated` is True
    when the rows service cut one of its cells, so the row cannot be read whole from here."""
    fetch = fetch or http_fetch
    check_id(dataset_id)
    check_part(config, "config")
    check_part(split, "split")
    first = _get(fetch, f"{SERVER}/first-rows?" + _q(dataset=dataset_id, config=config, split=split), sleep)
    return [{"row": r["row"], "truncated": bool(r.get("truncated_cells"))}
            for r in first.get("rows") or [] if isinstance(r, dict) and isinstance(r.get("row"), dict)]


SEARCH_RE = re.compile(r"[A-Za-z0-9 ._/-]{0,80}")


def search(query: str, limit: int = 20, page=None) -> list:
    """Public datasets matching `query`, most downloaded first: id, downloads, likes, licence, gated, modified."""
    if not isinstance(query, str) or not SEARCH_RE.fullmatch(query):
        raise HFError("search with up to 80 letters, digits, spaces, '.', '_', '/' or '-'")
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 50:
        raise HFError("limit must be 1 to 50")
    page = page or http_page
    data, _ = page(f"{HUB}/api/datasets?" + _q(search=query.strip(), sort="downloads", direction=-1, limit=limit))
    if not isinstance(data, list):
        raise HubError("the Hub's search answer is not a list")
    return [e for e in map(_entry, data[:limit]) if e is not None]


def _tags(d: dict) -> list:
    return [t for t in d.get("tags") or [] if isinstance(t, str)]


def _entry(d) -> dict | None:
    """One dataset of a Hub listing: id, downloads, likes, licence, gated, private, modified, formats, size.
    None when the id is not one this module reads."""
    if not isinstance(d, dict) or not isinstance(d.get("id"), str) or not ID_RE.fullmatch(d["id"]):
        return None
    tags = _tags(d)
    lic = next((t.split(":", 1)[1] for t in tags if t.startswith("license:")), None)
    return {"id": d["id"], "downloads": d.get("downloads") if isinstance(d.get("downloads"), int) else None,
            "likes": d.get("likes") if isinstance(d.get("likes"), int) else None, "license": lic,
            "redistributable": is_redistributable(lic), "gated": d.get("gated") not in (False, None),
            "private": bool(d.get("private")), "modified": str(d.get("lastModified") or "")[:20] or None,
            "formats": [t.split(":", 1)[1] for t in tags if t.startswith("format:")][:5],
            "size": next((t.split(":", 1)[1] for t in tags if t.startswith("size_categories:")), None)}


#: the Hub's own tag for a dataset of agent traces, and the listings whose union is "the latest trajectory datasets"
AGENT_TRACES = "format:agent-traces"
LATEST = (("tag", {"filter": AGENT_TRACES}), ("name", {"search": "traj"}), ("name", {"search": "agent-trace"}))
LATEST_PAGES = 6
LATEST_PER_PAGE = 1000


def latest(page=None, max_pages: int = LATEST_PAGES) -> list:
    """Every public dataset the Hub tags agent-traces or whose id holds "traj" or "agent-trace", newest first.
    Each listing is read newest first, up to `max_pages` pages of 1,000. An entry is a search() entry without
    `private`, plus `tagged` (it has the agent-traces tag) and `why`: "tag" when tagged, "name" when a name search
    found it."""
    page = page or http_page
    found, how = {}, {}
    for why, ask in LATEST:
        url = f"{HUB}/api/datasets?" + _q(**ask, sort="lastModified", direction=-1, limit=LATEST_PER_PAGE)
        for _ in range(max_pages):
            data, url = page(url)
            if not isinstance(data, list):
                raise HubError("the Hub's dataset list is not a list")
            for d in data:
                e = _entry(d)
                if e is None or e["private"]:
                    continue
                found.setdefault(e["id"], {k: v for k, v in e.items() if k != "private"})
                marks = how.setdefault(e["id"], set())
                if why == "tag" or AGENT_TRACES in _tags(d):
                    marks.add("tag")
                if why == "name":
                    marks.add("name")
            if not url:
                break
    out = [dict(e, tagged="tag" in how[i], why=[w for w in ("tag", "name") if w in how[i]])
           for i, e in sorted(found.items())]
    return sorted(out, key=lambda e: e["modified"] or "", reverse=True)


# --------------------------------------------------------------------------------------- sampling
BLOCK = 10           # at most this many neighbouring rows read together: one request each, nothing read not kept
SPREAD = 20          # a sample touches at least this many places in the split (single rows when n < 2 * SPREAD)


def block_for(n: int) -> int:
    """Rows per block for a sample of `n`: one row while that keeps the requests under 2 * SPREAD, then as many
    as keeps SPREAD places, up to BLOCK. Neighbouring rows often share a task, so a small sample is single rows."""
    return max(1, min(BLOCK, n // SPREAD))


def offsets_for(total: int, n: int, seed: int, block: int | None = None) -> list[int]:
    """`n` distinct row offsets in [0, total), ascending: whole blocks of `block` (default block_for(n)) neighbouring
    rows at block boundaries chosen with random.Random(seed), the last block cut to make `n`."""
    block = max(1, int(block if block is not None else block_for(n)))
    nblocks = (total + block - 1) // block
    picked = random.Random(seed).sample(range(nblocks), min(nblocks, -(-n // block) + 1))
    out: list[int] = []
    for b in picked:
        out.extend(range(b * block, min(total, (b + 1) * block)))
        if len(out) >= n:
            break
    return sorted(out[:n])


def windows(offsets: list[int], per_request: int = MAX_PER_REQUEST) -> list[tuple[int, int]]:
    """Group ascending offsets into (offset, length) windows of consecutive rows, at most `per_request` long.
    A window never spans a row that is not wanted, so no row is read only to be dropped."""
    out: list[tuple[int, int]] = []
    i = 0
    while i < len(offsets):
        start, j = offsets[i], i
        while (j + 1 < len(offsets) and offsets[j + 1] == offsets[j] + 1 and offsets[j + 1] - start < per_request):
            j += 1
        out.append((start, offsets[j] - start + 1))
        i = j + 1
    return out


def sample_rows(dataset_id: str, config=None, split=None, n: int = 200, seed: int = 0, fetch=None,
                sleep=time.sleep, pause: float | None = None, progress=None) -> dict:
    """`n` distinct random rows of one split, read through datasets-server /rows.

    Returns {"rows": [dict...], "offsets": [int...] (the offset of each returned row, same order),
    "skipped": [{"offset", "reason"}...], "meta": {dataset, revision, license, gated, config, split, total_rows}}.
    A row the server truncated (a cell too large for /rows) is skipped and listed, never used half-read."""
    fetch = fetch or http_fetch
    if isinstance(n, bool) or not isinstance(n, int) or n < 1:
        raise HFError("n must be a whole number of rows, at least 1")
    if n > MAX_ROWS:
        raise HFError(f"n is {n}: at most {MAX_ROWS} rows per import")
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise HFError("seed must be a whole number")
    check_id(dataset_id)
    if config is not None:
        check_part(config, "config")
    if split is not None:
        check_part(split, "split")
    if pause is None:
        try:
            pause = max(0.0, float(os.environ.get("TRACEHARNESS_HF_PAUSE", "0.3")))
        except ValueError:
            pause = 0.3
    token = _BUDGET.set(_Budget())
    try:
        return _sample(dataset_id, config, split, n, seed, fetch, sleep, pause, progress)
    finally:
        _BUDGET.reset(token)


def _sample(dataset_id, config, split, n, seed, fetch, sleep, pause, progress) -> dict:
    info = hub_info(dataset_id, fetch, sleep)
    if not info["revision"]:
        raise HFError("the Hub states no revision for this dataset, so the rows could not be tied to one; nothing was read")
    sz = sizes(dataset_id, fetch, sleep)
    config, split = pick_split(sz["splits"], config, split)
    total = next((s["rows"] for s in sz["splits"] if s["config"] == config and s["split"] == split), None)
    if not isinstance(total, int) or total < 1:
        raise HFError("the Hub does not report how many rows this split has")
    if n > total:
        raise HFError(f"this split has {total} rows; n is {n}")
    wanted = offsets_for(total, n, seed)
    wins = windows(wanted)
    rows, offs, skipped, nbytes = [], [], [], 0
    keep = set(wanted)
    failed, allowed = 0, max(1, len(wins) // 10)     # one failed request in ten (at least one) is survived
    for k, (off, length) in enumerate(wins):
        if k and pause:
            sleep(pause)
        url = f"{SERVER}/rows?" + _q(dataset=dataset_id, config=config, split=split, offset=off, length=length)
        try:
            page = _get(fetch, url, sleep)
        except RateLimited:
            raise
        except HubError as e:
            failed += 1
            if failed > allowed:
                raise HubError(f"{failed} of {len(wins)} row requests failed ({e}); stopped") from None
            skipped.extend({"offset": o, "reason": f"the Hub could not serve these rows: {e}"} for o in range(off, off + length))
            if progress:
                progress(len(rows) + len(skipped), n, "rows")
            continue
        got = {}
        for r in page.get("rows") or []:
            if isinstance(r, dict) and isinstance(r.get("row"), dict) and isinstance(r.get("row_idx"), int):
                got[r["row_idx"]] = r
        for o in range(off, off + length):
            if o not in keep:
                continue
            r = got.get(o)
            if r is None:
                skipped.append({"offset": o, "reason": "the Hub returned no row at this offset"})
            elif r.get("truncated_cells"):
                skipped.append({"offset": o, "reason": "a cell was too large for the Hub's rows service"})
            else:
                nbytes += len(json.dumps(r["row"], ensure_ascii=False, default=str).encode("utf-8"))
                if nbytes > MAX_BYTES:
                    raise HFError("the sample is larger than the 200 MB limit; ask for fewer rows")
                rows.append(r["row"])
                offs.append(o)
        if progress:
            progress(len(rows) + len(skipped), n, "rows")
    # datasets-server reads cannot be pinned to a revision: ask the Hub once more and refuse if the dataset moved
    again = hub_info(dataset_id, fetch, sleep)
    if again["revision"] != info["revision"]:
        raise HFError(f"the dataset changed on the Hub while its rows were being read (revision {info['revision'][:12]} "
                      f"became {str(again['revision'])[:12]}); nothing was written, try the import again")
    return {"rows": rows, "offsets": offs, "skipped": skipped,
            "meta": {"dataset": dataset_id, **info, "revision_verified": True, "config": config, "split": split,
                     "total_rows": total}}
