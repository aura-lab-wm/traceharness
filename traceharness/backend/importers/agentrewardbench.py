"""AgentRewardBench trajectories (McGill-NLP/agent-reward-bench on Hugging Face) -> lab ledger.

The hub keeps one AgentLab run per file, cleaned/<benchmark>/<agent>/<agent>_on_<benchmark>/<task>.json:
benchmark, agent (GenericAgent-<model>), model, valid, experiment, goal, seed, model_args, flags, summary_info
and steps. A step is {num, reasoning, action, url, last_action_error, stats: {input_tokens, output_tokens,
cost, n_retry_llm, ...}, ...} plus the page (axtree, screenshot path); the last step holds only the final page
(action null). An action is one BrowserGym call, click('149') or send_msg_to_user('...'). The task id is the
file name (webarena.155); each agent ran each task once.

Verdict: summary_info.cum_reward, the benchmark's own checker (1 = pass). Beside cleaned/, data/annotations.csv
holds the expert labels (success, side effect, optimality, looping; one row per annotator), kept as
expert_labels. WebArena-Verified's task file and hard subset (webarena-verified.json and
webarena-verified-hard.json, anywhere under a webarena-verified/ folder beside cleaned/) add
webarena_verified: {hard, revision} to a WebArena run.

Tokens are per step (stats). A step's error shows on the next step (last_action_error). Cost is kept only when
the run recorded more than 0; the others record 0 for models that were never priced, so it is unknown. No
clock per step: the wall time is the run's environment seconds plus agent seconds.

Pictures: a step's screenshot_path (trajectories/screenshots/<benchmark>/<agent>/<task>/screenshot_step_N.png) is
read from screenshots/ beside cleaned/. Step N's picture is the page action N acted on, and step N+1's the page
after it.
"""
from __future__ import annotations

import ast
import csv
import json
import os
import re
from typing import Iterator, Optional

from .common import Event, Session
from .screens import image_size, local_image, screen

NAME = "agentrewardbench"
DESCRIPTION = "AgentRewardBench trajectories (McGill-NLP/agent-reward-bench): one AgentLab run per cleaned/<benchmark>/<agent>/<exp>/<task>.json"
PATTERNS = ["cleaned/<benchmark>/<agent>/<exp>/<task>.json (benchmark, agent, experiment, goal, summary_info, steps[])",
            "data/annotations.csv beside cleaned/ (optional: expert labels per annotator)",
            "webarena-verified/ beside cleaned/ (optional: webarena-verified.json, webarena-verified-hard.json)"]
HUB = "McGill-NLP/agent-reward-bench"

_HEAD = re.compile(r'^\s*\{\s*"benchmark"\s*:\s*"[^"]*"\s*,\s*"agent"\s*:')
_HEAD_KEYS = ('"experiment"', '"goal"', '"summary_info"')
_CALL = re.compile(r"^\s*([A-Za-z_]\w*)\s*\(")
_LABELS = (("success", "trajectory_success"), ("side_effect", "trajectory_side_effect"),
           ("optimality", "trajectory_optimality"), ("looping", "trajectory_looping"))
_OBS = ("ax_tree", "screenshot", "som", "html")
#: actions that end the episode with the agent's answer
FINAL = {"send_msg_to_user": "submit", "report_infeasible": "submit"}

#: files the adapter could not read: (file name, reason), for the last sessions() call
SKIPPED: list = []


def sniff(path: str) -> float:
    if not os.path.isfile(path) or not path.endswith(".json"):
        return 0.0
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            head = f.read(32768)
    except OSError:
        return 0.0
    return 0.95 if _HEAD.match(head) and all(k in head for k in _HEAD_KEYS) else 0.0


def dataset_root(path: str) -> str:
    """The folder that holds cleaned/ (and data/, webarena-verified/): the part of the path before cleaned."""
    p = os.path.abspath(path)
    parts = p.split(os.sep)
    if "cleaned" in parts:
        return os.sep.join(parts[:len(parts) - 1 - parts[::-1].index("cleaned")]) or os.sep
    return p if os.path.isdir(p) else os.path.dirname(p)


def expert_labels(root: str) -> dict:
    """(agent, task id) -> [{annotator, success, side_effect, optimality, looping}] from data/annotations.csv."""
    out: dict = {}
    try:
        with open(os.path.join(root, "data", "annotations.csv"), encoding="utf-8", newline="") as f:
            for r in csv.DictReader(f):
                r = {k.strip(): (v or "").strip() for k, v in r.items() if k}
                key = (r.get("model_name", ""), r.get("task_id", ""))
                out.setdefault(key, []).append({"annotator": r.get("annotator_name", ""),
                                                **{k: r.get(col, "") for k, col in _LABELS}})
    except OSError:
        return {}
    return {k: sorted(v, key=lambda x: x["annotator"]) for k, v in out.items()}


def verified_tasks(root: str) -> dict:
    """WebArena task number -> {hard, revision} from WebArena-Verified's files under webarena-verified/."""
    found: dict = {}
    for dp, _dn, fn in os.walk(os.path.join(root, "webarena-verified")):
        for f in ("webarena-verified.json", "webarena-verified-hard.json"):
            if f in fn:
                found.setdefault(f, os.path.join(dp, f))
    docs = {}
    for f, p in found.items():
        try:
            with open(p, encoding="utf-8") as fh:
                docs[f] = json.load(fh)
        except (OSError, ValueError):
            continue
    tasks = docs.get("webarena-verified.json")
    subset = docs.get("webarena-verified-hard.json")
    hard = set(subset.get("task_ids") or []) if isinstance(subset, dict) else None
    out: dict = {}
    if isinstance(tasks, list):
        for t in tasks:
            if isinstance(t, dict) and isinstance(t.get("task_id"), int):
                out[t["task_id"]] = {"revision": t.get("revision")}
    for n in (hard or ()):
        out.setdefault(n, {})
    for n, v in out.items():
        if hard is not None:
            v["hard"] = n in hard
    return out


def _load(path: str) -> Optional[dict]:
    if sniff(path) == 0.0:
        return None
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    return d if isinstance(d, dict) and isinstance(d.get("steps"), list) else None


def _call(action: str) -> tuple[str, dict]:
    """(name, args) for one BrowserGym action string; the answer of a final action is kept as its message."""
    m = _CALL.match(action)
    name = m.group(1) if m else "action"
    args = {"code": action[:1000]}
    if name in FINAL:
        try:
            call = ast.parse(action.strip(), mode="eval").body
            first = ast.literal_eval(call.args[0]) if isinstance(call, ast.Call) and call.args else None
        except (SyntaxError, ValueError):
            first = None
        if isinstance(first, str):
            args["message"] = first[:2000]
    return name, args


def _usage(stats) -> dict:
    if not isinstance(stats, dict) or not ("input_tokens" in stats or "output_tokens" in stats):
        return {}
    return {"input_tokens": int(stats.get("input_tokens") or 0), "output_tokens": int(stats.get("output_tokens") or 0)}


def _shot(step: dict, root: str) -> Optional[str]:
    parts = str(step.get("screenshot_path") or "").replace("\\", "/").split("/")
    if not root or "screenshots" not in parts:
        return None
    return local_image(root, "/".join(parts[parts.index("screenshots"):]))


def _events(d: dict, sid: str, root: str = "") -> tuple:
    """(events, media)"""
    events = [Event("user", text=str(d.get("goal") or "").strip())]
    steps = [s for s in d["steps"] if isinstance(s, dict)]
    shots = [_shot(s, root) for s in steps]
    media: dict = {}

    def picture(k: int) -> Optional[str]:
        if k >= len(shots) or not shots[k]:
            return None
        name = f"step{k:04d}{os.path.splitext(shots[k])[1].lower() or '.png'}"
        media[name] = shots[k]
        return name

    for i, s in enumerate(steps):
        req = f"{sid}:{s.get('num', i)}"
        u = _usage(s.get("stats"))
        if isinstance(s.get("reasoning"), str) and s["reasoning"].strip():
            events.append(Event("reasoning", text=s["reasoning"], usage=u, request_id=req))
        action = s.get("action")
        if not isinstance(action, str) or not action.strip():
            if events[-1].kind == "reasoning" and i + 1 < len(steps):
                events.append(Event("turn_end"))      # a reply with no action is a step of its own
            continue
        name, args = _call(action)
        cid = f"{sid}-{i}"
        seen, then = picture(i), picture(i + 1)
        scr = screen(seen, then, image_size(media[then or seen]) if (then or seen) else None)
        events.append(Event("tool_call", call_id=cid, name=name, args=args, usage=u, request_id=req,
                            raw={"screen": scr} if scr else {}))
        after = steps[i + 1] if i + 1 < len(steps) else {}
        err = str(after.get("last_action_error") or "").strip()
        page = str(after.get("url") or "")
        events.append(Event("tool_result", call_id=cid, text="\n".join(x for x in (page, err) if x),
                            ok=(not err) if after else None))
    return events, media


def _num(v) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _exit(info: dict) -> str:
    if info.get("err_msg"):
        return f"error: {str(info['err_msg'])[:180]}"
    if info.get("truncated"):
        return "max_steps"
    return "submitted" if info.get("terminated") else ""


def _task(path: str) -> str:
    return os.path.splitext(os.path.basename(path))[0]


def parse_file(path: str, labels: Optional[dict] = None, verified: Optional[dict] = None) -> Optional[Session]:
    d = _load(path)
    if d is None:
        return None
    root = dataset_root(path)
    if labels is None or verified is None:
        labels = expert_labels(root) if labels is None else labels
        verified = verified_tasks(root) if verified is None else verified
    task, agent = _task(path), str(d.get("agent") or "")
    sid = f"{d.get('experiment') or agent}/{task}"
    info = d.get("summary_info") if isinstance(d.get("summary_info"), dict) else {}
    reward = _num(info.get("cum_reward"))
    env_s, agent_s = _num(info.get("stats.cum_step_elapsed")), _num(info.get("stats.cum_agent_elapsed"))
    cost = _num(info.get("stats.cum_cost"))
    secs = [x for x in (env_s, agent_s) if x is not None]
    obs = (d.get("flags") or {}).get("obs") if isinstance(d.get("flags"), dict) else None
    extra = {"benchmark": d.get("benchmark"), "experiment": d.get("experiment"), "valid": d.get("valid"),
             "reward": reward, "benchmark_success": reward >= 1.0 if reward is not None else None,
             "terminated": info.get("terminated"), "truncated": info.get("truncated"),
             "llm_calls": info.get("stats.cum_n_retry_llm"), "env_seconds": env_s, "agent_seconds": agent_s,
             "observation": [k for k in _OBS if isinstance(obs, dict) and obs.get(f"use_{k}") is True],
             "expert_labels": labels.get((agent, task), [])}
    m = re.fullmatch(r"webarena\.(\d+)", task)
    if m and int(m.group(1)) in verified:
        extra["webarena_verified"] = dict(verified[int(m.group(1))])
    version = next((l.split("==", 1)[1] for l in str(d.get("package_version") or "").splitlines()
                    if l.startswith("agentlab==")), "")
    args = d.get("model_args") if isinstance(d.get("model_args"), dict) else {}
    events, media = _events(d, sid, root)
    return Session(source=NAME, session_id=sid, path=path, model=str(d.get("model") or args.get("model_name") or ""),
                   agent="genericagent", agent_version=version, events=events, media=media,
                   temperature=_num(args.get("temperature")), task_id_hint=task,
                   hidden_pass=(reward >= 1.0) if reward is not None else None,
                   outcome_source="summary_info.cum_reward (the benchmark's checker)" if reward is not None
                   else "no reward in the file",
                   exit_status=_exit(info),
                   extra={"tool_overrides": dict(FINAL), **({} if cost else {"unmeasured": ["cost"]})},
                   run_extra=extra,
                   wall_seconds=sum(secs) if secs else None,
                   cost_usd=cost if cost else None)


def sessions(path: str) -> Iterator[Session]:
    SKIPPED.clear()
    root = dataset_root(path)
    labels, verified = expert_labels(root), verified_tasks(root)
    if os.path.isfile(path):
        files = [path]
    else:
        files = []
        for dp, dn, fn in os.walk(path):
            dn[:] = sorted(x for x in dn if not x.startswith(".") and x not in ("data", "webarena-verified",
                                                                             "screenshots", "judgments"))
            files.extend(os.path.join(dp, f) for f in sorted(fn) if f.endswith(".json"))
    for p in files:
        try:
            s = parse_file(p, labels, verified)
        except Exception as e:                   # one bad file must not end the stream
            SKIPPED.append((os.path.basename(p), f"{type(e).__name__}: {e}"[:200]))
            continue
        if s is not None:
            yield s
