# A machine's page: its GPUs, the models that fit, and runs on it

Agreed on 2026-12-08. First of three projects: this one covers coding tasks; browser use and computer use follow
as their own designs.

## Why

The person recording sessions has lab machines with GPUs (reached over their own SSH) and a laptop. They want to
record their own agent sessions with open models on that hardware, from one page, without retyping machine names,
folders and model names each time. Today the pieces exist but are scattered: Serve a model on a machine (a dialog
with a free-typed Ollama name), Run a model (a page under New workspace), and the run pages. Nothing says which
models fit a machine, nothing shows what is already running on its GPUs, and nothing follows a run while it plays.

Success: open a machine, see its GPUs and what holds them, stop your own job or use the model it already serves,
pick a model that fits, pick a harness, Start, and watch the recordings arrive task by task.

## Where things run

- The machine you pick lends its GPUs (or, for this computer, its own chip): the model is served there.
- The agent, the harness, the tasks and the recordings stay on this computer, as Run a model does today
  (POST /api/jobs, runs written to `data/runs/<name>`). For a machine over SSH the model is reached through the
  existing tunnel (traceharness/remote); no port is opened on the machine.
- Browser use and computer use (later projects) will also run their environments here; the machine still only
  serves the model.

## Goals

1. **One page per machine**, the same for this computer and for any machine of the SSH config (any Host, or a name
   a Host pattern takes). Address `machine:<name>`; `machine:here` is this computer.
2. **The badge lists machines.** The "This computer" menu gets a Machines group: This computer, then the machines
   used before (the remembered connections of #63 and any machine that served a model), each opening its page, and
   "Another machine…" (a picker over the SSH config) for a new one. "Serve a model on a machine…" goes: the page
   replaces it. "Connect to a machine…" and the remembered "Connect to <machine> · <folder>" items stay as they are:
   they open the console that runs on the machine, to see the datasets there, which is a different job.
3. **What the machine has now.** For each NVIDIA GPU: name, memory used of total, utilisation, and the jobs on it
   (memory each holds, how long it has run, a short command). Apple chips: the chip and its unified memory, used of
   total. No GPU: CPU count and RAM. Refresh re-reads it; nothing polls while the page is hidden.
4. **Your jobs.** A job owned by the user you log in as gets **Stop** (confirm first; the dialog names the command
   and the memory it frees). Jobs of other users show as "another user's job", with no control and no user name.
   A job that already serves a model over an OpenAI-compatible API (llama.cpp's `llama-server`, vLLM, Ollama) also
   gets **Use it**: its model becomes `<machine>/<model>` for runs, through a tunnel, and nothing is stopped.
5. **Fields.** Tabs Coding, Browser use, Computer use. Only Coding works in this project; the other two say
   "next" / "later" and why, and are not clickable into empty pages.
6. **Models that fit**, from llmfit run on that machine (see Approaches): its coding picks, each with parameter
   count, the quantization it chose, the memory it needs, its speed estimate (labelled as an estimate) and whether
   it is already downloaded. Only picks that fit the free memory of the GPU chosen (on Apple chips: free unified
   memory) are offered; a pick that fits only when your own jobs stop says so.
7. **Serve the pick** on the chosen GPU with what the machine has: Ollama when it is installed (the existing serve
   path, pulling llmfit's `ollama_name`, or `hf.co/<gguf repo>:<quant>`), else llama.cpp's `llama-server` with
   llmfit's GGUF source. On this computer: llama.cpp (Metal). The existing watchdog rule holds for both: the model
   stops when this console stops talking to it. When neither engine is there, the page says what to install and
   does not install it.
8. **Harness.** TraceHarness's copies of the common coding harnesses (the blocks catalog: SWE-agent, OpenHands,
   Aider, Claude Code, Codex, Qwen Code, Cline, Cursor, agy), in the catalog's order. **Edit** opens the existing
   harness composer on a draft of it and comes back with the edited copy. **Import** takes a JSON file (as the
   composer already does) or a link to one on Hugging Face or GitHub.
9. **Tasks and Start.** The lab's coding tasks (the suites Run a model offers), repeats, and an output name
   (suggested `<machine>-<model>-<date>`, editable). Start posts the same job Run a model posts. A served or used
   model costs $0 and needs no key.
10. **Live recordings.** Under Start, one row per task and repeat: queued, running, done or failed. The running row
    shows its steps as they are written (the existing run stream, `useLiveRun`); a done row shows its outcome and
    opens its run page. Once the first run lands, the page offers to name a workspace on that dataset, as Run a
    model does.

## Non-goals

- Browser use and computer use (their own projects next).
- Ranking harnesses by how often public datasets use them, or fetching harnesses from each project's repository.
- Pausing a job (a paused process keeps its GPU memory), or stopping anyone else's job.
- Installing Ollama or llama.cpp for the user; installing anything other than llmfit.
- Splitting one model over several GPUs.

## Anti-goals (a failure even if it works)

- Stopping a job that is not the user's, or a different process that reused a stopped job's PID.
- Starting a model on a GPU it does not fit, or one that pushes another user's job out of memory.
- A model left running on a lab machine after the console that started it has gone.
- A machine's name, a user name or a lab path written into the public repository (code, tests, docs, commits).

## Constraints

- Every remote action goes over the user's own SSH, like the rest of traceharness/remote; the machine name is
  checked against the SSH config before any call (`_host`).
- Stop re-checks the process at the moment of the kill: same owner, same start time and command as shown, else it
  refuses with a sentence. It sends SIGTERM, then SIGKILL after a grace period if the process is still there.
- llmfit is pinned to one release (v1.1.22 at the time of writing). The binary is downloaded over HTTPS from that
  release, checked against a SHA-256 kept in TraceHarness's own code for each platform (not the `.sha256` file
  beside it), and kept in TraceHarness's folder on that machine with 0700 permissions, or used from the PATH when
  the same version is installed. Its JSON output is read by field name; an unknown version or a missing field is a
  plain error, not a guess.
- llmfit is MIT-licensed: credited in the docs and LICENSES/ as the repository already does for borrowed work.
- Shared machines: utilisation above a threshold is shown as a warning even when memory fits.

## Approaches

- **A. Run llmfit on the machine (chosen).** TraceHarness downloads a pinned llmfit release to the machine, runs
  `llmfit recommend --use-case coding --json` there, and filters its picks by the free memory read at the same time.
  The same tool Odysseus adapted for its hardware fit; hundreds of models; hardware detection for NVIDIA and Apple
  chips; picks come with Ollama names, GGUF sources and llama.cpp commands. Costs a download per machine and a
  dependence on its JSON format, held still by the pin.
- **B. Port llmfit's method into TraceHarness** (its model list and memory formula, credited). Nothing installed on
  machines, but the model list and hardware detection become ours to keep current.
- **C. A short hand-kept list of coding models and sizes.** Quickest; stale soon; ignores speed and context.

The user picked A. For the harness the user picked TraceHarness's own copies with Edit and Import, over fetching
each project's latest configuration live or ranking by public use.

## Decided by the user

- All three fields eventually; coding first, then browser use, then computer use.
- Machines only lend compute; environments and recordings stay on this computer.
- The page works for this computer and for any SSH machine.
- Stop, not pause; Use it for a model already served.
- llmfit run on the machine (A).
- Harness: TraceHarness's copies, editable, importable from a file or a Hugging Face / GitHub link.

## Settled after the design review (calls made for the user; each can be changed)

1. **Models that cannot call tools are not offered.** The runner sends tools on every call, so a pick must carry
   llmfit's `tool_use` capability. After Serve or Use it, one test call with a tool must succeed before the model is
   offered for runs; llama.cpp starts with `--jinja`. A running server that refuses tools (a vLLM started without
   tool calling) shows Use it disabled, with that reason.
2. **Several endpoints per machine.** One per GPU served, plus each job used. The run's model id stays
   `<machine>/<model>`; a second endpoint offering the same model name on the same machine is refused with a sentence
   (stop one first).
3. **Another model stays possible.** Under the picks, "Another model…" takes an Ollama name or a Hugging Face GGUF
   file (a fine-tune of your own included). Its memory need is the file size plus the context below; the engine is
   chosen as for a pick. Nothing the Serve dialog does today is lost.
4. **Five distinct harnesses, not nine.** Codex, agy, Qwen Code, Cursor and Cline compile to the same loop
   (core/blocks.py), so the list shows one entry naming all five beside Claude Code, OpenHands, SWE-agent and Aider.
   A run records the preset's name next to its hash, so runs stay told apart. An edited or imported copy is saved as
   a Saved version and offered next time.
5. **Context and parallel requests.** A served model starts with a 32,768-token context and one request at a time,
   and "fits" is computed at that context, not llmfit's default. Runs on one served model queue instead of running
   three at once: slower, and never pushing another user's job out of memory.
6. **Output name.** Suggested as `<model>-<date>`, without the machine's name; recordings go to `data/runs` as
   today.

## Left to the builder

- Layout and wording within the console's existing design (left sidebar shell, PageHeader, tokens, 32px controls).
- File split, endpoint names and shapes, polling intervals, the utilisation warning threshold.
- How "machines used before" are stored, as long as only names (no keys) are kept and this computer always shows.
- Where the probe for jobs lives (extending GPU_PROBE in traceharness/remote/models.py is the obvious place).
