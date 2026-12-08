# Working on another machine over SSH

Keep your datasets on a lab machine with room to spare and work with them from your laptop, the way VS Code's
Remote-SSH works: the console on your laptop connects over your own SSH, starts TraceHarness on that machine, and shows
its pages in the same browser tab. Only the page you look at crosses the network.

## Connect

1. Make sure `ssh <machine>` works in a terminal without a password prompt (a key in `~/.ssh`, loaded with `ssh-add`).
   The machine must be a `Host` in `~/.ssh/config`, or a name one of its patterns takes (`gpu*` takes `gpu6`).
2. In the console, open the machine badge at the right of the top bar (**This computer**) and choose
   **Connect to a machine…**, or **New workspace › Load existing data › On another machine (SSH)**.
3. Pick the machine and the folder TraceHarness may use there (default `~/traceharness-lab`). **Check** shows the
   machine's Python, the datasets in that folder and whether TraceHarness has to be copied. **Connect** copies it the
   first time, starts it and opens the tunnel; the tab then shows the console on that machine, and the badge names it.
4. **Disconnect** (the badge) brings the tab back to this computer and stops TraceHarness on the machine.
5. Next time the badge lists the machine and folder you connected to (**Connect to rocco · /scratch/you/lab**): one
   click connects again. The browser keeps the last five, by name and folder only.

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

## Serve a model on a machine

Run an open model on a GPU of a lab machine and use it from this computer, at $0 and with no key. Only the model runs
on the machine; the agent, its tools and its runs stay here. This does not need **Connect**: it opens its own SSH
connection.

1. The machine needs [Ollama](https://ollama.com) installed and a GPU your login can see (`nvidia-smi` lists it after
   `ssh <machine>`). A machine that lends GPUs through a queue or a lease, where you ask for a GPU before you can see
   one, is not supported yet; **Find GPUs** says so.
2. Open the machine badge and choose **Serve a model on a machine…**. Pick the machine (set up for SSH as in step 1 of Connect) and press **Find GPUs**: each GPU
   is listed with its free memory and how busy it is. Pick one (none is picked for you, since the machines are shared)
   and press **Start**.
3. Type an Ollama model name, such as `qwen2.5-coder:7b`. **Size** reads the download size from the Ollama registry and
   says whether it fits the GPU's free memory. That is an estimate: it allows a fifth more than the download for the
   model's working memory. **Download** shows its progress.
4. Downloaded models appear in **Run a model** as `<machine>/<model>` (`gpu13/qwen2.5-coder:7b`) at $0, and runs record
   that full name. The Experiments workspace reads the runner's own catalog and does not list them. A harness whose
   Sentinel asks an LLM for a second opinion still does that with the lab key; Run a model says so before you start.
5. **Stop serving**, in the dialog or from the badge, stops Ollama and frees the GPU. A job that names a model no
   longer served is refused with a sentence; start serving again to use it.

One machine serves from one GPU at a time. To move to another GPU, stop and start again.

Where things go on the machine:

- Models: by default the first of `/scratch/<you>/traceharness-models`, `/scratch/traceharness-<you>` and
  `~/.traceharness-remote/models` that no other user could change. Every folder from `/` down must be yours or root's,
  and none may be writable by others unless it is sticky like `/tmp`. You can type another folder; the same check runs
  again before Ollama starts, and a folder that fails it is refused with a sentence. Models stay after you stop, so the
  next start finds them; delete the folder to remove them.
- Ollama's log: `ollama.log` in the models folder.
- Ollama listens on `127.0.0.1` of the machine, on a free port, and reaches this computer through your SSH
  connection (see Safety below for who else can reach it). It runs only while this console serves it: it stops on **Stop serving**, when the console exits, and
  within a minute of the connection dropping. On Linux it also stops if the process that watches it is killed.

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
