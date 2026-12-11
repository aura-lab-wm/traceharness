"""The browser-use run itself, in the agent's own Python (agentlab, browsergym): started by jobs.py, never imported by
the console. It needs nothing else of TraceHarness.

    python -m traceharness.browser.episodes --list
    python -m traceharness.browser.episodes --model M --label L --benchmark miniwob --tasks a,b --runs 3 \
        --temperature 1.0 --jobs 4 --root DIR          (the model's address in VLLM_API_URL)

Each task runs --runs times from the same start (--seed). AgentLab's GenericAgent, as AgentRewardBench ran it, reads
the page's accessibility tree and a screenshot each step. A finished episode is written under DIR/import in
AgentRewardBench's layout (cleaned/<benchmark>/<agent>/<experiment>/<task>.json and its screenshots) and said on
stdout as `@@TH {"episode": ...}`, which jobs.py reads.
"""
from __future__ import annotations

import argparse
import copy
import gzip
import json
import multiprocessing
import os
import pickle
import re
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

PREFIX = "@@TH "
#: what runs on this computer with nothing more to set up, and what needs a ServiceNow instance
OFFERED = {"miniwob": "MiniWoB++ (practice web pages)", "workarena_l1": "WorkArena L1 (ServiceNow)"}
CONTEXT, NEW_TOKENS = 32768, 2000


#: one writer at a time: the pool's workers and this process share the pipe, and a line longer than the pipe's
#: atomic size (512 bytes on macOS) would otherwise be cut by another's
_ONE_AT_A_TIME = None


def _share(lock) -> None:
    global _ONE_AT_A_TIME
    _ONE_AT_A_TIME = lock


def say(**kw) -> None:
    line = PREFIX + json.dumps(kw, ensure_ascii=False) + "\n"
    if _ONE_AT_A_TIME is None:
        sys.stdout.write(line)
        sys.stdout.flush()
        return
    with _ONE_AT_A_TIME:
        sys.stdout.write(line)
        sys.stdout.flush()


def _miniwob() -> None:
    folder = os.environ.get("TRACEHARNESS_MINIWOB_DIR")
    if folder and "MINIWOB_URL" not in os.environ:
        os.environ["MINIWOB_URL"] = Path(folder).resolve().as_uri() + "/"


def benchmarks() -> list[dict]:
    from browsergym.experiments.benchmark.configs import DEFAULT_BENCHMARKS
    out = []
    for bid, label in OFFERED.items():
        try:
            b = DEFAULT_BENCHMARKS[bid]()
        except Exception:                     # a benchmark whose package is not installed is not offered
            continue
        tasks = sorted({e.task_name for e in b.env_args_list})
        out.append({"id": bid, "label": label, "tasks": tasks, "max_steps": max(e.max_steps or 0 for e in b.env_args_list)})
    return out


def _ready(benchmark: str) -> str | None:
    """Why the benchmark cannot start here, or None."""
    if benchmark.startswith("miniwob") and not os.environ.get("MINIWOB_URL"):
        return ("MiniWoB++'s pages are not set: point TRACEHARNESS_MINIWOB_DIR at miniwob-plusplus/miniwob/html/miniwob "
                "and restart the console.")
    if benchmark.startswith("workarena"):
        try:
            from browsergym.workarena.instance import fetch_instances
            fetch_instances()
        except Exception:
            return ("WorkArena's ServiceNow instances are not open to this computer: open "
                    "https://huggingface.co/datasets/ServiceNow/WorkArena-Instances, click Agree, log in here "
                    "(hf auth login), and start again.")
    return None


def plan(a):
    """[(run, task, ExpArgs, folder)] for every episode still to do."""
    from agentlab.agents.generic_agent.agent_configs import FLAGS_GPT_4o
    from agentlab.agents.generic_agent.generic_agent import GenericAgentArgs
    from agentlab.llm.chat_api import SelfHostedModelArgs
    from browsergym.experiments.benchmark.configs import DEFAULT_BENCHMARKS
    from browsergym.experiments.loop import ExpArgs

    bench = DEFAULT_BENCHMARKS[a.benchmark]()
    by_task = {}
    for e in bench.env_args_list:
        by_task.setdefault(e.task_name, e)
    flags = copy.deepcopy(FLAGS_GPT_4o)
    flags.obs.use_screenshot = True
    flags.max_prompt_tokens = CONTEXT - NEW_TOKENS - 1000
    model = SelfHostedModelArgs(model_name=a.model, backend="vllm", temperature=a.temperature, max_new_tokens=NEW_TOKENS,
                                max_total_tokens=CONTEXT, max_input_tokens=CONTEXT - NEW_TOKENS, vision_support=True)
    agent = GenericAgentArgs(chat_model_args=model, flags=flags)
    agent.set_benchmark(bench, demo_mode=False)
    raw = Path(a.root) / "raw"
    todo = []
    for r in range(1, a.runs + 1):
        for name in a.tasks:
            folder = raw / f"run{r}" / name
            if earlier(a, r, name) is not None:
                continue
            # an episode a stopped run left half done starts over: its old steps must not mix with the new ones
            for old in (*folder.glob("step_*.pkl.gz"), *folder.glob("screenshot_step_*.png"), folder / "summary_info.json"):
                old.unlink(missing_ok=True)
            env = copy.deepcopy(by_task[name])
            env.task_seed = a.seed
            todo.append((r, name, ExpArgs(agent_args=copy.deepcopy(agent), env_args=env, exp_name=name,
                                          enable_debug=False, save_screenshot=True), folder))
    return todo


def _cleaned(a, run: int, task: str) -> Path:
    agent = f"GenericAgent-{a.label}"
    return Path(a.root) / "import" / "cleaned" / a.benchmark / agent / f"{agent}_on_{a.benchmark}_run{run}" / f"{task}.json"


def earlier(a, run: int, task: str) -> dict | None:
    """What an earlier start of this run recorded for the episode, read from the file it wrote for importing (plain
    JSON: nothing left in the folder is unpickled), or None when the episode is not finished."""
    try:
        info = json.loads(_cleaned(a, run, task).read_text()).get("summary_info")
    except (OSError, ValueError, AttributeError):
        return None
    if not isinstance(info, dict):
        return None
    return {"run": run, "task": task, "reward": info.get("cum_reward"), "steps": info.get("n_steps"),
            "error": info.get("err_msg"), "earlier": True}


def _page(url: str) -> str:
    """A MiniWoB page is a local file: keep its name, not this computer's folders."""
    m = re.search(r"/miniwob/html/miniwob/(.+)$", url or "")
    return f"miniwob/{m.group(1)}" if m else (url or "")


def write_episode(folder: Path, a, run: int) -> dict:
    """The finished episode in AgentRewardBench's layout under --root/import; what jobs.py is told about it."""
    info = json.loads((folder / "summary_info.json").read_text())
    task, agent = folder.name, f"GenericAgent-{a.label}"
    exp = f"{agent}_on_{a.benchmark}_run{run}"
    dest = Path(a.root) / "import"
    shots = dest / "screenshots" / a.benchmark / agent / exp / task
    shots.mkdir(parents=True, exist_ok=True)
    files = sorted(folder.glob("step_*.pkl.gz"), key=lambda p: int(re.search(r"step_(\d+)", p.name).group(1)))
    steps, goal = [], ""
    for f in files:
        # BrowserGym's own step files, written by this process a moment ago
        with gzip.open(f, "rb") as fh:
            s = pickle.load(fh)
        obs = s.obs or {}
        goal = goal or str(obs.get("goal") or "")
        png, rel = folder / f"screenshot_step_{s.step}.png", ""
        if png.is_file():
            shutil.copyfile(png, shots / png.name)
            rel = f"trajectories/screenshots/{a.benchmark}/{agent}/{exp}/{task}/{png.name}"
        think = getattr(s.agent_info, "think", None) if s.agent_info is not None else None
        steps.append({"num": s.step, "reasoning": think or "", "action": s.action, "screenshot_path": rel,
                      "url": _page(str(obs.get("url") or "")), "last_action_error": str(obs.get("last_action_error") or ""),
                      "stats": {k: v for k, v in (s.stats or {}).items() if isinstance(v, (int, float))}})
    versions = (folder / "package_versions.txt").read_text() if (folder / "package_versions.txt").is_file() else ""
    doc = {"benchmark": a.benchmark, "agent": agent, "model": a.label, "valid": not info.get("err_msg"), "experiment": exp,
           "goal": goal, "seed": a.seed,
           "model_args": {"model_name": a.model, "temperature": a.temperature, "max_total_tokens": CONTEXT,
                          "max_new_tokens": NEW_TOKENS, "vision_support": True},
           "flags": {"obs": {"use_ax_tree": True, "use_html": a.benchmark.startswith("miniwob"), "use_screenshot": True,
                             "use_som": False}},
           "summary_info": info, "package_version": versions, "steps": steps}
    out = _cleaned(a, run, task)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".json.part")          # whole or not there: a half-written file would read as finished
    tmp.write_text(json.dumps(doc))
    os.replace(tmp, out)
    return {"run": run, "task": task, "reward": info.get("cum_reward"), "steps": info.get("n_steps"),
            "error": info.get("err_msg")}


def _say_steps(r: int, name: str):
    """Have BrowserGym say each step as it saves it: the action just chosen, on the page of that step's screenshot.
    Returns what puts its own saving back."""
    from browsergym.experiments import loop
    saved = loop.StepInfo.save_step_info

    def save_and_say(self, exp_dir, *args, **kw):
        out = saved(self, exp_dir, *args, **kw)
        try:                                     # saying it is an extra: it never ends the episode
            obs, stats = self.obs or {}, self.stats or {}
            think = getattr(self.agent_info, "think", None) if self.agent_info is not None else None
            say(step={"run": r, "task": name, "n": self.step, "action": self.action, "think": (think or "")[:800],
                      "url": _page(str(obs.get("url") or ""))[:300], "error": str(obs.get("last_action_error") or "")[:400],
                      "input_tokens": stats.get("input_tokens"), "output_tokens": stats.get("output_tokens")})
        except Exception:
            pass
        return out

    loop.StepInfo.save_step_info = save_and_say
    return lambda: setattr(loop.StepInfo, "save_step_info", saved)


def one(job, a):
    r, name, exp, folder = job
    exp.exp_dir = folder          # BrowserGym names its own folder otherwise; this one says the run and the task
    exp.make_id()
    folder.mkdir(parents=True, exist_ok=True)
    with open(folder / "exp_args.pkl", "wb") as f:
        pickle.dump(exp, f)
    say(start={"run": r, "task": name})
    restore = _say_steps(r, name)
    try:
        exp.run()
    finally:
        restore()
    return write_episode(folder, a, r)


def parse(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--list", action="store_true", help="say the benchmarks offered here and their tasks")
    p.add_argument("--model", help="the name the server knows the model by")
    p.add_argument("--label", help="the model's name in the recordings")
    p.add_argument("--benchmark", choices=sorted(OFFERED))
    p.add_argument("--tasks", help="comma-separated task names")
    p.add_argument("--runs", type=int, default=3)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--temperature", type=float, default=1.0)
    p.add_argument("--jobs", type=int, default=4, help="episodes at once (match the server's parallel slots)")
    p.add_argument("--root", help="where episodes are written")
    a = p.parse_args(argv)
    if not a.list and not all((a.model, a.label, a.benchmark, a.tasks, a.root)):
        p.error("--model, --label, --benchmark, --tasks and --root are needed for a run")
    if a.tasks:
        a.tasks = [t for t in a.tasks.split(",") if t]
    return a


def main(argv=None) -> int:
    a = parse(argv)
    _miniwob()
    if a.list:
        say(benchmarks=benchmarks())
        return 0
    os.environ.setdefault("VLLM_API_KEY", "none")
    why = _ready(a.benchmark) or (None if os.environ.get("VLLM_API_URL") else "No model address (VLLM_API_URL).")
    if why:
        say(fatal=why)
        return 2
    todo = plan(a)
    say(plan={"total": len(a.tasks) * a.runs, "to_do": len(todo)})
    # episodes an earlier start of this run finished are counted, not run again
    left = {(r, name) for r, name, _exp, _folder in todo}
    for r in range(1, a.runs + 1):
        for name in a.tasks:
            if (r, name) not in left:
                say(start={"run": r, "task": name})
                say(episode=earlier(a, r, name))
    lock = multiprocessing.get_context().Lock()
    _share(lock)
    with ProcessPoolExecutor(max_workers=a.jobs, initializer=_share, initargs=(lock,)) as pool:
        futures = {pool.submit(one, j, a): j for j in todo}
        for fut in as_completed(futures):
            r, name = futures[fut][0], futures[fut][1]
            try:
                say(episode=fut.result())
            except Exception as e:            # one episode that breaks is said by name; the others go on
                say(episode={"run": r, "task": name, "reward": None, "steps": None, "error": f"{type(e).__name__}: {e}"[:400]})
    return 0


if __name__ == "__main__":
    sys.exit(main())
