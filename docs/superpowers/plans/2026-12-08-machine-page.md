# A machine's page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One page per machine (`machine:here`, `machine:<ssh host>`) that shows its GPUs and jobs, stops your own job or uses the model it serves, lists the models that fit per field, serves a pick, picks a harness, starts runs and shows each task's recording as it is written.

**Architecture:** A new backend module `traceharness/remote/machine.py` probes a machine (one Python script, run over the user's ssh or locally for `here`), stops a job, and opens a plain forward for Use it. `traceharness/remote/fit.py` runs a pinned llmfit on the machine. Serving reuses `serve.Served` (Ollama, machines over ssh) and adds `serve.LocalServed` (llama.cpp, this computer). The page is a new rig view `machine` whose run panel posts the same `/api/jobs` as Run a model, with the harness inline from the blocks catalog, and follows the runs through `/api/live` and the run stream.

**Tech Stack:** Python 3.10+ (FastAPI, unittest), React + Vite (vitest, Testing Library), ssh, llmfit v1.1.22, Ollama, llama.cpp.

**Spec:** `docs/superpowers/specs/2026-12-08-machine-page-design.md`

## Global Constraints

- Every remote action goes over the user's own SSH; the machine name is checked against the SSH config before any call (`api._host`). `here` is this computer and is never looked up in the SSH config; a Host literally named `here` cannot be opened as a machine page (the route answers 400 with a sentence).
- Stop re-checks the process at the moment of the kill: same owner, same start time and command as shown, else it refuses with a sentence. SIGTERM, then SIGKILL after 10 s.
- llmfit pinned to v1.1.22. SHA-256 kept in code per platform (below); downloaded over HTTPS from the release; kept at `~/.traceharness-remote/tools/llmfit-v1.1.22/llmfit` (0700) on that machine, or used from PATH when `llmfit --version` prints `llmfit 1.1.22`. Output read by field name; a missing field is a plain error.
  - `aarch64-apple-darwin` c52127f8373a86549a299dde2c1a48a132c77eb90abfe9ab09ebefaa161b433c
  - `x86_64-unknown-linux-musl` c92cafcf4edf214642ea141111e16091cf3c160767f16ea6bbb6d3772f709483
  - `aarch64-unknown-linux-musl` 68d8714586a9a48b254630a83e2eb7cbcc6d63b32cb11769f2d54e8917325af5
- llmfit call: `llmfit --json --codes recommend -n 300 --max-context 32768 --force-runtime llamacpp --no-dashboard --memory <GB>G` plus the field filter: Coding `--use-case coding --capability tool_use`; Browser use and Computer use `--capability vision,tool_use`. Only picks with an `ollama_name` or a `gguf_sources[0].repo` are offered (others cannot be served).
- A served model starts with a 32,768-token context and one request at a time (Ollama: `OLLAMA_CONTEXT_LENGTH=32768`, `OLLAMA_NUM_PARALLEL=1`; llama.cpp: `-c 32768 --parallel 1 --jinja`).
- A model is offered for runs only after one tool-call test succeeds.
- Start posts `parallel: 1`; output name suggested `<model>-<yyyymmdd>` through the existing `cleanOut`.
- Jobs of other users show as "another user's job": no user name, no command, no control.
- Public repo: no real machine names, user names or lab paths in code, tests, docs or commits; tests use `rocco`, `gpu1`, `gpu13` and neutral model names (`acme/coder-7b`).
- llmfit is MIT: credited in README's credits and docs/REMOTE.md.
- Console design rules: left sidebar shell, `PageHeader`, existing tokens, 32px controls, `fmt.rate` for percents, no font on `th` rules.

## Rulings (where the code differs from the design)

1. One served endpoint per machine at a time (the registry and `serve.serve` already work that way). Serving or Use it on a machine that already serves says "Stop the model served on <machine> first." Cost if wrong: two GPUs of one machine cannot serve at once.
2. Harness list = blocks catalog (`/api/blocks/catalog`), shown as distinct loops: Claude Code, OpenHands, SWE-agent, Aider, and one entry "Codex · agy · Qwen Code · Cursor · Cline" (`same_loop_as`). Runs get it as `harness_inline`. The preset is already recorded in the harness `notes` ("started from <preset>") in each run's ledger; no new field.
3. Edit = a dialog with the preset's blocks as JSON, checked by `POST /api/blocks/compile`; Import = a JSON file or an https link on huggingface.co / raw.githubusercontent.com / github.com (fetched by the backend, 256 KB cap). Edited and imported copies are kept in localStorage `rig.machine.harnesses` (at most 12) and listed as "Your copies".
4. Live rows read `/api/live?recent=86400` filtered to the job's `out`, plus `job.results`; the running row shows its steps through `useLiveRun`.
5. Browser use and Computer use tabs list the models that fit (vision + tool use) and the harness line; their Start is disabled with the reason ("Browser use runs need a browser task suite here: next project." / "Computer use needs a desktop to run in: later project.").
6. The badge: "Serve a model on a machine…" and ServeDialog go; the menu gets "This computer's page", one "<machine>'s page" per remembered machine, and "Another machine's page…". No new request before the tab is used (`knownMachines()` is localStorage).

## Review Focus

1. Every GPU full (no free memory anywhere): the page says nothing fits right now, still offers Use it / Stop on your own jobs, and Start is disabled with that reason. Test in Task 8.
2. The machine cannot download llmfit (no internet, wrong hash): the GPU section still shows; the model list shows the sentence. Test in Task 3.
3. A job ends or its PID is reused between listing and Stop: Stop refuses with "That job has already ended or changed; refresh the page." Test in Task 2.
4. A served model that refuses tools: listed with "cannot call tools", not offered for runs. Test in Task 4.
5. The ssh connection drops while runs go on: the served model is unregistered, new runs fail with the updated sentence (no reference to the removed dialog), and the page shows "dropped" with Serve again. Test in Task 4.

---

### Task 1: Machine probe (GPUs, chip, jobs)

**Files:**
- Create: `traceharness/remote/machine.py`
- Modify: `traceharness/remote/api.py` (route)
- Test: `tests_agentlab/test_remote_machine.py`

**Interfaces:**
- Produces: `MACHINE_PROBE: str` (a script run as `python3 -c MACHINE_PROBE`), `parse_machine(text: str) -> dict`, `status(host: str, *, ssh: str = "ssh") -> dict` (host `"here"` runs the script locally with `sys.executable`), route `POST /api/remote/machine {host}` → `status()`.
- Shape: `{host, kind: "nvidia"|"apple"|"cpu", gpus: [{index, uuid, name, total_mib, used_mib, free_mib, util, jobs: [{pid, mine, mib, seconds, started, cmd|None, server|None}]}], apple: {chip, total_mib, free_mib}|None, cpu: {cores, ram_mib}, engines: {ollama: bool, llama_server: bool}, error?}`. `server` = `{engine: "llama.cpp"|"vllm"|"ollama", port}` for your own job whose command is one of those servers (port from `--port N`, else `OLLAMA_HOST` from `/proc/<pid>/environ`, else the engine default 8080 / 8000 / 11434). `cmd` (first 120 chars) and `started` (the process start time as /proc stat ticks, or `ps -o lstart` on macOS) only for `mine`.

- [ ] **Step 1: Failing tests** — `ProbeTest.test_two_gpus_with_one_job_of_mine_and_one_of_another_user` (fake `nvidia-smi` that answers `--query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu` and `--query-compute-apps=gpu_uuid,pid,used_memory`; one pid is the test's own `sleep` child started as `llama-server --port 8123` via a symlinked stub, one is pid 1): asserts `kind == "nvidia"`, job of mine has `server == {"engine": "llama.cpp", "port": 8123}` and a `cmd`, the other has `mine False`, `cmd None`, no user name anywhere in the JSON. `test_no_nvidia_smi_on_a_mac_reports_the_chip` (PATH without nvidia-smi, `sysctl`/`vm_stat` stubs) → `kind == "apple"`, `apple.total_mib`. `test_no_gpu_reports_cpu_and_ram`. `ParseTest.test_a_login_banner_before_the_json_is_skipped`. `RouteTest.test_here_needs_no_ssh_config` and `test_an_unknown_host_is_refused` (TestClient, `_hosts` patched).
- [ ] **Step 2: Run** `python -m unittest tests_agentlab.test_remote_machine -v` — FAIL (no module).
- [ ] **Step 3: Implement** `machine.py`: the script uses only the standard library; owner from `os.stat("/proc/<pid>").st_uid == os.getuid()` on Linux, `ps -o uid=` on macOS; `parse_machine` takes the last line starting with `{`.
- [ ] **Step 4: Run** the test file — PASS; then `python -m unittest tests_agentlab.test_remote_models tests_agentlab.test_remote_api` — PASS.
- [ ] **Step 5: Commit** `feat: probe a machine's GPUs, chip and jobs`

### Task 2: Stop your own job

**Files:** Modify `traceharness/remote/machine.py`, `traceharness/remote/api.py`; Test `tests_agentlab/test_remote_machine.py`

**Interfaces:**
- Produces: `STOP_SCRIPT: str`, `stop_job(host: str, pid: int, started: str, cmd: str, *, ssh="ssh") -> dict` → `{stopped: True}` or `{error: sentence}`; route `POST /api/remote/machine/stop {host, pid, started, cmd}`.

- [ ] **Step 1: Failing tests** — `StopTest.test_it_stops_my_job_with_term_then_kill` (a child that ignores SIGTERM is gone within 15 s), `test_a_job_that_changed_is_refused` (`started` from another process → error "That job has already ended or changed; refresh the page."), `test_another_users_job_is_refused` (pid 1 → error, nothing sent).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the script: re-read owner, start time and command; refuse on any difference; SIGTERM, poll 10 s, SIGKILL.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat: stop your own job on a machine`

### Task 3: Models that fit (llmfit)

**Files:** Create `traceharness/remote/fit.py`; Modify `traceharness/remote/api.py`; Test `tests_agentlab/test_remote_fit.py`, fixture `tests_agentlab/fixtures/llmfit_recommend.json` (neutral model names, the real field set)

**Interfaces:**
- Produces: `LLMFIT = {"version": "1.1.22", "sha256": {...three above...}}`, `FIELDS = {"coding": [...], "browser": [...], "computer": [...]}` (the flag lists), `FIT_SCRIPT: str` (finds or installs llmfit under `~/.traceharness-remote/tools/llmfit-v1.1.22/`, verifies the hash, runs it with the args it is given, prints its JSON), `parse_picks(text: str, free_gb: float) -> list[dict]` → `[{name, provider, params, quant, need_gb, fit, tps, ollama|None, gguf|None, installed, now: bool}]` (`now` = `need_gb <= free_gb`), `picks(host, field, gpu_free_gb, mine_gb, *, ssh="ssh") -> dict` → `{picks, free_gb, error?}` (llmfit gets `--memory <free+mine>`), route `POST /api/remote/machine/picks {host, field, free_gb, mine_gb}`.

- [ ] **Step 1: Failing tests** — `ParseTest.test_only_servable_picks_are_kept`, `test_a_pick_that_needs_your_job_stopped_is_marked_not_now`, `test_a_missing_field_is_a_plain_error` ("llmfit's output changed: no memory_required_gb"). `InstallTest.test_a_wrong_hash_is_refused_and_nothing_is_kept` (script run locally with a `file://` tarball whose hash is not in the table → error, tool folder absent), `test_the_same_version_on_path_is_used`. `RouteTest.test_unknown_field_is_400`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement**; the script takes the release URL base as an argument so tests can pass `file://`.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat: models that fit a machine, from a pinned llmfit`

### Task 4: Serve a pick (Ollama over ssh) with the tool check

**Files:** Modify `traceharness/remote/models.py` (WATCH env), `traceharness/remote/serve.py` (tool check after a pull; refuse a second endpoint), `traceharness/backend/app.py` (`_NOT_SERVED` wording), `tests_agentlab/fixtures/fake_ollama.py` (a model named `*notools*` answers 400 "does not support tools"); Test `tests_agentlab/test_remote_serve.py`

**Interfaces:**
- Consumes: Task 3 pick `ollama` or `gguf` + `quant` → the pull name `ollama` or `hf.co/<gguf>:<quant>`.
- Produces: `tool_check(base_url: str, model: str) -> str | None` (None = can call tools); each pull entry gains `tools: "ok" | <sentence>`; `Served.models` entries gain `tools`; only `tools == "ok"` names are registered for runs. `_NOT_SERVED` = "That model is no longer served: open the machine's page and serve it again."

- [ ] **Step 1: Failing tests** — `test_ollama_starts_with_a_32k_context_and_one_request` (`started.json` env), `test_a_model_that_cannot_call_tools_is_not_offered`, `test_a_dropped_connection_takes_the_model_away_and_says_so` (existing drop test extended to `_NOT_SERVED` text), `test_a_second_endpoint_on_one_machine_is_refused`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `test_remote_serve test_remote_models` — PASS.
- [ ] **Step 5: Commit** `feat: serve a pick with a 32k context and check it can call tools`

### Task 5: Use it (a model your job already serves)

**Files:** Modify `traceharness/remote/machine.py`, `traceharness/remote/api.py`; Test `tests_agentlab/test_remote_machine.py`

**Interfaces:**
- Produces: `class Forward(connect.Tunnel)` (ssh `-L 127.0.0.1:<local>:127.0.0.1:<port>` running a remote `python3 -c` that reads stdin until it closes), `use(host, pid, port) -> dict` (`{id, host, url, models, state, error}`; reads `/v1/models`, runs `tool_check`, registers `host` with the names that pass), `forwards()`, `stop_forward(id)`; routes `POST /api/remote/machine/use {host, pid, port}`, `POST /api/remote/machine/unuse {id}`. For `here`: no tunnel, the local port is used as is.

- [ ] **Step 1: Failing tests** — `UseTest.test_use_registers_the_served_model_without_stopping_anything` (fake_ssh + fake_ollama on a port, `models.served_ids()` == `["rocco/acme-coder"]`, the server process still alive after `stop_forward`), `test_a_server_that_refuses_tools_is_not_registered`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat: use a model a job of yours already serves`

### Task 6: This computer (llama.cpp)

**Files:** Modify `traceharness/remote/serve.py` (`LocalServed`), `traceharness/remote/api.py` (`/serve` with `host: "here"`); Test `tests_agentlab/test_remote_serve.py` (a fake `llama-server` that serves `/v1/models` and `/v1/chat/completions` and records its args)

**Interfaces:**
- Produces: `class LocalServed` with the same `as_dict()` shape as `Served` (`gpu` = `{"index": 0, "name": <chip>}`), started by `serve.serve("here", 0, pick=...)`: `llama-server -hf <gguf>:<quant> --jinja -c 32768 --parallel 1 --host 127.0.0.1 --port <free>`; registered as `here/<gguf>:<quant>` after the tool check; stopped by `serve.stop_all` at shutdown. A pick with only an Ollama name is not offered on `here` ("needs a GGUF file for llama.cpp").

- [ ] **Step 1: Failing tests** — `test_this_computer_serves_a_gguf_pick_with_llama_cpp` (args contain `--jinja`, `-c 32768`, `--parallel 1`), `test_stop_all_ends_llama_server`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat: serve a pick on this computer with llama.cpp`

### Task 7: Harness: the catalog, Edit and Import

**Files:** Modify `traceharness/backend/blocks_api.py` (`POST /api/blocks/fetch {url}`); Create `traceharness/frontend/src/rig/machine/harness.js` (copies storage), `traceharness/frontend/src/rig/machine/HarnessPick.jsx`; Test `tests_agentlab/test_blocks_fetch.py`, `traceharness/frontend/src/rig/machine/harness.test.js`, `.../machine/machine.dom.test.jsx` (harness part)

**Interfaces:**
- Produces: `fetch_url(url) -> dict` (https only; hosts huggingface.co, raw.githubusercontent.com, github.com (`/blob/` rewritten to raw); 256 KB; JSON object with `blocks` or a list of blocks), `loadCopies() / saveCopy(name, blocks) -> copies` (key `rig.machine.harnesses`, at most 12, newest first), `HarnessPick({value, onChange})` → `value = {label, blocks, preset_id, harness_id, harness}` (from `/api/blocks/compile`).
- [ ] **Step 1: Failing tests** — backend: other hosts and http refused, over-size refused; JS: the 13th copy drops the oldest; DOM: the list shows 5 loops with "Codex · agy · Qwen Code · Cursor · Cline" as one entry, Edit with bad JSON shows compile errors, Import from a file adds a copy.
- [ ] **Step 2: Run** `npx vitest run src/rig/machine` and the Python test — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat: harness picker with edit and import for a machine's runs`

### Task 8: The machine page (view, GPUs, jobs, picks, serve)

**Files:** Create `traceharness/frontend/src/rig/views/machine.jsx` (view registration), `traceharness/frontend/src/rig/machine/MachinePage.jsx`, `Gpus.jsx`, `Picks.jsx`, `machine.css`, `machineApi.js`; Modify `registry.js`, `navTree.js` (`'machine'` in the `new` section's kinds; `NEW_MENU` entry `{label: 'Run on a machine', spec: makeSpec('machine','here'), el: 'nav-new-machine'}`; alias "Serve a model on a machine"), `remote/MachineBadge.jsx` (Ruling 6), the all-kinds tests (`old-links.dom.test.jsx`, `modes.parity.test.jsx`, `navTree.test.js`); Delete `remote/ServeDialog.jsx` and its tests; Test `machine/machine.dom.test.jsx`

**Interfaces:**
- Consumes: routes of Tasks 1–6 through `machineApi.js` (`machineStatus(host)`, `stopJob(host, job)`, `machinePicks(host, field, free_gb, mine_gb)`, `useModel(host, pid, port)`, plus `remoteApi.serveModel/pullModel/servedStatus/stopServed`).
- Produces: `views.machine = {tag: 'Machine', title: (args) => args[0] === 'here' ? 'This computer' : args[0], render}`; `MachinePage({host})`.
- Layout: PageHeader (machine name, "over SSH" / "this computer", Refresh) · machine switcher (This computer, remembered machines, Another machine…) · GPUs (one row per GPU: name, used of total, `fmt.rate` busy; jobs under it: yours with Stop (ConfirmAction naming command and memory) and Use it when `server`; others "another user's job") · field Tabs (Coding, Browser use, Computer use) · Models that fit for the chosen GPU (radio per GPU with free memory), each pick: name, params, quant, memory needed, "fits now" / "fits if you stop your job", speed "≈ N tok/s (estimate)", Serve · "Another model…" under the picks (an Ollama name or `hf.co/<repo>:<quant>`, checked with `serve.model_name_ok`, size from `/remote/served/size`) · served state with pull progress and the tool check result. A GPU at 80% busy or more gets "busy: other work may slow your runs". A machine with neither engine says "Install Ollama on <machine> (or llama.cpp's llama-server on this computer) to serve a model" and offers only Use it.
- [ ] **Step 1: Failing tests** — DOM with `renderRig('#/rig/machine:rocco', {fetchImpl})`: GPUs and jobs render; Stop confirms and posts `/remote/machine/stop`; both GPUs full → "Nothing fits on rocco right now" and no Serve; picks list per tab; Serve posts `/remote/serve` then `/remote/served/pull`; badge shows "rocco's page" from `knownMachines()` without any request before use; `machine:here` in export mode shows `Unavailable`.
- [ ] **Step 2: Run** `npx vitest run src/rig` — FAIL. **Step 3: Implement.** **Step 4: Run** `npx vitest run` and `npm run lint` — PASS.
- [ ] **Step 5: Commit** `feat: a page per machine with its GPUs, jobs and the models that fit`

### Task 9: Start and the live recordings

**Files:** Create `traceharness/frontend/src/rig/machine/RunPanel.jsx`, `LiveRows.jsx`; Modify `MachinePage.jsx`, `src/api.js` (nothing if `useLiveRun` fits); Test `machine/machine.dom.test.jsx`

**Interfaces:**
- Consumes: Task 7 `HarnessPick` value, the served model id `<host>/<name>`, `useOverview().tasks`, `/api/live`, `useLiveRun(dir, runId)`.
- Produces: `RunPanel({host, model, harness, field})` posting `{out, models: [model], harnesses: [harness.harness_id], harness_inline: {[harness.harness_id]: harness.harness}, tasks, repeats, parallel: 1}`; `LiveRows({job})` one row per task × repeat: queued / running (live steps: tool name and short text, newest last) / done (pass or fail, steps, tokens, opens `run:<out>:<run_id>`) / failed; "Name the workspace" once a run lands (`onUse(job.out)` as Run a model does).
- [ ] **Step 1: Failing tests** — Start posts that exact body with `parallel: 1` and the suggested out `acme-coder-7b-20261208`; rows go queued → running (live spans from a stubbed EventSource) → done; Start disabled with the reason when no model is served or the field is not Coding.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npx vitest run`, `npm run lint` — PASS.
- [ ] **Step 5: Commit** `feat: start runs on a machine and watch each task's recording`

### Task 10: Docs, credits, build, end-to-end check

**Files:** `docs/REMOTE.md` (the machine page replaces Serve a model; llmfit credited), `README.md` credits, `traceharness/frontend/dist` (rebuild)

- [ ] **Step 1:** Update the docs; run the full suites: `python -m unittest discover -s tests_agentlab`, `npx vitest run`, `npm run lint`, `npx vite build` — all PASS (`test_dist_current` included).
- [ ] **Step 2:** On the 8805 console (restarted on this branch): open `machine:here` and the remembered SSH machine in a real browser at 1440 and 1024 wide, every tab and dialog; Use it / Serve on a real GPU only when one has room (no paid runs; mock runs for Start when no model can be served).
- [ ] **Step 3: Commit** `docs: the machine page` and `Rebuild the console`
