"""What a model server says about its load right now, in its own words: Ollama's loaded models (/api/ps), llama.cpp's
slots (/slots), and a Prometheus /metrics page as vLLM and llama.cpp give it. Only servers on this computer are read
(a served model's tunnel, a server here); the address always comes from what this server started, never a request.

The idea of showing a model server's live load beside its GPU comes from awtop by Aishwarya Wambule
(https://github.com/aishwaryawambule/awtop). This module reads the engines' public endpoints itself and shares no code
with it.
"""
from __future__ import annotations

import json
import re
import threading
import time
import urllib.request

TIMEOUT = 3
_LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_HERE = re.compile(r"^http://127\.0\.0\.1:\d{1,5}$")
_METRIC = re.compile(r"^([A-Za-z_:][A-Za-z0-9_:]*)(?:\{[^}]*\})?\s+([-+0-9.eE]+|NaN|\+Inf|-Inf)\s*(?:\d+)?$")

# the numbers each engine publishes, under the names we show them by
VLLM = {"running": "vllm:num_requests_running", "waiting": "vllm:num_requests_waiting",
        "cache": ("vllm:kv_cache_usage_perc", "vllm:gpu_cache_usage_perc"),
        "written": "vllm:generation_tokens_total", "read": "vllm:prompt_tokens_total"}
LLAMA = {"running": "llamacpp:requests_processing", "waiting": "llamacpp:requests_deferred",
         "cache": ("llamacpp:kv_cache_usage_ratio",),
         "written": "llamacpp:tokens_predicted_total", "read": "llamacpp:prompt_tokens_total"}

_LOCK = threading.Lock()
_LAST: dict[str, tuple[float, float | None, float | None]] = {}   # address -> (when, tokens written, tokens read)


def forget() -> None:
    with _LOCK:
        _LAST.clear()


def _fetch(url: str) -> str:
    with _LOCAL.open(url, timeout=TIMEOUT) as r:
        return r.read(2_000_000).decode("utf-8", "replace")


def metrics(text: str) -> dict[str, float]:
    """Prometheus text as {name: sum over its labels}."""
    out: dict[str, float] = {}
    for line in text.splitlines():
        m = _METRIC.match(line.strip())
        if not m or line.startswith("#"):
            continue
        try:
            v = float(m.group(2))
        except ValueError:
            continue
        if v == v and abs(v) != float("inf"):
            out[m.group(1)] = out.get(m.group(1), 0.0) + v
    return out


def _try(fetch, url):
    try:
        return fetch(url)
    except (OSError, ValueError):
        return None


def _json(text):
    try:
        return json.loads(text) if text else None
    except ValueError:
        return None


def _rate(base: str, now: float, written: float | None, read: float | None) -> tuple[float | None, float | None]:
    with _LOCK:
        prev = _LAST.get(base)
        _LAST[base] = (now, written, read)
    if not prev or now <= prev[0]:
        return None, None
    dt = now - prev[0]
    w = (written - prev[1]) / dt if written is not None and prev[1] is not None and written >= prev[1] else None
    r = (read - prev[2]) / dt if read is not None and prev[2] is not None and read >= prev[2] else None
    return (round(w, 1) if w is not None else None), (round(r, 1) if r is not None else None)


def read(base: str, fetch=None, now: float | None = None) -> dict:
    """{engine, running, waiting, slots, busy, cache, writing, reading, loaded, error}: None where the server says nothing."""
    if not _HERE.fullmatch(base or ""):
        raise ValueError("only a server on this computer is read")
    fetch = fetch or _fetch
    now = time.time() if now is None else now
    out = {"engine": None, "running": None, "waiting": None, "slots": None, "busy": None, "cache": None,
           "writing": None, "reading": None, "loaded": [], "error": None}
    ps = _json(_try(fetch, base + "/api/ps"))
    if isinstance(ps, dict) and isinstance(ps.get("models"), list):
        out["engine"] = "ollama"
        for m in ps["models"]:
            if not isinstance(m, dict):
                continue
            size, vram = m.get("size"), m.get("size_vram")
            out["loaded"].append({
                "name": str(m.get("name") or m.get("model") or "")[:120],
                "gb": round(size / 1e9, 1) if isinstance(size, (int, float)) and size > 0 else None,
                "on_gpu": round(vram / size, 2) if isinstance(size, (int, float)) and size > 0 and isinstance(vram, (int, float)) else None,
                "context": m.get("context_length") if isinstance(m.get("context_length"), int) else None,
                "until": str(m["expires_at"])[:40] if isinstance(m.get("expires_at"), str) else None})
        return out
    slots = _json(_try(fetch, base + "/slots"))
    if isinstance(slots, list) and slots:
        out["engine"] = "llama.cpp"
        out["slots"] = len(slots)
        out["busy"] = sum(1 for s in slots if isinstance(s, dict) and (s.get("is_processing") is True or s.get("state") == 1))
    page = metrics(_try(fetch, base + "/metrics") or "")
    names = VLLM if any(k.startswith("vllm:") for k in page) else LLAMA if any(k.startswith("llamacpp:") for k in page) else None
    if names:
        out["engine"] = out["engine"] or ("vllm" if names is VLLM else "llama.cpp")
        num = lambda k: int(page[k]) if k in page else None     # noqa: E731
        out["running"], out["waiting"] = num(names["running"]), num(names["waiting"])
        cache = next((page[k] for k in names["cache"] if k in page), None)
        out["cache"] = round(cache, 3) if cache is not None else None
        out["writing"], out["reading"] = _rate(base, now, page.get(names["written"]), page.get(names["read"]))
    if out["engine"] is None:
        out["error"] = "This server reports no load: it is not Ollama, llama.cpp or vLLM, or its metrics page is off."
    return out
