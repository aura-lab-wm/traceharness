# Serve a model on another machine

Agreed with Alvi on 2026-12-07, after a council on GPUs, recording and the harness editor (the first step it proposed).
Builds on working on another machine over SSH (2026-12-07-remote-ssh-design.md).

## What it does

From the console on this computer, **Serve a model on a machine**:
1. Pick a machine from your SSH config. TraceHarness lists its GPUs with their free memory and whether it has Ollama.
2. Pick a free GPU and the folder for models (default `/scratch/<you>/traceharness-models` when `/scratch` is there,
   else `~/.traceharness-remote/models`).
3. **Start**: Ollama starts on that one GPU on the machine, and its port is forwarded to this computer through SSH.
4. Download a model by its Ollama name (for example `qwen2.5-coder:7b`), with its download size from the Ollama registry
   and whether it fits the GPU, or pick one already in the folder.
5. The model appears in Run a model as `<machine>/<model>` (`gpu13/qwen2.5-coder:7b`), priced $0, with no key needed.
   The agent and its runs stay on this computer; only the model runs on the machine. (The Experiments workspace reads the
   container runner's own catalog, which cannot reach the tunnel; served models there are a later change.)
6. Stop (the badge), disconnecting, or closing the console stops Ollama there and frees the GPU; a dropped network stops
   it within a minute.

## Scope

- Machines whose GPUs are visible to the user's login (the lab's GPU machines). A machine that lends GPUs through a lease broker
  (rocco's `gpu run`) shows "no GPU visible to your login" for now.
- Ollama only (installed on the lab GPU machines). vLLM later.
- Non-goals: agent runs on the machine, the Docker runner and native agents (still OpenRouter), computer-use and browser-use
  runners, the guides/sensors editor.

## Design

- **Probe** (one ssh call): `nvidia-smi --query-gpu=index,name,memory.total,memory.used,utilization.gpu` (none when it says
  "No devices were found" or is missing), `command -v ollama`, the default models folder, and a free 127.0.0.1 port.
- **Serve** (one ssh process, like the helper): `ssh -L 127.0.0.1:<local>:127.0.0.1:<remote> <host> python3 -c WATCH ...`.
  WATCH (a short Python script) starts `ollama serve` with `CUDA_VISIBLE_DEVICES=<gpu>`, `OLLAMA_HOST=127.0.0.1:<remote>`,
  `OLLAMA_MODELS=<folder>`, prints a ready line once `/api/version` answers, and stops Ollama when its stdin closes or is
  silent for 60 s (this computer sends a heartbeat every 15 s).
- **Models** go through the tunnel with Ollama's own API: `/api/tags` (pulled), `/api/pull` (streamed progress).
  Download size: the sum of the layer sizes in `https://registry.ollama.ai/v2/library/<name>/manifests/<tag>`; "fits"
  when that size times 1.2 is under the GPU's free memory (an estimate, labelled so).
- **Runs**: the console knows the live served models. A job model `<machine>/<model>` that names one needs no key and is
  run by the TraceHarness engine with `OpenAIProvider(model="<machine>/<model>", api_model="<model>",
  base_url="http://127.0.0.1:<local>/v1", price=(0, 0))`; the run records `<machine>/<model>` and costs $0.
  `GET /api/models` lists them as available.
- **Risk accepted (Alvi)**: Ollama listens on a TCP port on the machine; other users of that machine could reach it while
  it runs. A random high port, open only while connected.

## Testing

Probe parsing (GPUs, none, no Ollama), the WATCH command's quoting, a stand-in Ollama (a small HTTP server answering
`/api/version`, `/api/tags`, `/api/pull`, `/v1/chat/completions`) through the stand-in ssh: serve, list, pull, a TraceHarness
run with the served model ($0, tokens recorded), stop leaves nothing running. By hand on gpu13: serve on the A100 80 GB, pull
`qwen2.5-coder:7b`, run task t01 from Run a model, `nvidia-smi` on gpu13 shows the memory in use, stop frees it.
