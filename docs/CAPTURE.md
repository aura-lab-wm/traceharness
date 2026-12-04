# Capture: record, export, import

TraceHarness capture is local. It reads coding-agent session files on your machine, turns each session
into a ledger under `data/runs/captured/` of your lab, and the local console (`traceharness serve`, **Add
data › Session capture**) lists them. Captured runs are private: they are hidden from the dataset listings
and from every console export, and each console request for them has to ask by name. There is no sign-in
and nothing is uploaded; to move sessions to another machine you export a zip and import it there.

## What each source records

| source | session files read | tool calls and results | tokens and cost | model | timestamps |
|---|---|---|---|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl` | yes, joined by call id | yes, with cache reads and writes | yes | yes |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` | yes, joined by call id | yes, with cache reads | yes | yes |
| Qwen Code | `~/.qwen/projects/**/chats/**/*.jsonl` | yes, joined by call id | yes, with cache reads | yes | yes |
| agy (Antigravity CLI) | `~/.gemini/antigravity-cli/**/conversations/*.db` | yes, joined by call id | yes, with cache reads | yes | yes |
| Cursor (partial) | `~/.cursor/projects/**/agent-transcripts/*/*.jsonl` | requests only: no results, no exit status | **no** (null, never 0) | **no** (`unknown`) | **no** |

- **Tokens mean the same thing for every source.** `input_tokens` is the uncached prompt; cache reads
  and writes are counted separately, and each prompt token is priced once. Codex and Qwen report the
  cache inside their input count, so capture subtracts it.
- **Cursor** records messages and the model's tool requests and nothing else. Its runs count as
  `unmeasured_runs` and stay out of every token and cost total, and whether a Cursor session is still
  open is judged by its file's modification time.
- **Subagents.** Claude Code writes a subagent's conversation to `<session>/subagents/agent-<id>.jsonl`.
  It is captured as a run folder, linked to its parent session's runs in `captured/identity.json`
  (`parent_session_id`, `parent_runs` on the child, `subagents` on the parent) and kept out of
  `index.jsonl`, so it is not counted as a run of its own; its tokens are not in the totals. Qwen
  (`subagents/`) and Cursor (`agent-transcripts/<id>/subagents/`) child transcripts are not read.
- **Resumes.** A resumed session copies its parent's conversation into a new file. The longer run
  supersedes the shorter (`identity.json`), and only the superseding run is in `index.jsonl`, so that
  work is counted once. A fork (two runs that share a beginning and then differ) keeps both runs.

## Local capture

```sh
traceharness capture --allow-defaults --backfill                      # first time: every agent's usual folder, once
traceharness capture --backfill --path /path/to/session-directory      # one folder, once, then exit
traceharness capture --watch                                           # stay up and follow the allow-list
traceharness capture --pause | --resume | --nudge                      # control a running watcher
```

`python -m traceharness.capture ...` is the same command. A first run on a large machine: `--backfill`
once, then `--seed-cursors` so `--watch` does not read the same corpus again. `--print-launchd` and
`--print-menubar-agent` print a LaunchAgent (nothing is installed); on macOS the terminal needs Full Disk
Access to read some session stores. `--sweep` and `--prune-orphans` report (and with `--apply` clean up)
crash debris and runs whose source is gone. Optional local gzip copies of the sources are kept unless
you pass `--no-archive`.

What `--backfill` prints (one JSON report; exit 1 if any source failed, exit 2 if another writer holds
the lab or the command was refused):

```json
{
  "archived": 0,
  "by_source": {
    "claude_code": 1
  },
  "cache_creation_input_tokens": 1500,
  "cache_read_input_tokens": 130000,
  "closed_new": 1,
  "closed_updated": 0,
  "cost_usd": 0.08194,
  "errors": [],
  "files": 1,
  "forks": 0,
  "future_timestamps": 0,
  "input_tokens": 13,
  "lab_runs_root": "/path/to/lab/data/runs",
  "lines_added": 1,
  "lines_removed": 1,
  "models": {
    "claude-opus-5": 1
  },
  "open": 0,
  "output_tokens": 300,
  "runs": 1,
  "subagent_runs": 0,
  "superseded": 0,
  "unknown_record_types": {},
  "unmeasured_runs": 0,
  "unpriced_models": [],
  "unreadable_folders": 0
}
```

### The allow-list

Only folders on the allow-list are read, or `--path DIR` for one invocation. The list lives in
`~/.traceharness/capture.json` (`TRACEHARNESS_CAPTURE_CONFIG` overrides the location):

```json
{
  "paths": ["~/.claude/projects", "/Users/me/work/agent-sessions"],
  "changes": [{"at": "2026-11-27T10:00:00+00:00", "via": "cli", "old": [], "new": ["~/.claude/projects"]}],
  "consent": {"given_at": "2026-11-27T10:00:05+00:00", "how": "terminal"}
}
```

`paths` holds folders (or single session files); `~` is expanded when the list is read and paths are
compared after resolving links. `changes` keeps the last 20 edits, old and new list, and whether they came
from the command line or the console. A missing or malformed file allows nothing. Writers:

```sh
traceharness capture --allow-defaults          # add every agent's usual folder on this computer (table above)
traceharness capture --allow DIR [--allow DIR] # add folders; they must exist
traceharness capture --disallow DIR            # remove one
traceharness capture --allowed                 # print the list, with which entries exist
```

`--allow`, `--allow-defaults` and `--disallow` may lead a `--backfill` or `--watch`, so
`traceharness capture --allow-defaults --backfill` works on a fresh install. The console reads the list
(`GET /api/capture/allowlist`, and `allowlist` in `GET /api/capture/status`) and can change it (`POST
/api/capture/allowlist` with `{"add": [...], "remove": [...], "defaults": true}`), but it may only add a
folder that exists inside your home folder and is an agent's session folder or a folder below one. The
root, your home folder, a folder that holds a session folder, links that lead elsewhere, and sensitive
folders (`~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/gcloud`, keychains, ...) are refused; a broader folder
is added from a terminal. The console may remove any entry. When the server is reachable beyond
loopback, the console's capture writes (allow-list and pause/resume/nudge) need the same `X-Pause-Token`
as the pause routes.

A `--path` that does not exist stops the command (exit 2) before anything is read. An allow-listed folder
that cannot be read, or that is missing and is not one of the default folders above, is an error in the
report (exit 1) and in the watcher's error count, and the watcher's log names it once. A default folder
whose tool never ran stays quietly empty. A folder *below* a root that cannot be entered is counted in
`unreadable_folders` and does not fail the pass. A file under agy's `conversations/` that is not a
readable conversation database is an error.

### Consent

`--watch` and `--backfill` start only with a yes. At a terminal they list the folders they will read and
where the runs go, and ask you to type `yes`; that
answer is recorded under `consent` in `capture.json`. With no terminal to ask (a pipe, `/dev/null`, cron,
an agent) they need `--yes` for that start, or a yes recorded earlier; otherwise they exit 2 and read
nothing. The LaunchAgent `--print-launchd` prints carries `--yes`: installing it is the yes. The console
cannot give this answer.

### Live runs

A session becomes a run as soon as it is captured. While it is still active (its last activity is newer
than `--gap-minutes`, default 30) it is **open**: its row in `index.jsonl` has `"open": true` and its
`last_ts`, it is also listed in `captured/inflight.json`, and the watcher rewrites the row as the session
grows. Once it has been quiet for the gap, the next pass removes the mark (`closed_new` in the report).
A run list therefore shows a live session within one `--interval` (default 60 s; the command the
console's Record door gives uses `--interval 5`) of its first write. A
last activity more than five minutes in the future (a clock that is ahead) is replaced by the source
file's modification time and counted in `future_timestamps`, so such a run closes one gap after its last
write instead of on that future date.

## Export

```sh
traceharness capture export --out sessions.zip [--source NAME ...] [--since DATE] [--lab DIR]
```

Writes the sessions already captured in the lab to `sessions.zip` (mode 0600, refuses to overwrite).
`--source` (repeatable) keeps one agent's sessions; `--since 2026-11-01` keeps sessions that ended on or
after that date. Nothing is read from the original session folders and nothing is sent anywhere. Each run
keeps the lab's own index row, so an open run is exported open; a run the lab does not index (superseded,
a subagent) travels without one. Crash debris (`<run>.tmp-<pid>/`, `<run>.old-<pid>/`) is never exported.

Contents:

| member | what |
|---|---|
| `manifest.json` | `format` `traceharness-capture-export`, `version` (1, or 2 when `identity.json` is present), `created_at`, `redaction_version`, `sources`, `runs`, and one `files` entry per member with `sha256` and `size` |
| `index.jsonl` | the dataset-index rows of the exported runs |
| `identity.json` | resume, fork and subagent links among the exported runs (only when there are any) |
| `runs/<run_id>/summary.json`, `ledger.jsonl`, `patch.diff` | one folder per session |

Redaction is applied to every string in the summary, ledger, index rows and patch before anything is
written: known API keys and tokens (Anthropic, OpenAI, OpenRouter, GitHub, AWS, Google, Slack, Supabase,
Stripe, Hugging Face, npm, TraceHarness), JWTs, `Bearer` tokens, URL `user:password` segments, private-key
blocks, `password=`/`secret=`/`api_key=` values, and values under keys such as `password`, `secret`,
`token`, `authorization`. A line the redactor does not change keeps its original bytes. Redaction is
pattern-based: a password written as prose or an unusual token shape passes through, so read an export
before sharing it.

## Import

```sh
traceharness capture import sessions.zip [--lab DIR] [--refresh]
traceharness import sessions.zip [--refresh]   # the same, chosen by file type
```

Import treats the zip as untrusted. The archive is read into memory and verified completely before the
first byte is written; nothing in it is executed, and no member name is used as a path. It is refused,
with the reason and "Nothing was written", when:

- the manifest is missing, is not this format, or has a version this TraceHarness does not know;
- a member name contains `..`, a leading `/`, a backslash, a drive prefix, a NUL, or is not exactly
  `manifest.json`, `index.jsonl`, `identity.json` or `runs/<id>/{summary.json,ledger.jsonl,patch.diff}`;
- two members share a name (also ignoring case), or a member is not listed in the manifest;
- a member is a symlink, directory, other special file, or is encrypted;
- a member exceeds 64 MiB (checked on the header and again on the bytes actually decompressed), the
  archive has too many members, or would expand past 2 GiB;
- a member's size or SHA-256 differs from the manifest (tampered or damaged);
- a summary does not name its own run, a ledger line is not JSON, or a run has an unknown source;
- a summary does not add up to its ledger (steps are its chat spans, tokens and cost their sums), an
  index row disagrees with its summary, the manifest's run list does not name exactly the runs in the
  archive, or `identity.json` links a run the archive does not hold. The hashes catch damage; these
  catch an edit whose hashes were recomputed. An export is not signed, so a run forged consistently in
  all three is not detected.

A run already present in the lab is left as it is unless the archive's copy strictly extends it: the
same ledger spans byte for byte, then more (a run that grew, or an open run that has since closed). Then
it is replaced whole, and its index row is rebuilt from what was written, with steps counted from its
ledger. A copy that differs in any other way is kept out and reported ("differs from the run in this lab;
not replaced"); `--refresh` replaces it anyway. The lab's own index row is never dropped because an
archive left it out. Imported sessions appear in the console exactly like captured ones. Import takes the same single-writer lock as the watcher: if it says another
writer holds the lab, run `traceharness capture --pause` and retry.
