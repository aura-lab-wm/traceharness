# Serve a model on another machine — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Start Ollama on one GPU of an SSH machine, forward it here, and run TraceHarness jobs against it at $0.

**Architecture:** One ssh process per served model runs a watchdog that starts `ollama serve` on the chosen GPU and
forwards its port; models are listed and pulled through Ollama's API over the tunnel; jobs resolve `<machine>/<model>` to
that endpoint.

**Tech Stack:** Python (FastAPI, subprocess + OpenSSH), React, unittest, vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-remote-models-design.md`

## Global Constraints

- Served model id: `<machine>/<ollama name>`; recorded as such; requests use the ollama name; price (0, 0); no key.
- Ssh calls as in remote/ssh.py: argument lists, BatchMode, LogLevel=ERROR, quoted remote words.
- Ollama binds 127.0.0.1 on the machine; heartbeat 15 s, stop after 60 s of silence; Stop/disconnect/console exit stop it.
- No invented numbers: download size only from the registry manifest; "fits" labelled an estimate.

## Review Focus

1. A machine with no GPU visible (rocco) or no Ollama says so plainly at the probe; nothing starts.
2. A job naming a served model that has since stopped fails with a sentence, not a hang or an OpenRouter call.
3. Pulling a model that does not exist reports Ollama's error.
4. A second Serve on the same machine and GPU reuses the running one.
5. The served model never sends the OpenRouter key.

---

### Task 1: Served models in jobs
**Files:** `traceharness/core/providers.py` (OpenAIProvider `api_model`), `traceharness/remote/models.py` (registry:
`register(machine, base_url, models) -> None`, `served_model(model_id) -> dict | None` = {base_url, api_model}),
`traceharness/backend/app.py` (create_job key check, _run_one provider, /api/models), test `tests_agentlab/test_remote_models.py`.
- [ ] Tests: payload `model` is api_model while `provider.model` is the full id; create_job with only served models and no
  key is accepted; _run_one builds base_url `http://127.0.0.1:<port>/v1`, price (0,0), api_key not the OpenRouter key;
  a stopped served model refuses the job with "is not being served"; /api/models lists served ids available.
- [ ] Implement, run, commit.

### Task 2: Probe and the watchdog command
**Files:** `traceharness/remote/models.py` (`probe_args(host, ssh)`, `parse_probe(text) -> dict`
{gpus:[{index,name,total_mib,used_mib,util}], ollama: bool, models_dir, port}, `WATCH`, `serve_args(host, gpu, folder,
remote_port, local_port, ssh)`), tests in the same file.
- [ ] Tests: parse two A100s; "No devices were found" → []; no ollama → false; serve_args quotes a folder with a space and
  sets CUDA_VISIBLE_DEVICES; WATCH run locally with a stand-in `ollama` stops it when stdin closes.
- [ ] Implement, run, commit.

### Task 3: Served lifecycle and routes
**Files:** `traceharness/remote/models.py` (`class Served` steps check/start/tunnel, heartbeat, `pull(name)` with progress,
`stop()`; `serve(...)` reuse; `stop_all()`; `registry_size(name) -> int | None`), `traceharness/remote/api.py` (routes
GET /api/remote/gpus?host=, POST /api/remote/serve, GET /api/remote/served, POST /api/remote/served/stop,
POST /api/remote/served/pull), `tests_agentlab/fixtures/fake_ollama.py`, app.py SHUTDOWN_HOOKS.
- [ ] Tests (stand-in ssh + stand-in ollama): serve → ready; tags listed; pull progress → done and the model is in
  /api/models; a bad name reports the error; second serve reuses; stop leaves no ollama process.
- [ ] Implement, run, commit.

### Task 4: Screens
**Files:** `traceharness/frontend/src/rig/remote/ServeDialog.jsx`, MachineBadge menu (Serve a model on a machine…, served
models with Stop), Run a model shows served models (from /api/models), tests in remote.dom.test.jsx.
- [ ] Tests, implement, build, commit.

### Task 5: By hand on gpu13, docs, PR
- [ ] gpu13 A100 80 GB: serve, pull qwen2.5-coder:7b, run t01 from the console API at $0; nvidia-smi shows use; stop frees.
- [ ] docs/REMOTE.md section; full suites; clean-push; PR.
