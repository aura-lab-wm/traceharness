"""Models from the Hugging Face Hub for a machine's page (docs/REMOTE.md).

  search(text)          GGUF repositories whose name matches, most downloaded first
  files(repo)           one repository's quantizations with their file sizes, and whether it reads pictures
  kept(host) / keep / forget   the models a machine's page remembers, in data/remote/kept_models.json of the lab

A quantization's name is the tag llama.cpp and Ollama resolve (`repo:Q4_K_M`). The size is the size of its GGUF
file or files; a model needs somewhat more memory than its file to run. Only huggingface.co is asked, through the
catalog's fetcher, with no token: what is typed in the search box goes to the Hub and nowhere else.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.parse

from traceharness.catalog import hf_fetch

HUB = "https://huggingface.co"
RESULTS = 20
MIN_QUERY, MAX_QUERY = 2, 100
MAX_KEPT = 50               # per machine
PICTURES = "image-text-to-text"
# the end of a GGUF file's name: Q4_K_M, IQ3_XXS, BF16 ..., after an optional split marker
QUANT_RE = re.compile(r"(?:^|[-._])((?:I?Q\d[A-Z0-9_]*)|BF16|F16|F32)(?:-\d{5}-of-\d{5})?\.gguf$", re.I)
SPLIT_RE = re.compile(r"-\d{5}-of-\d{5}(?=\.gguf$)", re.I)
NOT_THE_MODEL = ("mmproj", "imatrix")             # a picture projector, calibration data: wherever the name says so
DRAFT = "mtp-"                                    # a draft head beside the model
QUANT_OK = re.compile(r"[A-Za-z0-9_]{1,20}")      # what serving a quantization takes (serve.QUANT)
OLLAMA_OK = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/:-]{0,199}")

_LOCK = threading.Lock()


def _reads_pictures(model: dict) -> bool:
    tags = model.get("tags") if isinstance(model.get("tags"), list) else []
    return model.get("pipeline_tag") == PICTURES or PICTURES in tags


def _hub_trouble(e: Exception) -> str:
    """What the page says when the Hub could not answer: a sentence of ours, never the exception's own text."""
    if isinstance(e, hf_fetch.RateLimited):
        return "Hugging Face asks to wait a moment: too many requests just now."
    return "Hugging Face could not be reached or refused the request. Try again in a moment."


def search(text: str, fetch=None) -> dict:
    """{models: [{repo, downloads, pictures}]}, and `error` when the Hub could not be asked."""
    text = " ".join(str(text or "").split())
    if len(text) < MIN_QUERY:
        return {"models": []}
    query = urllib.parse.urlencode({"search": text[:MAX_QUERY], "filter": "gguf", "sort": "downloads",
                                    "direction": "-1", "limit": str(RESULTS)})
    try:
        data, _next = (fetch or hf_fetch.http_page)(f"{HUB}/api/models?{query}")
    except hf_fetch.HFError as e:
        return {"models": [], "error": _hub_trouble(e)}
    out = []
    for m in data if isinstance(data, list) else []:
        if not isinstance(m, dict) or not isinstance(m.get("id"), str) or not hf_fetch.ID_RE.fullmatch(m["id"]):
            continue
        downloads = m.get("downloads")
        out.append({"repo": m["id"], "downloads": downloads if isinstance(downloads, int) else None,
                    "pictures": _reads_pictures(m)})
    return {"models": out}


def files(repo: str, fetch=None) -> dict:
    """{repo, quants: [{quant, gb}] smallest first, pictures}, and `error` in a sentence when there is none."""
    try:
        hf_fetch.check_id(repo)
    except hf_fetch.HFError:
        return {"repo": str(repo)[:200], "quants": [], "pictures": False,
                "error": "That is not a Hugging Face repository name: use owner/name."}
    try:
        info, _next = (fetch or hf_fetch.http_page)(f"{HUB}/api/models/{repo}?blobs=true")
    except hf_fetch.HFError as e:
        return {"repo": repo, "quants": [], "pictures": False, "error": f"{repo} could not be listed. {_hub_trouble(e)}"}
    info = info if isinstance(info, dict) else {}
    builds: dict[tuple[str, str], int] = {}       # (quantization, the file's name without its split marker) -> bytes
    projector = False
    for f in info.get("siblings") if isinstance(info.get("siblings"), list) else []:
        name = f.get("rfilename") if isinstance(f, dict) else None
        if not isinstance(name, str) or not name.lower().endswith(".gguf"):
            continue
        base = name.rsplit("/", 1)[-1].lower()
        if "mmproj" in base:
            projector = True
        if any(word in base for word in NOT_THE_MODEL) or base.startswith(DRAFT):
            continue
        m = QUANT_RE.search(name)
        if m and isinstance(f.get("size"), int):
            key = (m.group(1).upper(), SPLIT_RE.sub("", name))
            builds[key] = builds.get(key, 0) + f["size"]          # the parts of one split file add up
    # two builds can share a quantization (a base and an instruct one): the tag resolves to one, so show the larger
    sizes: dict[str, int] = {}
    for (quant, _stem), n in builds.items():
        sizes[quant] = max(sizes.get(quant, 0), n)
    quants = [{"quant": q, "gb": round(n / 1e9, 1)} for q, n in sorted(sizes.items(), key=lambda kv: kv[1])]
    out = {"repo": repo, "quants": quants, "pictures": projector or _reads_pictures(info)}
    if not quants:
        out["error"] = f"{repo} has no GGUF file a quantization could be read from, so it cannot be served here."
    return out


def kept_path() -> str:
    from traceharness.backend import paths
    return os.path.join(paths.DATA_ROOT, "remote", "kept_models.json")


def _load() -> dict:
    path = kept_path()
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except OSError:
        return {}
    except ValueError:
        try:                                 # set aside, so the next model kept does not write over it
            os.replace(path, path + ".unreadable")
        except OSError:
            pass
        return {}
    return {h: [m for m in ms if isinstance(m, dict)] for h, ms in data.items() if isinstance(ms, list)} \
        if isinstance(data, dict) else {}


def _save(data: dict) -> None:
    path = kept_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.part"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, sort_keys=True)
    os.replace(tmp, path)


def _entry(raw: dict) -> dict:
    """The entry as stored, or ValueError when it names nothing that could be served."""
    name, gguf, ollama, quant = raw.get("name"), raw.get("gguf") or None, raw.get("ollama") or None, raw.get("quant") or ""
    gb = raw.get("gb")
    if not isinstance(name, str) or not name.strip() or len(name) > 200:
        raise ValueError("a kept model needs a name")
    if gguf is None and ollama is None:
        raise ValueError("a kept model needs a GGUF repository or an Ollama name")
    if gguf is not None:
        try:
            hf_fetch.check_id(gguf)
        except hf_fetch.HFError:
            raise ValueError("that is not a Hugging Face repository name") from None
    if ollama is not None and not (isinstance(ollama, str) and OLLAMA_OK.fullmatch(ollama)):
        raise ValueError("that is not an Ollama name")
    if quant and not (isinstance(quant, str) and QUANT_OK.fullmatch(quant)):
        raise ValueError("that is not a quantization name")
    if gb is not None and not (isinstance(gb, (int, float)) and not isinstance(gb, bool) and 0 <= gb <= 100000):
        raise ValueError("that size cannot be right")
    return {"name": name.strip(), "gguf": gguf, "ollama": ollama, "quant": quant, "gb": gb,
            "pictures": bool(raw.get("pictures")), "at": int(time.time())}


def kept(host: str) -> list[dict]:
    """The models kept for `host`, newest first."""
    with _LOCK:
        return list(_load().get(host, []))


def keep(host: str, raw: dict) -> list[dict]:
    """Remember a model for `host` (again: it moves to the top). ValueError when it could not be served."""
    entry = _entry(raw)
    with _LOCK:
        data = _load()
        rest = [m for m in data.get(host, []) if (m.get("name"), m.get("quant")) != (entry["name"], entry["quant"])]
        data[host] = [entry, *rest][:MAX_KEPT]
        _save(data)
        return data[host]


def forget(host: str, name: str, quant: str = "") -> list[dict]:
    with _LOCK:
        data = _load()
        data[host] = [m for m in data.get(host, []) if (m.get("name"), m.get("quant") or "") != (name, quant or "")]
        _save(data)
        return data[host]
