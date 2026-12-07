"""Models served on another machine (docs/REMOTE.md): which `<machine>/<model>` ids this console can run right now, and
where. Filled by a served Ollama once its tunnel answers; emptied when it stops."""
from __future__ import annotations

import threading

_LOCK = threading.Lock()
_SERVED: dict[str, dict] = {}
_KNOWN: set[str] = set()      # machines that served a model in this console, so a stopped one is named as stopped


def register(machine: str, base_url: str, names: list[str]) -> None:
    with _LOCK:
        _SERVED[machine] = {"base_url": base_url.rstrip("/"), "models": list(dict.fromkeys(names))}
        _KNOWN.add(machine)


def unregister(machine: str) -> None:
    with _LOCK:
        _SERVED.pop(machine, None)


def _lookup(model_id: str) -> dict | None:
    machine, _, name = (model_id or "").partition("/")
    s = _SERVED.get(machine)
    return {"base_url": s["base_url"], "api_model": name} if s and name in s["models"] else None


def served_model(model_id: str) -> dict | None:
    """{base_url, api_model} for a `<machine>/<model>` served now, else None."""
    with _LOCK:
        return _lookup(model_id)


def stopped(model_id: str) -> bool:
    """A model of a machine that served models here earlier, not served now."""
    with _LOCK:
        return (model_id or "").partition("/")[0] in _KNOWN and _lookup(model_id) is None


def served_ids() -> list[str]:
    with _LOCK:
        return [f"{m}/{n}" for m, s in _SERVED.items() for n in s["models"]]
