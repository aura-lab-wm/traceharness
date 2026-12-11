# Browser-use runs from a machine's page

A machine's page (New workspace › Run on a machine) serves a model on that machine's GPU. Its **Browser use** tab
runs web tasks against that model and records every step: the screenshot, the action, the reasoning and the tokens.
Each finished episode lands in the dataset you name while the run goes on.

- **Agent:** AgentLab's GenericAgent, the agent behind AgentRewardBench. Each step it reads the page's
  accessibility tree and a screenshot, so the model must read pictures.
- **Tasks:** BrowserGym benchmarks. MiniWoB++ (125 small practice pages, each graded by its own script) needs
  nothing else. WorkArena L1 (33 kinds of ServiceNow task) needs access to its instance list (below).
- **Repeats:** each task runs several times from the same start, so a task that passes in one run and fails in
  another shows up as such.
- **Where things run:** the browser and the agent on this computer; only the model on the machine.

## Set up once

The agent needs its own Python, apart from TraceHarness's:

```sh
uv venv --python 3.12 ~/browser-agent
uv pip install --python ~/browser-agent/bin/python agentlab==0.4.2 browsergym-miniwob==0.14.3 browsergym-workarena==0.5.3
~/browser-agent/bin/python -m playwright install chromium
git clone https://github.com/Farama-Foundation/miniwob-plusplus.git ~/miniwob-plusplus
git -C ~/miniwob-plusplus checkout 7fd85d71a4b60325c6585396ec4f48377d049838
```

Then start the console with both set:

```sh
TRACEHARNESS_BROWSER_PYTHON=~/browser-agent/bin/python \
TRACEHARNESS_MINIWOB_DIR=~/miniwob-plusplus/miniwob/html/miniwob \
python -m traceharness
```

For WorkArena: open https://huggingface.co/datasets/ServiceNow/WorkArena-Instances, click Agree, and log in to
Hugging Face on this computer (`hf auth login`), or set `SNOW_INSTANCE_POOL` to a copy of its instance list.

## Run

1. On the machine's page, **Serve** a model that reads pictures, or **Use it** on a model a job of yours serves.
2. Open the **Browser use** tab: pick the benchmark, the tasks, the runs per task and the temperature.
3. **Start.** The progress line counts episodes and passes; **Open the dataset** shows them, steps and screenshots.

**At once** should match the server's parallel slots. A model served from the page takes one request at a time.

## Limits

- MiniWoB++ pages are practice pages, not real websites.
- The server reports cached input tokens, but AgentLab keeps only input and output tokens.
- At temperature 0.1 the runs of a task are nearly identical; at 1.0 they differ.
