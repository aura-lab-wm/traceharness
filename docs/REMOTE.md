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
  (this computer sends it a heartbeat; silence stops it).

## Safety

- Your SSH keys, the OpenRouter key and any token stay on this computer.
- TraceHarness runs only from an install no one else could have changed: every folder from `/` to its Python must be
  yours (or sticky and shared, like `/tmp`) and not writable by others. It checks this when you connect and again right
  before it starts.
- On this computer the tunnel's end is `127.0.0.1:<port>`, like the console itself: anyone logged in to this laptop
  could reach it while you are connected.
- `Include` files of your SSH config are not read: put the machine's `Host` in `~/.ssh/config` itself.
