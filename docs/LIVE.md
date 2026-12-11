# Live sessions

**Live**, in the top bar of the console, shows coding sessions while they are still being written.
A small sentinel on the machine where you code reads the session files and forwards each new line
to the console. Open a session to read its turns, tool calls, file edits, shell commands and token
counts as they arrive.

This is not the early-warning model. That model is **Harnesses › Sentinel**, and it scores a run
that TraceHarness already recorded. It is also not session capture. `traceharness capture` writes
private ledgers under `data/runs/captured/` and the console lists them under **New workspace ›
Record a new session**. The live sentinel does not write those ledgers. It posts events to the
console you point it at, and **Live** is the only page that shows them.

## What it forwards

| Source | What a live session shows |
|---|---|
| Claude Code | turns, tool calls and results, shell commands, file edits, token counts, timestamps |
| Codex | session and turn markers, messages, shell commands, file changes, token counts, timestamps |
| Qwen Code | turns, tool calls, token counts, timestamps |
| Cursor | messages and tool requests only. No tool results, tokens, model or timestamps — the file does not record them, and the sentinel does not invent them |
| agy | one status line when the conversation database changes. The full conversation is still imported by `traceharness capture` |

The sentinel starts at the end of each file and follows new lines. Pass `--from-start` to forward
what is already in the file. A file that stays quiet for two minutes (change it with `--quiet`) is
closed as completed. If the sentinel stops without closing, the console marks the session errored
with `no heartbeat` after two minutes; a later event from the same session makes it active again.

Known secret shapes (API keys, `Bearer` tokens, URL passwords, private keys) are redacted when the
event is stored. Redaction is pattern-based and cannot know every secret. The rest of a prompt or
a tool argument is the session, and it stays on the server you forwarded it to.

## On this computer

Start the console, then the sentinel. The sentinel reads a folder only after you confirm (`--yes`,
or typing `yes` at a terminal).

```bash
traceharness --no-browser
traceharness livesentinel --watch --allow-defaults --yes
```

`--allow-defaults` watches the usual folders that exist on this machine (`~/.claude/projects`,
`~/.codex/sessions`, `~/.qwen/projects`, `~/.gemini/antigravity-cli`, `~/.cursor/projects`) for
this start only. It does not change the capture allow-list. Without it, the sentinel uses that
allow-list, or the folders you pass:

```bash
traceharness livesentinel --watch --yes --path ~/.claude/projects --path /path/to/one/session.jsonl
```

`python -m traceharness.livesentinel` is the same command. `--once` does a single pass and prints
a JSON report. Open **http://127.0.0.1:8765** and choose **Live**.

## On another machine, over Tailscale

The console has no accounts. Anyone who can open it can read the sessions it has. Put it on a
Tailscale address you trust, not on the public internet, and set a token so only your sentinel
can add sessions.

On the machine that runs the console (its Tailscale name here is `lab`):

```bash
export TRACEHARNESS_LIVE_TOKEN="$(openssl rand -hex 32)"
export TRACEHARNESS_ALLOWED_HOSTS=lab.tailnet.ts.net
traceharness --host 100.x.y.z --no-browser
```

`--host` is the address the process listens on. `TRACEHARNESS_ALLOWED_HOSTS` is the `Host` header
a browser or the sentinel will send, which is the name in the URL. Use the machine's Tailscale
IP as `--host` (or `0.0.0.0` only if the host firewall already limits the port to the tailnet)
and the tailnet name as the allowed host. The default bind is `127.0.0.1`, which a sentinel on
another machine cannot reach.

On the machine where you code, with the same token:

```bash
export TRACEHARNESS_LIVE_TOKEN=...    # the same value, not on the command line
traceharness livesentinel --watch --allow-defaults --yes \
    --server http://lab.tailnet.ts.net:8765
```

Then open `http://lab.tailnet.ts.net:8765` in the browser and choose **Live**. The page polls the
session list and opens a Server-Sent Events stream for the session you are reading, so a new turn
shows up without reloading.

## Where sessions are stored

Each session is a folder under `data/live_sessions/<id>/` of the console's lab root: `meta.json`
(status, source, title, token totals) and `events.jsonl` (one event per line). Status is `active`,
`completed` or `errored`. The folder is not a dataset and does not appear under New workspace.

`TRACEHARNESS_LIVE_ROOT` points the store somewhere else. `TRACEHARNESS_LIVE_IDLE` is the silence,
in seconds, after which an active session is marked `no heartbeat` (default 120).

## HTTP

| | |
|---|---|
| `POST /api/live-sessions` | open a session |
| `POST /api/live-sessions/{id}/events` | append a batch |
| `POST /api/live-sessions/{id}/heartbeat` | the file is still open and quiet |
| `POST /api/live-sessions/{id}/close` | `{"status": "completed"}` or `{"status": "errored", "error": "..."}` |
| `GET /api/live-sessions` | list, active first |
| `GET /api/live-sessions/{id}` | one session and its events (`?since=` resumes) |
| `GET /api/live-sessions/{id}/stream` | Server-Sent Events; `event: end` when the session closes |

When `TRACEHARNESS_LIVE_TOKEN` is set, the POSTs must send `Authorization: Bearer <token>`.
Reads use the same host allow-list as the rest of the console.
