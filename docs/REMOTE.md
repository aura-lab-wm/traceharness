# Working on another machine over SSH

Keep your datasets on a lab machine with room to spare and work with them from your laptop, the way VS Code's
Remote-SSH works: the console on your laptop connects over your own SSH, starts TraceHarness on that machine, and shows
its pages in the same browser tab. Only the page you look at crosses the network.

## Connect

1. Make sure `ssh <machine>` works in a terminal without a password prompt (a key in `~/.ssh`, loaded with `ssh-add`).
   The machine must be a `Host` in `~/.ssh/config`, or a name one of its patterns takes (`gpu*` takes `gpu6`).
2. In the console, open the machine badge at the right of the top bar (**This computer**) and, under **Work on**,
   choose the machine: every `Host` of your SSH config is listed by name, the ones you used first, and
   **Another machine…** takes a name a pattern covers. Or **New workspace › Load existing data › On another machine
   (SSH)**.
3. The box checks the machine by itself: its Python, the datasets in the folder (default `~/traceharness-lab`) and
   whether TraceHarness has to be copied. Where that folder holds nothing, it lists the folders of yours there that
   do hold datasets (your home, and your own folders under `/scratch`, `/data`, `/work`, `/mnt` and `/srv`), each
   with **Use**. **Check** looks again after you change the folder. **Connect** copies it the
   first time, starts it and opens the tunnel; the tab then shows the console on that machine, and the badge names it.
   Its **My Workspaces** lists the datasets already in that folder, each with **Use**, until a workspace is made.
4. **Disconnect** (the badge) brings the tab back to this computer and stops TraceHarness on the machine.
5. Next time **Work on** lists the machine and folder you connected to (**rocco · /scratch/you/lab**): one click
   connects again, unless that folder holds no datasets and another one does; then the box stays open and offers it.
   The browser keeps the last five, by name and folder only.

From a terminal: `traceharness remote rocco --folder /scratch/you/lab` prints the address to open; Ctrl-C disconnects.

## What works there

| On the other machine | |
|---|---|
| Open, read and analyse the datasets in the folder | yes |
| Workspaces, pins and notes (saved in that folder) | yes |
| Import files from inside the folder; Hugging Face downloads (saved to that machine's disk) | yes |
| Agent runs, experiments, the judge, session recording, the API key, the assistant | no: they stay on this computer |
| Any file outside the folder | no |

## Where things go on the machine

- Datasets and workspaces: `<folder>/data/`.
- TraceHarness itself: `~/.traceharness-remote/<version>-<build>/` in your home there (a virtual environment, about
  60 MB with its packages from PyPI; nothing system-wide). Your home, not the data folder, because a data folder may be
  shared and TraceHarness runs as you. Remove that folder to remove it; the next connection copies it again.
- While connected, TraceHarness listens on a Unix socket in that folder, which only you can open (one per connection).
  No network port is opened on the machine. It stops when you disconnect, and within a minute of the connection dropping
  (this computer sends it a heartbeat; silence stops it). A dropped connection leaves the machine badge's list at
  once, and the badge offers to connect to that machine again.

## A machine's page

One page per machine: this computer, or any machine of your SSH config. It shows what the machine has now, the models
that fit it, and runs that use it. Only the model runs on the machine; the agent, its tools and the recordings stay on
this computer, at $0 and with no key. It does not need **Connect**: it opens its own SSH connection.

1. Open it from **Machines** in the top bar: it opens the machine you looked at last, else this computer's, and the
   buttons at the top of the page switch machines. **New workspace › Run on a machine** opens it too.
2. **GPUs**: each GPU with its memory used and how busy it is, and the jobs on it. A job of yours gets **Pause** (it
   starts again afterwards; see [Pausing a job to free its GPU](#pausing-a-job-to-free-its-gpu)), **Stop** (asked
   first; it stops only if the job is still the one listed) and, when it serves a model (llama.cpp's `llama-server`,
   vLLM or Ollama), **Use it**: runs here use that model through a tunnel and nothing is stopped. A job of another user
   shows only the memory it holds. An Apple chip is shown with its shared memory.
3. **Models that fit**, per field (Coding, Browser use, Computer use), for the GPU you pick: the picks of
   [llmfit](https://github.com/AlexsJones/llmfit) run on that machine, for the free memory plus what your own jobs there
   hold. Models from their makers come first; fine-tunes and remixes by others are folded below. Only models that can
   be served (an Ollama name or a GGUF file) are listed. The speed is llmfit's estimate. Every model llmfit says fits
   is considered, not its first few hundred. Coding lists any model that calls tools, with the ones llmfit files
   under coding first; Browser use and Computer use list the ones that also read pictures.
   A list of nine or more has a find box. Above the list, **Your models** are the ones this machine's page remembers:
   every model served from it, and the ones you pick from **Search Hugging Face**. The search lists repositories
   with GGUF files, most downloaded first; opening one shows its quantizations with their file sizes, and picking a
   size adds its card. What you type in the search goes to huggingface.co. A kept model is shown on every tab with
   its file size against the free memory (a model needs somewhat more memory than its file), and Forget removes it.
   They are stored in `data/remote/kept_models.json` of the lab.
4. **Serve** starts the pick: Ollama on a machine over SSH (the machine needs [Ollama](https://ollama.com)), llama.cpp's
   `llama-server` on this computer. It starts with a 32,768-token context and one request at a time. A model is offered
   for runs only after one test call with a tool succeeds. **Another model…** takes a name of your own.
5. **Harness**: the common coding harnesses of the blocks catalog (Codex, agy, Qwen Code, Cursor and Cline make the same
   loop, so they are one entry). **Edit** keeps a changed copy in this browser; **Import** takes a JSON file or a
   Hugging Face or GitHub link.
6. **Tasks from**: the lab's own tasks, or a set you brought in. **Add tasks…** takes a function benchmark of
   Hugging Face (HumanEval: each row becomes a task, its check the hidden test) or a zip of task folders in the layout
   of `tasks/AUTHORING.md`. A task's tests are code that runs on this computer when a run is graded, so nothing is
   brought in until you tick that you trust it; every folder is checked first (layout, the lab's own test command, no
   links, nothing outside the zip). Sets are kept in `data/task_sets/`. Hub datasets of recorded runs are not tasks:
   those open as a workspace.
7. **Start** posts the same job as Run a model, one run at a time, to `data/runs/<model>-<date>`. Each task gets a row:
   queued, running with its tool calls as the ledger is written, then passed or failed with a link to the run. The
   runs are a dataset like any other: **Name the workspace** opens them, and they are listed under
   **New workspace › Load existing data**.
   Browser use and Computer use list the models that fit; their runs come in later versions.

One machine serves one model at a time (Serve or Use it). Stop serving or stop using it first to change. A served model
that stops (Stop serving, the console exiting, the connection dropping) is no longer offered, and a job that names it
is refused with a sentence.

Where things go on the machine:

- Models: by default the first of `/scratch/<you>/traceharness-models`, `/scratch/traceharness-<you>` and
  `~/.traceharness-remote/models` that no other user could change. Every folder from `/` down must be yours or root's,
  and none may be writable by others unless it is sticky like `/tmp`. You can type another folder; the same check runs
  again before Ollama starts, and a folder that fails it is refused with a sentence. Models stay after you stop, so the
  next start finds them; delete the folder to remove them.
- Ollama's log: `ollama.log` in the models folder.
- llmfit: `~/.traceharness-remote/tools/llmfit-v1.1.22/`, downloaded from its release once and checked against the
  SHA-256 kept in TraceHarness, or the same version already on your PATH. On this computer it goes in the same place.
- Ollama listens on `127.0.0.1` of the machine, on a free port, and reaches this computer through your SSH
  connection (see Safety below for who else can reach it). It runs only while this console serves it: it stops on
  **Stop serving**, when the console exits, and within a minute of the connection dropping. On Linux it also stops if the process that watches it is killed.

## Pausing a job to free its GPU

**Pause**, on a job of yours, frees its GPU for a run and starts the job again afterwards. Before anything stops,
the machine is asked what the job belongs to. A model server started by a scheduler (`gpu_sched.py`, a round script,
its relay and its guards) belongs to that scheduler's run, and stopping only the server usually ends the run, so
**the whole run it belongs to** is offered first: the topmost program of yours above the job, below what holds your
login (an ssh session, tmux, a Slurm step, VS Code or Claude Code); `bash -c` wrappers are skipped. A run that holds
the connection the pause itself came through is refused, and the pause never stops its own process. The run that
is paused must still be the one the page showed. **Only this process** stops just the job. Then:

- What starting it again needs is saved on the machine in `~/.traceharness-remote/paused/` (folder 0700, one file
  0600 per pause): the command, its folder, its environment and where it wrote its output. The environment stays
  there; nothing sent back to the console carries it.
- One line goes into the job's own output files when they are logs (a name ending `.log`, `.out` or `.err`, or
  with `log` in it; never a data file), into `~/.traceharness-remote/paused.log` (0600) with the command to start it
  by hand, and, once per machine, into
  `~/.claude/CLAUDE.md`, which every Claude Code session there reads: a stopped GPU job may have been paused on purpose,
  look at `paused.log` first.
- The job and everything it started get SIGTERM, and SIGKILL 10 s later if still there; each signal goes only to a
  process that is still the one listed. A process that has not gone 5 s after that is reported.

**Paused by you** lists the pauses on that machine with **Resume** and **Forget**. **Stop serving** starts again the
jobs paused on the GPUs it frees (Stop using a job's model frees none, so it starts nothing). Starting again runs the
same command, under the same name, in the same folder with the same environment, its output added to the same files;
a job already running again (started by hand) is not started a second time (the same command in the same folder), and two Resumes at once start one copy. Once it is
running again, its saved environment is erased from the record. A job that cannot pick up where it stopped starts from the beginning: a scheduler that skips
finished work (as `gpu_sched.py` does) resumes, a training run without checkpoints does not. Pausing needs Linux:
the job is read from `/proc`.

## Safety

- Your SSH keys, the OpenRouter key and any token stay on this computer.
- TraceHarness runs only from an install no one else could have changed: every folder from `/` to its Python must be
  yours (or sticky and shared, like `/tmp`) and not writable by others. It checks this when you connect and again right
  before it starts.
- On this computer the tunnel's end is `127.0.0.1:<port>`, like the console itself: anyone logged in to this laptop
  could reach it while you are connected.
- `Include` files of your SSH config are not read: put the machine's `Host` in `~/.ssh/config` itself.
- A served model's Ollama listens on `127.0.0.1` of the machine, and anyone else logged in to that machine can reach
  it while it runs: they could send it prompts, or download or delete models in its folder through Ollama's own API.
  Serve on a machine only if you trust its other users, and stop serving when you are done.
- **Use it** sends your runs' prompts to a server a job of yours runs. Before the tunnel opens, and every 5 seconds
  while it is open, the machine checks that every server reachable at `127.0.0.1:<port>` belongs to you and that the
  job you chose (or its parent) is one of them; the tunnel closes as soon as that is no longer true. This check needs
  `/proc`, so on a machine over SSH it works on Linux only.
