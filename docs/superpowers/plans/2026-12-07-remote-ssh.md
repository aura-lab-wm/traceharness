# Work on another machine over SSH — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the console to a lab machine over SSH and work with the datasets in one folder there as if they were local.

**Architecture:** The local console starts TraceHarness itself on the remote machine (a venv inside the chosen folder),
listening on a Unix socket, through one `ssh -L` process that also forwards a local port to that socket. The remote copy
runs in *remote mode*: reads, imports and workspaces only. The browser tab moves to the forwarded port and comes back on
Disconnect.

**Tech Stack:** Python 3.10+ (FastAPI, uvicorn `uds=`, subprocess + OpenSSH client), React (Vite), unittest, vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-remote-ssh-design.md`

## Global Constraints

- Host names: `^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$` and an alias or a `Host` pattern of `~/.ssh/config`.
- Every ssh call: an argument list, `-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15`; every remote path
  through `shlex.quote`.
- Remote files only under `~/.traceharness-remote/` (helper, in the user's home there) and `<folder>/data/` (lab); socket dir mode 0700.
- Off in remote mode, reason `remote_off`: run.local, run.container, run.native, run.experiments, judge.run, capture.local,
  settings.server_key, assistant.model, harness.save. Message: "{what} is off on another machine: there TraceHarness reads
  and adds datasets."
- `/api/environment` stays free of paths and host names; the remote label, folder and back URL come from
  `GET /api/remote/here`.
- Local end of the tunnel: `127.0.0.1`, first free port from 8810.
- No API key, token or password crosses to the remote machine.
- Comments terse and lower case; commit messages plain (`clean-push`).

## Review Focus

1. A folder path with spaces or quotes (`~/my lab`, `/scratch/a'b`) must work, not break the remote command.
2. A host that needs a password or an unknown host key must fail fast with a sentence saying to connect once in a terminal
   (BatchMode), never hang the console.
3. The ssh process dying mid-session (laptop sleeps, Wi-Fi drops) must leave no helper running on the remote machine.
4. A second Connect to the same host and folder must reuse the running connection, not start a second helper.
5. Remote Python older than 3.10, or no write permission on the folder, must be reported by Check before anything is copied.

---

### Task 1: The `remote_off` reason

**Files:**
- Modify: `traceharness/shared/contract.py` (REASONS, MESSAGES, add `REMOTE_OFF`)
- Regenerate: `traceharness/shared/shared-sources.json`, `traceharness/frontend/src/shared/shared-sources.json`
  (`python -m traceharness.shared.generate`)
- Modify: `traceharness/frontend/src/environment.js` (`applyRuntime`)
- Test: `tests_agentlab/test_environment_api.py`, `traceharness/frontend/src/environment.test.js`

**Interfaces:**
- Produces: `contract.REMOTE_OFF: tuple[str, ...]` (the nine ids above, in CAPABILITIES order); reason string
  `"remote_off"`; JS `applyRuntime(answer)` also applies `remote_off` to any capability.

- [ ] **Step 1: Failing tests.** Python: `environment("local", {c: "remote_off" for c in REMOTE_OFF})` gives
  `available False, reason "remote_off"` for each of the nine and `ok` for `data.read`, `data.import`; `MESSAGES["remote_off"]`
  equals the Global Constraints sentence. JS: `applyRuntime({capabilities: {'capture.local': {reason: 'remote_off'}}})`
  makes `can('capture.local')` false with reason `remote_off`; an unknown reason is still ignored.
- [ ] **Step 2:** Run `python -m unittest tests_agentlab.test_environment_api` and `npx vitest run src/environment.test.js`;
  both FAIL.
- [ ] **Step 3:** Add the reason, message and tuple; regenerate both bundles; in `applyRuntime` accept `remote_off` for any
  capability whose table value is `ok`, runner reasons as now.
- [ ] **Step 4:** Both runs PASS; `python -m traceharness.shared.generate --check` exits 0.
- [ ] **Step 5:** Commit.

### Task 2: Remote mode on the server

**Files:**
- Create: `traceharness/remote/__init__.py`, `traceharness/remote/mode.py`
- Modify: `traceharness/__main__.py` (`build_parser`: `--uds PATH`, `--remote-label NAME`, `--remote-back URL`; `main`:
  remote setup, `uvicorn.run(app, uds=...)`, ready line, stdin watcher)
- Modify: `traceharness/backend/app.py` (middleware + `/api/remote/here` router), `traceharness/backend/environment_api.py`,
  `traceharness/backend/importers/routes.py` (path inside the folder)
- Test: `tests_agentlab/test_remote_mode.py`

**Interfaces:**
- Produces: `mode.enable(label: str, folder: str, back: str | None) -> None`, `mode.REMOTE: dict | None`
  (`{"label", "folder", "back"}`), `mode.reasons() -> dict` (`{cid: "remote_off"}` when remote, else `{}`),
  `mode.write_allowed(method: str, path: str) -> bool`, `mode.inside(path: str) -> bool`, `READY_LINE = "traceharness remote ready"`.
- Allowed writes in remote mode (prefix match): `/api/workspaces`, `/api/import`, `/api/hf/`, `/api/real/import`,
  `/api/harness/compile`. Every other POST/PUT/PATCH/DELETE answers 403 with the `remote_off` sentence.
- `back` must parse as `http://127.0.0.1:<port>` or `http://localhost:<port>`, else `enable` raises `ValueError`.

- [ ] **Step 1: Failing tests** (TestClient, `mode.enable("rocco", tmp, "http://127.0.0.1:8765")`, reset in tearDown):
  `POST /api/runner/jobs` → 403 and body contains "off on another machine"; `POST /api/settings/key` → 403;
  `POST /api/workspaces` → not 403; `GET /api/remote/here` → `{"label": "rocco", "folder": tmp, "back": ...}`;
  without `enable` → `{"remote": null}`; `/api/environment` gives `capture.local` reason `remote_off` and no "rocco" in its
  text; `POST /api/import` with `path` outside `tmp` → 403, inside → accepted; `enable(..., back="http://evil.example")`
  raises; `inside(tmp + "/../x")` is False.
- [ ] **Step 2:** `python -m unittest tests_agentlab.test_remote_mode` FAILS.
- [ ] **Step 3:** Implement `mode.py`; register the middleware outermost-after-guard in `app.py`; merge
  `mode.reasons()` into `get_environment`; check `mode.inside` in the import route when remote. In `main`, when
  `--remote-label` is set: `mode.enable(...)`, skip the browser and `console_file.claim`, print `READY_LINE` after
  uvicorn's startup (`app` startup event), start a daemon thread that reads stdin to EOF then sends itself SIGTERM; with
  `--uds`, call `uvicorn.run(app, uds=args.uds)` and `os.chmod(dirname, 0o700)` first.
- [ ] **Step 4:** Tests PASS; the existing suite `python -m unittest discover tests_agentlab` still passes.
- [ ] **Step 5:** Commit.

### Task 3: SSH commands (pure)

**Files:**
- Create: `traceharness/remote/ssh.py`
- Test: `tests_agentlab/test_remote_ssh.py`

**Interfaces:**
- Produces: `read_hosts(text: str) -> dict` (`{"aliases": [str], "patterns": [str]}`; skips `*`-only and `Match` blocks;
  multiple names per `Host` line), `valid_host(name: str, hosts: dict) -> bool`,
  `layout(folder: str, tag: str) -> dict` (`root`, `venv`, `python`, `sock_dir`, `sock`, `marker`, `wheel`; all under
  `<folder>/.traceharness-remote/<tag>/`), `ssh_args(host: str) -> list[str]`,
  `probe_args(host, folder) -> list[str]`, `start_args(host, folder, tag, local_port, back) -> list[str]`.
- The probe prints one JSON line: `{"python": "3.12.3", "ok_python": true, "exists": bool, "writable": bool,
  "datasets": [names], "installed": bool}` (a short `python3 -c` script, folder passed as `sys.argv[1]`).

- [ ] **Step 1: Failing tests:** `read_hosts("Host rocco\nHost gpu1 gpu6\nHost gpu*\nHost *\n")` →
  aliases `["rocco", "gpu1", "gpu6"]`, patterns `["gpu*"]`; `valid_host("gpu13", h)` True (pattern), `"gulf"` False,
  `"-oProxyCommand=x"` False, `"rocco;id"` False; `start_args(..., folder="/scratch/a'b c", ...)` → the last element
  round-trips through `shlex.split` to the remote argv with the folder intact, contains `-L 127.0.0.1:8810:<sock>`,
  `BatchMode=yes`, `ExitOnForwardFailure=yes`; `layout("/scratch/lab", "0.6.0-abc")["sock"]` starts with
  `/scratch/lab/.traceharness-remote/0.6.0-abc/run/`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Tilde: the probe resolves the folder on the remote (`os.path.expanduser`) and returns
  `"folder": "<absolute>"`; `start_args` and `layout` are always called with that absolute path.
- [ ] **Step 4:** PASS. **Step 5:** Commit.

### Task 4: The wheel to copy

**Files:**
- Create: `traceharness/remote/package.py`
- Test: `tests_agentlab/test_remote_package.py`

**Interfaces:**
- Produces: `local_wheel(cache: Path, *, build=subprocess.run) -> tuple[Path, str]` (wheel path, tag
  `"<version>-<sha256[:12]>"`). From a checkout (`pyproject.toml` beside the package): `pip wheel --no-deps -w <tmp> <root>`.
  Installed: repack the files listed in the distribution's `RECORD` into a wheel. Cached in
  `~/.cache/traceharness/remote/<tag>/`.

- [ ] **Step 1: Failing tests:** with a fake installed distribution in a temp dir (a `dist-info` with `RECORD`, `WHEEL`,
  `METADATA` and two files), the repacked wheel is a zip holding exactly those files and the tag starts with the version;
  a second call returns the cached path without calling `build`; the checkout path calls `build` once with `--no-deps`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit.

### Task 5: The connection

**Files:**
- Create: `traceharness/remote/connect.py`, `tests_agentlab/fixtures/fake_ssh.py`
- Test: `tests_agentlab/test_remote_connect.py`

**Interfaces:**
- Consumes: Task 3 (`probe_args`, `start_args`, `layout`), Task 4 (`local_wheel`).
- Produces: `check(host, folder, *, ssh="ssh") -> dict` (the probe JSON plus `"host"`, or `{"error": sentence}`),
  `class Connection` with `id: str`, `host`, `folder`, `url: str | None`, `steps: list[dict]` (`{"id", "label",
  "state": "todo|doing|done|failed", "detail"}`, ids `check`, `copy`, `start`, `tunnel`), `start() -> None` (thread),
  `stop() -> None`, `as_dict() -> dict`; `connect(host, folder, back) -> Connection` (returns the live one for the same
  host and folder), `get(id) -> Connection | None`, `stop_all() -> None`.
- Copy step: `ssh host 'mkdir -p <root> && cat > <wheel>'` with the wheel on stdin, then
  `python3 -m venv <venv> && <venv>/bin/pip install --quiet <wheel> && touch <marker>`; skipped when the probe says
  `installed`.
- Start step waits up to 60 s for `READY_LINE` on the ssh process's stdout.
- `fake_ssh.py` stands in for `ssh`: drops the options, runs the remote command with `sh -c` locally, and serves the
  `-L 127.0.0.1:<port>:<sock>` forward with a small TCP→Unix-socket relay.

- [ ] **Step 1: Failing tests:** `check` on a temp folder through `fake_ssh` reports `exists`, `writable`, the dataset names
  under `data/runs`; a password-needing host (fake ssh exiting 255 with "Permission denied") gives an error containing
  "connect once in a terminal"; `connect` through `fake_ssh` with a pre-made marker and `venv/bin/python` symlinked to
  `sys.executable` reaches `url` and `GET <url>/api/remote/here` answers the label; `connect` twice returns the same `id`;
  `stop()` then the helper process is gone (its pid file's process no longer exists) and the socket is removed; killing
  the fake ssh process with SIGKILL (no clean stop) also ends the helper within 5 s; a probe answering
  `ok_python: false` or `writable: false` makes `check` return them and `connect` fail at step `check` without copying.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS (allow 30 s). **Step 5:** Commit.

### Task 6: Console routes and the command line

**Files:**
- Create: `traceharness/remote/api.py`
- Modify: `traceharness/backend/app.py` (mount only when not remote; `SHUTDOWN_HOOKS.append(connect.stop_all)`),
  `traceharness/__main__.py` (`traceharness remote HOST [--folder PATH]`)
- Test: `tests_agentlab/test_remote_api.py`

**Interfaces:**
- Produces: `GET /api/remote/hosts` → `{"aliases", "patterns"}` (from `~/.ssh/config`, `{"aliases": [], "patterns": []}`
  when missing); `POST /api/remote/check {host, folder}` → Task 5 `check`; `POST /api/remote/connect {host, folder}` →
  `Connection.as_dict()`; `GET /api/remote/status?id=` → same; `POST /api/remote/disconnect {id}` → `{"stopped": true}`.
  Invalid host → 400 "That machine is not in your SSH config." Folder default `~/traceharness-lab`.

- [ ] **Step 1: Failing tests:** hosts from a temp `HOME` config; `check` with an invalid host → 400; `connect` passes
  `back = "http://127.0.0.1:<this server's port>"`; in remote mode `/api/remote/hosts` is 404; CLI parses
  `remote rocco --folder /x`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit.

### Task 7: The console's screens

**Files:**
- Create: `traceharness/frontend/src/rig/remote/MachineBadge.jsx`, `ConnectDialog.jsx`, `remote.css`, `remoteApi.js`
- Modify: `TopBar.jsx` (badge before the status dot), `views/new/` Load door (button *On another machine (SSH)*),
  `RigApp.jsx` (on `?disconnect=<id>` call `/api/remote/disconnect`, then drop the parameter)
- Test: `traceharness/frontend/src/rig/remote/remote.dom.test.jsx`

**Interfaces:**
- Consumes: Task 6 routes, Task 2 `/api/remote/here`, Task 1 reasons.
- Produces: `<MachineBadge/>` (`data-el="machine-badge"`), `<ConnectDialog open onClose/>` (`data-el="connect-dialog"`).

- [ ] **Step 1: Failing tests:** local (`/api/remote/here` → `{remote: null}`): badge reads "This computer", its menu has
  *Connect to a machine…*; the dialog lists `rocco`, `gpu1` and accepts a typed `gpu13`; *Check* shows "Python 3.12.3",
  "2 datasets" and "TraceHarness will be copied"; *Connect* shows the four steps and, on `url`, sets `location.href`;
  remote (`{label: 'rocco', folder: '/scratch/x', back: 'http://127.0.0.1:8765'}`): badge reads "rocco", menu shows
  `/scratch/x` and *Disconnect*, which goes to `back + '/#/rig/workspaces?disconnect=<id>'`; a `remote_off` capability's
  control says "off on another machine"; the Load door has *On another machine (SSH)*.
- [ ] **Step 2:** FAIL. **Step 3:** Implement with the console's existing modal, menu and button classes.
- [ ] **Step 4:** PASS; `npx oxlint src`, `npm run build`. **Step 5:** Commit (with the built `dist`).

### Task 8: Docs, end to end, release

**Files:**
- Create: `docs/REMOTE.md` (connect, what is on and off, where files go, how to remove `<folder>/.traceharness-remote`)
- Modify: `README.md` (one paragraph under The console)

- [ ] **Step 1:** By hand: connect to rocco with a test folder under `/scratch`, open a dataset, download a small Hugging
  Face sample, disconnect; confirm with `ssh rocco pgrep -f "traceharness serve"` that nothing is left running.
- [ ] **Step 2:** Full suites: `python -m unittest discover tests_agentlab`, `npx vitest run`, laptop-width screenshots of the
  badge and dialog (1024–1728, light and dark).
- [ ] **Step 3:** `clean-push` scan; PR to main; merge after CI; push `alvi/redesign-draft`.
