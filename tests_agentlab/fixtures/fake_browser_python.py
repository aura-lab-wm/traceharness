"""Stands in for the agent's own Python in tests_agentlab/test_browser_runs.py: called as
`<this> -m traceharness.browser.episodes ARGS`, it answers --list, or runs every task --runs times by writing what
episodes.py writes (AgentRewardBench files with one screenshot) and reporting each episode on stdout.
"""
import argparse
import json
import os
import sys
import time

PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000"
                    "00030101001852dd8d0000000049454e44ae426082")
TASKS = {"miniwob": ["miniwob.click-button", "miniwob.enter-text", "miniwob.slow", "miniwob.crash"],
         "workarena_l1": ["workarena.servicenow.all-menu"]}


def say(**kw):
    print("@@TH " + json.dumps(kw), flush=True)


def main(argv):
    p = argparse.ArgumentParser()
    p.add_argument("-m")
    p.add_argument("--list", action="store_true")
    for a in ("--model", "--label", "--benchmark", "--tasks", "--runs", "--seed", "--temperature", "--jobs", "--root"):
        p.add_argument(a)
    a = p.parse_args(argv)
    if a.list:
        say(benchmarks=[{"id": k, "label": k, "tasks": v, "max_steps": 10} for k, v in TASKS.items()])
        return 0
    os.makedirs(a.root, exist_ok=True)
    with open(os.path.join(a.root, "asked.json"), "w") as f:
        json.dump({"VLLM_API_URL": os.environ.get("VLLM_API_URL"), "model": a.model, "runs": a.runs,
                   "temperature": a.temperature, "pid": os.getpid(), "tasks": a.tasks}, f)
    # what a real child also prints, and what a broken one might: none of it may end the run or be believed
    print("2026-01-01 12:00:00,000 - 1 - browsergym - INFO - a log line", flush=True)
    sys.stdout.flush()
    sys.stdout.buffer.write(b"bytes that are not UTF-8: \xff\xfe\n")
    sys.stdout.buffer.flush()
    for junk in ("@@TH 5", "@@TH [1]", "@@TH {not json", '@@TH {"plan": "x"}', '@@TH {"step": 3}',
                 '@@TH {"start": {"run": 1, "task": "../../elsewhere"}}',
                 '@@TH {"episode": {"run": 1, "task": "../../elsewhere", "reward": "a", "steps": "abc"}}',
                 '@@TH {"episode": {"run": 99, "task": "miniwob.click-button", "reward": 1.0, "steps": 1}}'):
        print(junk, flush=True)
    if a.benchmark == "workarena_l1":
        say(fatal="WorkArena's instances are not open to this account: Agree on its Hugging Face page, then log in.")
        return 2
    tasks = a.tasks.split(",")
    say(plan={"total": len(tasks) * int(a.runs)})
    agent = f"GenericAgent-{a.label}"
    for r in range(1, int(a.runs) + 1):
        for i, t in enumerate(tasks):
            raw = os.path.join(a.root, "raw", f"run{r}", t)
            os.makedirs(raw, exist_ok=True)
            say(start={"run": r, "task": t})
            with open(os.path.join(raw, "screenshot_step_0.png"), "wb") as f:
                f.write(PNG)
            say(step={"run": r, "task": t, "n": 0, "action": "click('5')", "think": "click it", "url": "miniwob/x.html",
                      "error": "", "input_tokens": 1200, "output_tokens": 30})
            if t == "miniwob.slow":
                time.sleep(60)
            if t == "miniwob.crash":
                raise RuntimeError("the browser could not start")
            exp = f"{agent}_on_{a.benchmark}_run{r}"
            shots = os.path.join(a.root, "import", "screenshots", a.benchmark, agent, exp, t)
            os.makedirs(shots, exist_ok=True)
            with open(os.path.join(shots, "screenshot_step_0.png"), "wb") as f:
                f.write(PNG)
            reward = 1.0 if i == 0 else 0.0
            doc = {"benchmark": a.benchmark, "agent": agent, "model": a.label, "valid": True, "experiment": exp,
                   "goal": f"do {t}", "seed": 0, "model_args": {"model_name": a.model, "temperature": float(a.temperature)},
                   "flags": {"obs": {"use_screenshot": True}},
                   "summary_info": {"cum_reward": reward, "n_steps": 1, "terminated": True, "truncated": False},
                   "steps": [{"num": 0, "reasoning": "click it", "action": "click('5')",
                              "screenshot_path": f"trajectories/screenshots/{a.benchmark}/{agent}/{exp}/{t}/screenshot_step_0.png",
                              "url": "miniwob/x.html", "last_action_error": "",
                              "stats": {"input_tokens": 1200, "output_tokens": 30}},
                             {"num": 1, "action": None, "url": "miniwob/x.html", "last_action_error": "", "stats": {}}]}
            out = os.path.join(a.root, "import", "cleaned", a.benchmark, agent, exp, f"{t}.json")
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with open(out, "w") as f:
                json.dump(doc, f)
            say(episode={"run": r, "task": t, "reward": reward, "steps": 1, "error": None})
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
