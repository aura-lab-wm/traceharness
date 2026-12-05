"""H Company trajectory bundles (Hcompany/trajectories on Hugging Face) -> lab ledger.

The bundle, as its dataset card lays it out and the files confirm:

    data/index.json        {"benchmarks", "trajectories": [{id, model, benchmark, run, task, ...}]}
    data/t/<id>.json       one run: id, model, benchmark, run, runs, task, instruction, success, score,
                           duration_s, usage, verifier, system, steps
    img/<id>/<n>.webp      screenshots: copied into the run's screens/ when present next to data/

A step is {image, observation, thought, note, calls: [{name, args}], results: [str], usage:
{prompt_tokens, completion_tokens, reasoning_tokens, cached_tokens}}. prompt_tokens already holds the
cached part. A click answers with the next screenshot, not text, so a step can have fewer results than
calls: results pair with calls by position and a call without one gets an empty result. A step's
observation (the sandbox banner before the first step, almost never anything later) is not kept.

One run per file: task = "<benchmark>/<task>", repeat_index = run - 1, verdict = the bundle's `success`,
which is the benchmark's own checker. Steps carry no clock; the wall time is `duration_s`.

OSWorld-Human task configs under examples/<domain>/<task_id>.json at or above the bundle root add the human
reference path to an OSWorld run (human_steps / human_steps_grouped, as osworld.py does). The bundle names
OSWorld tasks chrome_1, gimp_2, ... rather than by OSWorld's ids, so a run whose task id finds no config is
matched by its instruction (trimmed); an instruction that two configs share matches neither.
"""
from __future__ import annotations

import json
import os
from collections import Counter
from typing import Iterator, Optional

from .common import Event, Session
from .osworld import human_path, task_configs
from .screens import grid_of, image_size, local_image, pointer_action, scaled, screen

NAME = "hcompany"
DESCRIPTION = "H Company trajectory bundle (Hcompany/trajectories): one run per data/t/<id>.json, with tokens and verdict"
PATTERNS = ["data/t/<id>.json (id, benchmark, task, instruction, success, steps[] with calls and usage)",
            "examples/<domain>/<task_id>.json beside the bundle (optional: OSWorld-Human path, by task id or instruction)"]
#: the one Hugging Face dataset this format comes from
HUB = "Hcompany/trajectories"

_KEYS = ("id", "benchmark", "task", "instruction", "success", "steps")

#: files the adapter could not read: (file name, reason), for the last sessions() call
SKIPPED: list = []


def _load(path: str) -> Optional[dict]:
    if not os.path.isfile(path) or not path.endswith(".json"):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError):
        return None
    if isinstance(d, dict) and all(k in d for k in _KEYS) and isinstance(d["steps"], list):
        return d
    return None


def sniff(path: str) -> float:
    return 0.95 if _load(path) is not None else 0.0


def _usage(u) -> dict:
    if not isinstance(u, dict) or "prompt_tokens" not in u:
        return {}
    return {"input_tokens": int(u.get("prompt_tokens") or 0), "output_tokens": int(u.get("completion_tokens") or 0),
            "cache_read_input_tokens": int(u.get("cached_tokens") or 0)}


REDACTED = "redacted"     # H Company's stand-in picture for a withheld screen (img/<id>/redacted.png)


def _shots(d: dict, root: str) -> tuple:
    """([kind per step], [screen name per step], media). Step i's image is the screen its calls were chosen on, but
    not every image is a screen: "redacted" is a withheld screen, and a picture of another size than the run's first
    one is a file the agent opened (view_image). Holo takes no new screenshot after a shell or plan step, so the next step names the same
    file again: one copy, one name."""
    srcs = []
    for step in d["steps"]:
        rel = step.get("image") if isinstance(step, dict) and isinstance(step.get("image"), str) else ""
        srcs.append(local_image(root, rel))
    # the run opens on the desktop, so its first picture that is not withheld has the screen's size
    screen_size = next((image_size(p) for p in srcs if p and not _withheld(p)), None)
    kinds, names, media, seen = [], [], {}, {}
    for i, src in enumerate(srcs):
        if not src:
            kinds.append("none")
        elif _withheld(src):
            kinds.append("redacted")
        elif image_size(src) != screen_size:
            kinds.append("picture")
        else:
            kinds.append("screen")
            if src not in seen:
                seen[src] = f"step{i + 1:04d}{os.path.splitext(src)[1].lower()}"
                media[seen[src]] = src
        names.append(seen.get(src) if kinds[-1] == "screen" else None)
    return kinds, names, media


def _withheld(path: str) -> bool:
    return os.path.splitext(os.path.basename(path))[0].lower() == REDACTED


def _before_after(kinds: list, names: list) -> list:
    """(before, after, later) per step. before: the step's own screen, or for a step that showed an opened file the
    last screen; after: the next NEW screenshot, None when a withheld screen comes first; later: how many later
    steps also ran before that screenshot was taken."""
    out, last = [], None
    for i, kind in enumerate(kinds):
        before = names[i] if kind == "screen" else (last if kind == "picture" else None)
        last = before
        after, later = None, 0
        for k in range(i + 1, len(kinds)):
            if kinds[k] == "redacted":
                break
            if names[k] and names[k] != before:
                after, later = names[k], k - i - 1
                break
        out.append((before, after, later if after else 0))
    return out


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _xy(args: dict, kx: str, ky: str) -> Optional[dict]:
    x, y = _num(args.get(kx)), _num(args.get(ky))
    return {"x": x, "y": y} if x is not None and y is not None else None


def _events(d: dict, root: str = "") -> tuple:
    events = [Event("user", text=str(d.get("instruction") or ""))]
    rid = str(d["id"])
    kinds, names, media = _shots(d, root)
    plan = _before_after(kinds, names)
    grid = grid_of(str(d.get("system") or ""))
    for i, step in enumerate(d["steps"]):
        if not isinstance(step, dict):
            continue
        before, after, later = plan[i]
        image = image_size(media[before or after]) if (before or after) else None
        taken = int(before[4:8]) if before else None              # names are step<first step it was taken at>
        before_step = taken if taken and taken != i + 1 else None
        ncalls = sum(isinstance(c, dict) for c in step.get("calls") or [])
        req, u = f"{rid}:{i}", _usage(step.get("usage"))
        thought, note = str(step.get("thought") or ""), str(step.get("note") or "")
        if thought:
            events.append(Event("reasoning", text=thought, usage=u, request_id=req))
        if note:
            events.append(Event("assistant", text=note, usage=u, request_id=req))
        results = step.get("results") or []
        for j, call in enumerate(step.get("calls") or []):
            if not isinstance(call, dict):
                continue
            cid = f"{rid}-{i}-{j}"
            args = call.get("args") if isinstance(call.get("args"), dict) else {}
            click, start = _xy(args, "x", "y") or _xy(args, "x2", "y2"), _xy(args, "x1", "y1")   # drag_and_drop: x1..y2
            rec = None
            if click and grid:
                # the prompt put pointer coordinates on a 0..grid scale over the screenshot, not in its pixels
                rec = {**click, "space": f"0-{grid} grid"}
                sx, sy = (image[0] / grid, image[1] / grid) if image else (None, None)
                click, start = (scaled(click, sx, sy), scaled(start, sx, sy)) if image else (None, None)
            target = args.get("element") if isinstance(args.get("element"), str) else args.get("description")
            scr = screen(before, after, image, click, start, target if isinstance(target, str) else None, rec,
                         pointer_action(call.get("name"), args.get("button")), later=later, step_calls=ncalls,
                         before_step=before_step)
            events.append(Event("tool_call", call_id=cid, name=str(call.get("name") or "?"), args=args,
                                usage=u, request_id=req, raw={"screen": scr} if scr else {}))
            text = results[j] if j < len(results) else ""
            events.append(Event("tool_result", call_id=cid, text=text if isinstance(text, str) else json.dumps(text)))
    return events, media


def _bundle_root(path: str) -> str:
    """The folder that holds data/t/<id>.json and img/<id>/."""
    return os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(path))))


def task_index(root: str) -> tuple:
    """(config by task id, (task id, config) by trimmed instruction) for the task configs beside the bundle."""
    by_id = task_configs(root)
    text = {k: str(c.get("instruction") or "").strip() for k, c in by_id.items()}
    shared = Counter(text.values())
    return by_id, {t: (k, by_id[k]) for k, t in text.items() if t and shared[t] == 1}


def _human(d: dict, tasks: tuple) -> dict:
    """The OSWorld-Human path for an OSWorld run, with the config it came from and how it was matched."""
    by_id, by_text = tasks
    if str(d.get("benchmark") or "").lower() != "osworld":
        return {}
    key, how = str(d.get("task")), "task id"
    cfg = by_id.get(key)
    if cfg is None:
        key, cfg = by_text.get(str(d.get("instruction") or "").strip(), (None, None))
        how = "instruction"
    path = human_path(cfg) if isinstance(cfg, dict) else {}
    return {**path, "osworld_task_id": key, "human_matched_by": how} if path else {}


def parse_file(path: str, tasks: Optional[tuple] = None) -> Optional[Session]:
    d = _load(path)
    if d is None:
        return None
    ok = d.get("success")
    verifier = d.get("verifier") if isinstance(d.get("verifier"), dict) else {}
    run = d.get("run") if isinstance(d.get("run"), int) and d.get("run") >= 1 else 1
    root = _bundle_root(path)
    if tasks is None:
        tasks = task_index(root)
    events, media = _events(d, root)
    return Session(source=NAME, session_id=str(d["id"]), path=path, model=str(d.get("model") or ""),
                   agent="holo", events=events, media=media, system_prompt=str(d.get("system") or ""),
                   task_id_hint=f"{d['benchmark']}/{d['task']}",
                   hidden_pass=ok if isinstance(ok, bool) else None,
                   outcome_source="the bundle's success flag (the benchmark's checker)" if isinstance(ok, bool)
                   else "no success flag in the file",
                   extra={"tool_overrides": {"answer": "submit"}},
                   repeat_index=run - 1,
                   run_extra={"benchmark": d["benchmark"], "run": run, "runs": d.get("runs"), "score": d.get("score"),
                              "verifier_exception": verifier.get("exception"), **_human(d, tasks)},
                   wall_seconds=d.get("duration_s") if isinstance(d.get("duration_s"), (int, float)) else None)


def sessions(path: str) -> Iterator[Session]:
    SKIPPED.clear()
    if os.path.isfile(path):
        files = [path]
        tasks = task_index(_bundle_root(path))
    else:
        files = []
        for dp, dn, fn in os.walk(path):
            dn[:] = sorted(d for d in dn if not d.startswith(".") and d not in ("img", "examples", "evaluation_examples"))
            files.extend(os.path.join(dp, f) for f in sorted(fn) if f.endswith(".json") and f != "index.json")
        tasks = task_index(os.path.normpath(path))
    for p in files:
        try:
            s = parse_file(p, tasks)
        except Exception as e:                   # one bad file must not end the stream
            SKIPPED.append((os.path.basename(p), f"{type(e).__name__}: {e}"[:200]))
            continue
        if s is not None:
            yield s
