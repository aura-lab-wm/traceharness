"""OSWorld results folders -> lab ledger.

OSWorld writes one folder per task, <result_dir>/<action_space>/<observation>/<model>/<domain>/<task_id>/,
holding traj.jsonl (one line per action: step_num, action_timestamp, action, response, reward, done,
info, screenshot_file), result.txt (the checker's score, 0..1) and screenshots, with the run's settings
in args.json a few folders up. The OSWorld-Verified zips keep this layout, some without the leading
folders.

Each folder directly under the imported path is one results set (one agent run over the tasks). Sets
with the same action space, model and step limit are repeats of one setup, numbered in name order.

The task text is not in the results. When the imported path also has OSWorld task configs under
examples/<domain>/<task_id>.json (evaluation_examples/ or OSWorld-Human), the instruction comes from
there, and an OSWorld-Human config adds its human reference path as human_steps / human_steps_grouped.

One line is one step, as OSWorld-Human counts them; lines that share a step_num share one reply. The
action is an Anthropic computer-tool dict (named computer.<action>), pyautogui code (named after its
first call) or DONE / FAIL / WAIT. A score of 1 passes; a partial score is not a pass and is kept as
`score`. Timestamps are the runner's local clock (the zone is not recorded). No token counts.
"""
from __future__ import annotations

import ast
import json
import os
import re
from datetime import datetime
from typing import Iterator, Optional

from .common import Event, Session
from .screens import image_size, local_image, point_of, pointer_action, pyautogui_call, pyautogui_point, scaled, screen

# OSWorld's Claude agent works on a 1280 x 720 copy of the screen and scales its clicks up
# (mm_agents/anthropic/main.py: resize_factor = screen_size / (1280, 720)); pyautogui scripts use screen pixels.
CLAUDE_SPACE = (1280, 720)

NAME = "osworld"
DESCRIPTION = "OSWorld results folder (<domain>/<task>/traj.jsonl + result.txt, args.json above); no token counts"
PATTERNS = ["traj.jsonl (step_num, action_timestamp, action, response per line)",
            "examples/<domain>/<task_id>.json beside the results (optional: instruction, OSWorld-Human path)"]
MISSING = frozenset({"usage"})

_HEAD = re.compile(r'"step_num"\s*:.*"action"\s*:', re.S)
_PYAUTOGUI = re.compile(r"pyautogui\.(\w+)")
_FINAL = {"DONE", "FAIL", "WAIT"}

#: task folders the adapter could not read: (folder, reason), for the last sessions() call
SKIPPED: list = []


def sniff(path: str) -> float:
    if not os.path.isfile(path) or os.path.basename(path) != "traj.jsonl":
        return 0.0
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            head = f.readline()
    except OSError:
        return 0.0
    return 0.95 if _HEAD.search(head) else 0.0


def _stamp(stamp) -> Optional[datetime]:
    """The runner's clock: '20260101@100005123456', or '20260101@100005' without the fraction (Agent S3)."""
    text = str(stamp)
    # by length: strptime would read "044301" as 04:43:00.1 if the fraction were allowed (seconds take one digit)
    fmt = "%Y%m%d@%H%M%S" if len(text.partition("@")[2]) == 6 else "%Y%m%d@%H%M%S%f"
    try:
        return datetime.strptime(text, fmt)
    except ValueError:
        return None


def _iso(stamp) -> str:
    """'20260101@100005123456' -> '2026-01-01T10:00:05.123Z' (runner clock, written as UTC)."""
    t = _stamp(stamp)
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + f"{t.microsecond // 1000:03d}Z" if t else ""


def _action(raw) -> tuple[str, dict]:
    """(call name, args) for one traj.jsonl action."""
    if isinstance(raw, str) and raw.strip().startswith("{"):
        try:
            raw = ast.literal_eval(raw.strip())
        except (ValueError, SyntaxError):
            pass
    if isinstance(raw, dict):
        inp = raw.get("input") if isinstance(raw.get("input"), dict) else {}
        name = str(raw.get("name") or raw.get("action_type") or "action")
        if inp.get("action"):
            name = f"{name}.{inp['action']}"
        args = {k: v for k, v in inp.items() if k != "action"}
        if isinstance(raw.get("command"), str):
            args["code"] = raw["command"][:1000]
        return name, args
    code = str(raw if raw is not None else "").strip()
    if code in _FINAL:
        return code, {}
    first = _PYAUTOGUI.search(code)
    return (f"pyautogui.{first.group(1)}" if first else "python"), {"code": code[:1000]}


def _score(task_dir: str) -> Optional[float]:
    try:
        with open(os.path.join(task_dir, "result.txt"), encoding="utf-8") as f:
            top = f.readline().strip()
    except OSError:
        return None
    if top in ("True", "False"):
        return 1.0 if top == "True" else 0.0
    try:
        return float(top)
    except ValueError:
        return None


def _args(task_dir: str, set_dir: str) -> dict:
    """The nearest args.json between the task folder and its results set."""
    d = os.path.dirname(task_dir)
    while True:
        p = os.path.join(d, "args.json")
        if os.path.isfile(p):
            try:
                with open(p, encoding="utf-8") as f:
                    a = json.load(f)
                return a if isinstance(a, dict) else {}
            except (OSError, ValueError):
                return {}
        if os.path.normpath(d) == os.path.normpath(set_dir) or len(d) <= len(set_dir):
            return {}
        d = os.path.dirname(d)


def task_configs(root: str) -> dict:
    """task id -> OSWorld task config, from examples/<domain>/<id>.json at or above the import root."""
    out: dict = {}
    for base in (root, os.path.dirname(root)):
        for sub in ("examples", os.path.join("evaluation_examples", "examples")):
            ex = os.path.join(base, sub)
            if not os.path.isdir(ex):
                continue
            for dp, _dn, fn in os.walk(ex):
                for f in fn:
                    if not f.endswith(".json"):
                        continue
                    try:
                        with open(os.path.join(dp, f), encoding="utf-8") as fh:
                            c = json.load(fh)
                    except (OSError, ValueError):
                        continue
                    if isinstance(c, dict):
                        out.setdefault(str(c.get("id") or f[:-5]), c)
        if out:
            break
    return out


def human_path(cfg: dict) -> dict:
    """{human_steps, human_steps_grouped} from an OSWorld-Human config, {} for a plain OSWorld one."""
    human = cfg.get("human-ground-truth")
    if not isinstance(human, dict) or not human:
        return {}
    return {"human_steps": len(human.get("single-action") or []),
            "human_steps_grouped": len(human.get("grouped-action") or [])}


def _lines(path: str) -> list:
    rows = []
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if isinstance(r, dict):
                rows.append(r)
    return rows


def _point(name: str, args: dict, claude: bool, image) -> tuple:
    """(click, drag_from, recorded) with click and drag_from in the image's pixels; recorded is the click as the
    agent wrote it when it had to be scaled (Claude works on a 1280 x 720 copy of the screen)."""
    if name.startswith("computer."):
        end, start = point_of(args.get("coordinate")), point_of(args.get("start_coordinate"))
        if not (claude and image):
            return end, start, None
        sx, sy = image[0] / CLAUDE_SPACE[0], image[1] / CLAUDE_SPACE[1]
        rec = {**end, "space": f"{CLAUDE_SPACE[0]} x {CLAUDE_SPACE[1]}, the agent's copy of the screen"} if end else None
        return scaled(end, sx, sy), scaled(start, sx, sy), rec
    if isinstance(args.get("code"), str):
        return pyautogui_point(args["code"]), None, None
    return None, None, None


FIRST_SCREENS = ("step_0.png", "initial_state.png")   # the screen before the first action, kept by some runners


def _code_agent(r: dict) -> Optional[tuple]:
    """(args, summary) when this line handed the task to a code agent (Agent S3: code_agent_output), else None.
    The line's own action is then only the runner's wait; the code agent's work is in its summary."""
    out = r.get("code_agent_output")
    if not out:
        return None
    if isinstance(out, str):
        try:
            out = ast.literal_eval(out)
        except (ValueError, SyntaxError):
            return {"task": ""}, out[:4000]
    if not isinstance(out, dict):
        return {"task": ""}, str(out)[:4000]
    task = str(out.get("task_instruction") or r.get("plan_code") or "")
    return {"task": task[:1000]}, str(out.get("summary") or out.get("completion_reason") or "")[:4000]


def _events(rows: list, instruction: str, sid: str, task_dir: str = "", claude: bool = False) -> tuple:
    """(events, media): the screenshot saved after each line is the one the next line acted on."""
    events = [Event("user", text=instruction)] if instruction else []
    media: dict = {}
    first = next((p for p in (local_image(task_dir, f) for f in FIRST_SCREENS) if p), None)
    before = "step0000.png" if first else None
    if first:
        media[before] = first
    last_step, last_text = None, None
    for n, r in enumerate(rows):
        ts = _iso(r.get("action_timestamp"))
        step = str(r.get("step_num"))
        said = r.get("response") if isinstance(r.get("response"), str) else r.get("plan")   # Agent S3 writes "plan"
        text = said if isinstance(said, str) else ""
        req = f"{sid}:{step}"
        if text and (step != last_step or text != last_text):
            events.append(Event("assistant", ts=ts, text=text, request_id=req))
        last_step, last_text = step, text
        name, args = _action(r.get("action"))
        coded = _code_agent(r)
        if coded:
            name, args = "code_agent", coded[0]
        cid = f"{sid}:{n}"
        shot = r.get("screenshot_file") if isinstance(r.get("screenshot_file"), str) else ""
        if not shot and r.get("step_num") is not None and r.get("action_timestamp"):
            shot = f"step_{r['step_num']}_{r['action_timestamp']}.png"   # runners that do not name the file
        src = local_image(task_dir, os.path.basename(shot)) if shot else None
        after = None
        if src:
            after = f"step{n + 1:04d}{os.path.splitext(src)[1].lower() or '.png'}"
            media[after] = src
        image = image_size(media[after]) if after else (image_size(media[before]) if before else None)
        click, drag, rec = _point(name, args, claude, image)
        how = pointer_action(name if name.startswith("computer.") else pyautogui_call(args.get("code")))
        scr = screen(before, after, image, click, drag, recorded=rec, action=how)
        raw = {"screenshot": shot or None}
        if scr:
            raw["screen"] = scr
        events.append(Event("tool_call", ts=ts, call_id=cid, name=name, args=args, request_id=req, raw=raw))
        events.append(Event("tool_result", ts=ts, call_id=cid, text=coded[1] if coded else ""))
        before = after          # a missing file leaves the next step without a "before", never a stale one
    return events, media


def _seconds(rows: list) -> Optional[float]:
    stamps = [_stamp(r.get("action_timestamp")) for r in rows]
    if not stamps or not stamps[0] or not stamps[-1]:
        return None
    return round((stamps[-1] - stamps[0]).total_seconds(), 3)


def _sets(path: str) -> list:
    """[(set name, set folder, [task folders])]: the import folder itself when it holds tasks directly
    under a domain folder, otherwise each folder below it."""
    def tasks(d):
        found = []
        for dp, dn, fn in os.walk(d):
            dn[:] = sorted(x for x in dn if not x.startswith(".") and x not in ("examples", "evaluation_examples"))
            if "traj.jsonl" in fn:
                found.append(dp)
        return found
    path = os.path.normpath(path)
    subs = sorted(d for d in os.listdir(path) if os.path.isdir(os.path.join(path, d))
                  and not d.startswith(".") and d not in ("examples", "evaluation_examples"))
    direct = [t for t in tasks(path) if os.path.dirname(os.path.dirname(t)) == path]
    if direct or not subs:
        return [(os.path.basename(path), path, tasks(path))]
    return [(s, os.path.join(path, s), tasks(os.path.join(path, s))) for s in subs]


def sessions(path: str) -> Iterator[Session]:
    SKIPPED.clear()
    if os.path.isfile(path):
        path = os.path.dirname(os.path.dirname(os.path.dirname(path)))
    configs = task_configs(os.path.normpath(path))
    plan, seen = [], {}
    for name, set_dir, task_dirs in _sets(path):
        if not task_dirs:
            continue
        a = _args(task_dirs[0], set_dir)
        key = (a.get("action_space"), a.get("model"), a.get("max_steps"))
        plan.append((name, set_dir, task_dirs, a, seen.get(key, 0)))
        seen[key] = seen.get(key, 0) + 1
    for name, set_dir, task_dirs, a, repeat in plan:
        for task_dir in task_dirs:
            try:
                s = _session(name, set_dir, task_dir, a, repeat, configs)
            except Exception as e:                   # one bad folder must not end the stream
                SKIPPED.append((os.path.relpath(task_dir, path), f"{type(e).__name__}: {e}"[:200]))
                continue
            yield s


def _session(name: str, set_dir: str, task_dir: str, a: dict, repeat: int, configs: dict) -> Session:
    task_id = os.path.basename(task_dir)
    domain = os.path.basename(os.path.dirname(task_dir))
    a = _args(task_dir, set_dir) or a
    rows = _lines(os.path.join(task_dir, "traj.jsonl"))
    sid = f"{name}/{domain}/{task_id}"
    cfg = configs.get(task_id) or {}
    score = _score(task_dir)
    extra = {"results_set": name, "domain": domain, "score": score, "clock": "runner local time, zone not recorded",
             **human_path(cfg)}
    if score is None:
        verdict, why = None, "no readable result.txt"
    elif score >= 1.0:
        verdict, why = True, "result.txt score (1 = pass)"
    else:
        verdict = False
        why = "result.txt score (0 = fail)" if score <= 0 else "result.txt score (partial credit, not a pass)"
    max_steps = a.get("max_steps") if isinstance(a.get("max_steps"), int) else 0
    # no args.json: the nested layout still names them (<action_space>/<observation>/<model>/<domain>)
    above = os.path.relpath(os.path.dirname(os.path.dirname(task_dir)), set_dir).split(os.sep)
    nested = len(above) >= 3 and above[0] != "."
    model = str(a.get("model") or (above[-1] if nested else ""))
    space = str(a.get("action_space") or (above[-3] if nested else "unknown")).replace("_", "-")
    events, media = _events(rows, str(cfg.get("instruction") or ""), sid, task_dir, space.startswith("claude"))
    return Session(source=NAME, session_id=sid, path=os.path.join(task_dir, "traj.jsonl"),
                   model=model, agent=f"osworld-{space}",
                   agent_version=f"max{max_steps}" if max_steps else "",
                   events=events, media=media,
                   max_steps_declared=max_steps, task_id_hint=f"{domain}/{task_id}",
                   hidden_pass=verdict, outcome_source=why,
                   extra={"tool_overrides": {"done": "submit", "fail": "submit"}},
                   repeat_index=repeat, run_extra=extra, wall_seconds=_seconds(rows))
