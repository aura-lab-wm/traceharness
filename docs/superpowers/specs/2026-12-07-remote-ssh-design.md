# Work on another machine over SSH

Agreed with Alvi on 2026-12-07. The laptop is short of disk; the lab machines (rocco, the lab's GPU machines) have room. TraceHarness
connects to one of them over SSH, the way VS Code does, and you work with the datasets kept there as if they were local.

## What it does

1. **Connect to a machine.** From the top bar (or New workspace › Load existing data), pick `rocco` or a GPU machine from your
   SSH config. Your own keys and ssh-agent make the connection; TraceHarness never asks for or stores a password.
2. **Choose the folder.** One folder on that machine is the lab TraceHarness may use: its datasets are `<folder>/data/runs/*`.
   Nothing outside it is listed, read or written.
3. **A helper starts there.** The first time, TraceHarness copies itself into `~/.traceharness-remote/` in your home on
   that machine (a virtual environment, nothing system-wide; your home, not the data folder, because a data folder may be
   shared and the helper runs as you) and starts from it. One SSH connection runs the helper and carries its pages to the
   browser.
4. **Work as usual.** The remote console opens in the same browser tab. The top bar names the machine (like VS Code's corner
   badge). You open, analyse and **add** datasets: Import files reads from inside the folder, and a Hugging Face download lands
   on that machine's disk. Workspaces made there are saved in that folder. Only the page you look at crosses the network.
5. **Disconnect** returns the tab to the console on this computer and stops the helper.

## Goals, non-goals, anti-goals

- Goals: datasets that never touch the laptop's disk; the same pages and speed as local; one click to connect and to leave.
- Non-goals (for now): agent runs, experiments, the judge and session recording on the remote machine; copying datasets
  between machines; several machines in one dataset list; password or two-factor prompts in the browser (connect once in a
  terminal, or use ssh-agent); Windows.
- Anti-goals: a TCP port other users of a shared lab machine could reach; anything left running after you leave; reading or
  writing outside the chosen folder; an API key or token leaving the laptop.

## Approaches considered

1. **Helper on the remote machine, pages through SSH** (picked). How VS Code works. Data stays where it is; every page is as
   fast as local because the helper reads its own disk.
2. Server on the laptop reading remote files over SSH (Alvi's first pick, changed after the numbers): `osworld_holo4` is
   2,199 run folders, about 4,400 small files read to draw its Overview, one network round trip each, so minutes per page;
   caching them locally needs the disk the laptop lacks.
3. Option 1 plus remote datasets mixed into the local list. A larger build (every page must know the machine); a later step.

## Design

**Hosts.** The local console lists the `Host` aliases of `~/.ssh/config` (skipping wildcard patterns, which are offered as
patterns: `gpu*` accepts `gpu6`). A host name must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$` and an alias or pattern of the
config. Every `ssh` call is an argument list (no local shell) with `BatchMode=yes`, `ConnectTimeout=10`,
`ServerAliveInterval=15`; the remote command is built with `shlex.quote` for every path.

**Install.** The running TraceHarness is packed as a wheel: built with `pip wheel --no-deps` from a checkout, or repacked from
the installed distribution's `RECORD`. It is cached locally by version and content hash, copied over the SSH connection into
`~/.traceharness-remote/<version>-<hash>/` (under `umask 077`), and installed into a venv there with pip (dependencies from
PyPI; rocco and gpu1 reach it). A marker file skips all of this when the same build is already there. An install is trusted
only when no one else could have changed it: every folder from `/` to its python is not a link, not writable by others
(unless sticky with the next one ours), and ours from home down; the start command checks this again right before it runs.
Requires Python 3.10+ on the machine.

**Run.** One `ssh` process per connection:
`ssh -L 127.0.0.1:<local port>:<socket> <host> <venv python> -m traceharness serve --uds <socket> --lab <folder>
--remote-label <host> --remote-back <local console URL>`. The helper listens on a Unix socket in a 0700 directory inside the
helper's folder in your home, so no other user of the machine can connect and no TCP port is opened there. It prints one ready line; the local
console waits for it, then sends the browser to `http://127.0.0.1:<local port>/`. The helper exits when its stdin closes, so
killing the ssh process (Disconnect, the local console stopping, a dropped network) stops it.

**Remote mode.** `--remote-label` puts the helper in remote mode:
- `/api/environment` adds `remote: { label, folder, back }` and gives these capabilities the new reason `remote_off`:
  run.local, run.container, run.native, run.experiments, judge.run, capture.local, settings.server_key, assistant.model,
  harness.save. The message: "{what} is off on another machine: there TraceHarness reads and adds datasets."
- The server refuses the matching routes itself (the console's display is not the check).
- Import paths must resolve inside the folder.

**Local console.** New routes, served only when not in remote mode: `GET /api/remote/hosts`, `POST /api/remote/check`
({host, folder} → Python version, whether the folder exists and is writable, its datasets, whether the helper must be
installed), `POST /api/remote/connect` (starts the steps in the background), `GET /api/remote/status`,
`POST /api/remote/disconnect`. Connections are stopped when the local console exits.

**Screens.**
- Top bar, before the status dot: a machine badge. Here: "This computer ▾" with *Connect to a machine…*. On the remote
  console: "rocco ▾" in the accent colour, with the folder and *Disconnect*.
- Connect dialog: host (list plus a typed name for a pattern), folder (default `~/traceharness-lab`), *Check* (shows the
  machine's Python, the datasets found and whether TraceHarness will be copied), then *Connect* with each step ticked:
  checking the machine, copying TraceHarness (first time), starting it, opening the tunnel.
- New workspace › Load existing data: *On another machine (SSH)* opens the same dialog.
- Disconnect on the remote console goes to `<back>#/rig/workspaces?disconnect=<id>`; the local console then stops that
  connection itself (a same-origin request).

**Command line.** `traceharness remote HOST [--folder PATH]` does the same, prints the address, and disconnects on Ctrl-C.

## Testing

Unit tests for the SSH config reader, host checks, command building and quoting, the wheel pack, remote-mode refusals,
`/api/environment` and the console's badge and dialog (API mocked). A stand-in `ssh` script runs the remote side locally so
the install and the ready line are tested without a network. End to end once by hand against rocco with a test folder.

## Left to the builder

Port choice for the local end (first free from 8810), the wording of step and error messages, the exact list of routes the
remote mode refuses (from the route table), and the layout of the dialog within the console's existing modal.
