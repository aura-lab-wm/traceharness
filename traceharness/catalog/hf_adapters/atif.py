"""F3: Harbor trial folders and ATIF `trajectory.json` / `trajectory.json.gz`.

An ATIF trajectory is {schema_version: "ATIF-v1.x", session_id, agent: {name, version, model_name}, steps:
[{step_id, timestamp, source: user | agent | system, message, reasoning_content, tool_calls: [{tool_call_id,
function_name, arguments}], observation: {results: [{source_call_id, content}]}, metrics: {prompt_tokens,
completion_tokens, cached_tokens, extra}}], final_metrics: {total_prompt_tokens, total_completion_tokens,
total_cached_tokens, total_cost_usd?}}.

The verdict and the task sit beside it: Harbor writes the trial's `result.json` (task_name, trial_name,
verifier_result.rewards, agent_result, exception_info) one folder up; other exports write `evaluation.json`
(reward.reward, score, configuration) next to it. A reward of exactly 1 or 0 is a pass or a fail; any other
reward is kept as a number and the pass stays unknown.
"""
from __future__ import annotations

import gzip
import json
import os
from typing import Iterator, Optional

from traceharness.backend.importers.common import Session

from . import _base as B

NAME = "atif"
CLUSTER = "F3"
TITLE = "Harbor trials / ATIF trajectory.json"
UNIT_NAMES = ("trajectory.json", "trajectory.json.gz")
MAX_BYTES = 512 * 1024 * 1024
LOST = (
    "a fractional reward is kept as a number (import_extra.reward); pass or fail then stays unknown",
    "the trial's nested agent session files (agent/sessions/*.jsonl) are not read: the ATIF trajectory is the run",
    "step extras (cwd, stop_reason, service tier) are not stored",
    "repeat index is 0: trial names carry no attempt number",
    "cost is unknown unless final_metrics.total_cost_usd or the trial's agent_result.cost_usd states it",
    B.STORAGE_LOST,
)


def is_unit(relpath: str) -> bool:
    return os.path.basename(relpath) in UNIT_NAMES


def score_tree(paths) -> float:
    paths = list(paths)
    units = [p for p in paths if is_unit(p)]
    if not units:
        return 0.0
    side = {os.path.basename(p) for p in paths} & {"result.json", "evaluation.json"}
    return 0.95 if side else 0.85


def _load(path: str) -> dict:
    if os.path.getsize(path) > MAX_BYTES:
        raise ValueError("the trajectory file is larger than 512 MB")
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict) or not str(data.get("schema_version") or "").startswith("ATIF"):
        raise ValueError("not an ATIF trajectory (no schema_version ATIF-…)")
    if not isinstance(data.get("steps"), list):
        raise ValueError("the ATIF trajectory has no steps")
    return data


def _sidecar(start: str, name: str, levels: int = 2) -> Optional[dict]:
    d = start
    for _ in range(levels + 1):
        p = os.path.join(d, name)
        if os.path.isfile(p) and os.path.getsize(p) < 32 * 1024 * 1024:
            try:
                with open(p, encoding="utf-8") as f:
                    v = json.load(f)
                return v if isinstance(v, dict) else None
            except (OSError, ValueError):
                return None
        d = os.path.dirname(d)
    return None


def _usage(m) -> Optional[dict]:
    m = B.as_dict(m)
    inp, out = B.count(m.get("prompt_tokens")), B.count(m.get("completion_tokens"))
    if inp is None and out is None:
        return None
    u = {"input_tokens": inp or 0, "output_tokens": out or 0}
    extra = B.as_dict(m.get("extra"))
    cr = B.count(extra.get("cache_read_input_tokens", m.get("cached_tokens")))
    cw = B.count(extra.get("cache_creation_input_tokens"))
    if cr is not None:
        u["cache_read_input_tokens"] = cr
    if cw is not None:
        u["cache_creation_input_tokens"] = cw
    return u


def _reward(result: Optional[dict], evaluation: Optional[dict]):
    if result:
        vr = B.as_dict(result.get("verifier_result"))
        rewards = B.as_dict(vr.get("rewards"))
        if "reward" in rewards:
            return rewards["reward"], "result.json verifier_result.rewards.reward"
        if len(rewards) == 1:
            k = next(iter(rewards))
            return rewards[k], f"result.json verifier_result.rewards.{k}"
    if evaluation:
        r = evaluation.get("reward")
        if isinstance(r, dict) and "reward" in r:
            return r["reward"], "evaluation.json reward.reward"
        if isinstance(r, (int, float)) and not isinstance(r, bool):
            return r, "evaluation.json reward"
    return None, ""


def transcript(steps: list, model: str) -> tuple:
    t = B.Transcript(model=model, lenient=True)
    per_step = False
    for k, s in enumerate(steps):
        if not isinstance(s, dict):
            raise ValueError(f"step {k} is not an object")
        src, ts = s.get("source"), str(s.get("timestamp") or "")
        text = B.text_of(s.get("message"))
        if src == "system":
            t.system(text)
        elif src == "user":
            t.user(text, ts=ts)
        elif src == "agent":
            calls = []
            for tc in s.get("tool_calls") or []:
                if not isinstance(tc, dict) or not isinstance(tc.get("function_name"), str):
                    raise ValueError(f"step {k}: a tool call has no function_name")
                calls.append((str(tc.get("tool_call_id") or ""), tc["function_name"], B.call_args(tc.get("arguments"))))
            u = _usage(s.get("metrics"))
            per_step = per_step or u is not None
            reasoning = s.get("reasoning_content") if isinstance(s.get("reasoning_content"), str) else ""
            t.assistant(text, calls, reasoning, usage=u, ts=ts)
            obs = B.as_dict(s.get("observation"))
            for r in obs.get("results") or []:
                if isinstance(r, dict):
                    cid = r.get("source_call_id")
                    if t.open and (not cid or cid in t.open):
                        t.result(B.text_of(r.get("content")), [cid] if cid else [], ts=ts, where=f"step {k}")
    t.finish()
    return t, per_step


def _seconds(a, b) -> Optional[float]:
    from traceharness.core.ledger import epoch_of
    x, y = epoch_of(a), epoch_of(b)
    return (y - x) if x is not None and y is not None and y >= x else None


def sessions(path: str, dataset_id: str, ref: str) -> Iterator[Session]:
    data = _load(path)
    here = os.path.dirname(os.path.abspath(path))
    result = _sidecar(here, "result.json")
    evaluation = _sidecar(here, "evaluation.json", levels=0)
    agent = B.as_dict(data.get("agent"))
    model = str(agent.get("model_name") or B.pick(evaluation or {}, "configuration.model") or "")
    t, per_step = transcript(data["steps"], model)
    fm = B.as_dict(data.get("final_metrics"))
    ar = B.as_dict((result or {}).get("agent_result"))
    totals = None
    if not per_step:
        totals = B.usage_totals({"input_tokens": fm.get("total_prompt_tokens"), "output_tokens": fm.get("total_completion_tokens"),
                                 "cache_read_input_tokens": fm.get("total_cached_tokens")}) or \
            B.usage_totals({"input_tokens": ar.get("n_input_tokens"), "output_tokens": ar.get("n_output_tokens"),
                            "cache_read_input_tokens": ar.get("n_cache_tokens")})
    cost = fm.get("total_cost_usd", ar.get("cost_usd"))
    raw, why = _reward(result, evaluation)
    passed, sc = B.verdict(raw)
    trial = str((result or {}).get("trial_name") or os.path.basename(os.path.dirname(here) if os.path.basename(here) == "agent" else here))
    task = str((result or {}).get("task_name") or "")
    if not task and "__" in trial:
        task = trial.rsplit("__", 1)[0]
    extra = {"trial_name": trial[:160], "schema_version": str(data.get("schema_version"))[:20]}
    if sc is not None:
        extra["reward"] = sc
    if t.unanswered:
        extra["calls_without_result"] = t.unanswered
    if fm:
        extra["final_metrics"] = {k: fm[k] for k in ("total_prompt_tokens", "total_completion_tokens", "total_cached_tokens",
                                                     "total_steps", "total_cost_usd") if k in fm}
    exc = (result or {}).get("exception_info")
    yield Session(source="huggingface", session_id=f"{data.get('session_id') or trial}@{ref}", path=f"{dataset_id}#{ref}",
                  model=model, agent=str(agent.get("name") or "atif"), agent_version=str(agent.get("version") or ""),
                  events=t.events, system_prompt=t.system_prompt, task_id_hint=task,
                  hidden_pass=passed, outcome_source=why if passed is not None else "",
                  exit_status=("error: " + str(B.as_dict(exc).get("exception_type") or "exception")) if exc else "",
                  usage_totals=totals,
                  cost_usd=cost if isinstance(cost, (int, float)) and not isinstance(cost, bool) else None,
                  wall_seconds=_seconds((result or {}).get("started_at"), (result or {}).get("finished_at")),
                  extra={"assistant_turns": t.assistant_turns, "expected_steps": t.expected_steps,
                         "per_step_usage": per_step},
                  run_extra=extra)


def missing(sess: Session) -> frozenset:
    gaps = set()
    if not sess.extra.get("per_step_usage") and not sess.usage_totals:
        gaps.add("usage")
    if sess.cost_usd is None:
        gaps.add("cost")
    if not any(e.ts for e in sess.events):
        gaps.add("timestamps")
    return frozenset(gaps)
