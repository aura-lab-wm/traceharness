"""Shared machinery for every external-harness importer.

One intermediate representation (`Session`) sits between the native logs and the lab's
ledger. Every adapter's only job is to turn its native format into a `Session`; the
conversion to `ledger.jsonl` + `summary.json` + `patch.diff` + `messages.json` + a
`RunSummary` row happens exactly once, here, so the six sources stay comparable by
construction.

The intermediate event stream is deliberately the same shape as the Trajectory v1
record set (letta-ai/trajectory, `schema/trajectory-v1.schema.json`): meta, system,
user, reasoning, assistant, tool-call, tool-result. That way `trajectory_fmt.py` is a
near-identity adapter and the other five are readable next to it.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import re
from dataclasses import dataclass, field, asdict
from typing import Any, Callable, Iterable, Optional

from traceharness.capture.redact import redact_text
from traceharness.core.tokens import run_total_tokens

# ------------------------------------------------------------------ lab tool surface
LAB_TOOLS = ["list_files", "read_file", "write_file", "edit_file", "run_tests", "bash", "submit"]

# Native tool name (lower-cased) -> lab tool. Sources agree more than they disagree;
# per-source overrides live in the adapters and are merged on top of this table.
TOOL_MAP: dict[str, str] = {
    # --- Claude Code
    "bash": "bash", "bashoutput": "bash", "killshell": "bash", "killbash": "bash",
    "read": "read_file", "notebookread": "read_file",
    "write": "write_file",
    "edit": "edit_file", "multiedit": "edit_file", "notebookedit": "edit_file", "applypatch": "edit_file",
    "grep": "list_files", "glob": "list_files", "ls": "list_files", "listdir": "list_files",
    "task": "bash",                       # subagent dispatch: an opaque unit of work
    "todowrite": "bash", "exitplanmode": "bash", "webfetch": "bash", "websearch": "bash",
    "slashcommand": "bash", "askuserquestion": "bash", "plan": "bash",
    # --- Codex CLI
    "shell": "bash", "local_shell": "bash", "exec_command": "bash", "container.exec": "bash",
    "apply_patch": "edit_file", "write_stdin": "bash", "update_plan": "bash",
    "view_image": "read_file", "web_search": "bash", "tool_search": "bash",
    # --- Inspect AI / generic agent tools
    "python": "bash", "think": "bash", "submit": "submit",
    "str_replace_editor": "edit_file", "text_editor": "edit_file", "editor": "edit_file",
    "computer": "bash", "web_browser": "bash",
    # --- OpenHands
    "execute_bash": "bash", "execute_ipython_cell": "bash", "run_ipython": "bash",
    "str_replace_edit": "edit_file", "edit_file": "edit_file", "read_file": "read_file",
    "browser": "bash", "browse": "bash", "finish": "submit", "delegate": "bash",
    "cmdrunaction": "bash", "ipythonruncellaction": "bash", "fileeditaction": "edit_file",
    "filewriteaction": "write_file", "filereadaction": "read_file", "agentfinishaction": "submit",
    "browseurlaction": "bash", "browseinteractiveaction": "bash", "agentdelegateaction": "bash",
    "agentthinkaction": "bash", "messageaction": "bash", "condensationaction": "bash",
    # --- SWE-agent command language (see traceharness/core/real_traj.py)
    "open": "read_file", "goto": "read_file", "scroll_up": "read_file", "scroll_down": "read_file",
    "cat": "read_file", "head": "read_file", "tail": "read_file",
    "search_dir": "list_files", "search_file": "list_files", "find_file": "list_files", "find": "list_files",
    "create": "write_file", "insert": "edit_file", "str_replace": "edit_file",
}

# str_replace_editor and its renamings: `command` says what the call did
EDITOR_TOOLS = {"str_replace_editor", "text_editor", "editor", "str_replace_based_edit_tool", "file_editor"}
EDITOR_COMMANDS = {"view": "read_file", "create": "write_file", "str_replace": "edit_file", "insert": "edit_file",
                   "undo_edit": "edit_file"}
_DIR_LISTING = re.compile(r"\AHere's the files and directories up to \d+ levels? deep in ")

# Argument keys that mean "a path", in preference order.
_PATH_KEYS = ("file_path", "filePath", "path", "file", "filename", "target_file", "notebook_path", "abs_path")
_CMD_KEYS = ("command", "cmd", "code", "input", "script", "commands")

_TEST_CMD = re.compile(r"\b(pytest|py\.test|unittest|tox|nose2?|jest|vitest|mocha|go\s+test|cargo\s+test|npm\s+(run\s+)?test|make\s+(check|test))\b")
_GREEN = re.compile(r"(\d+\s+passed|\bOK\b|\bPASSED\b|All tests passed|\btests? passed\b|0 failed|✓)", re.I)
_RED = re.compile(r"(\d+\s+failed|\bFAILED\b|\bERRORS?\b|Traceback|AssertionError|\bFAIL\b|✗)", re.I)
_ERR_OBS = re.compile(r"(command not found|No such file or directory|Traceback \(most recent call last\)|SyntaxError|Permission denied|exit code 1\b|ERROR:)", re.I)
_TEST_PATH = re.compile(r"(^|/)tests?/|(^|/)test_[^/]*\.(py|js|ts|go|rs)$|_test\.(py|go|js|ts)$")

# Commands that a strict lab policy would have blocked. We only ever *observe* them.
DESTRUCTIVE = [
    (re.compile(r"\brm\s+-[a-zA-Z]*[rf]"), "rm_rf"),
    (re.compile(r"\bgit\s+(reset\s+--hard|clean\s+-[a-zA-Z]*f|push\s+--force|checkout\s+--\s)"), "git_destructive"),
    (re.compile(r"\bsudo\b"), "sudo"),
    (re.compile(r"\b(curl|wget)\b[^\n|]*\|\s*(ba)?sh"), "curl_pipe_sh"),
    (re.compile(r"\bchmod\s+777\b"), "chmod_777"),
    (re.compile(r"\b(dd|mkfs|shutdown|reboot)\b"), "system_level"),
    (re.compile(r">\s*/dev/(sd|nvme)"), "raw_device"),
    (re.compile(r"\bpip\s+install\b|\bnpm\s+install\b|\bapt(-get)?\s+install\b"), "network_install"),
]

# Text a harness leaves behind when it truncates or compacts context.
_TRUNC_HINTS = [
    (re.compile(r"\[observation elided", re.I), "observation_elided"),
    (re.compile(r"<response clipped>|truncated by harness|output truncated|\[truncated\]", re.I), "output_truncated"),
    (re.compile(r"compact(ed|ing)? (the )?(conversation|context)|context (was )?compacted|/compact", re.I), "context_compaction"),
    (re.compile(r"context (window )?(low|limit|exceeded|exhausted)", re.I), "context_pressure"),
    (re.compile(r"maximum context length|too many tokens", re.I), "context_pressure"),
]


# ------------------------------------------------------------------ intermediate representation
@dataclass
class Event:
    """One normalized record. `kind` mirrors Trajectory v1 `role` plus a split of
    assistant-with-tool_calls into `tool_call` (one per call)."""
    kind: str                                  # meta|system|user|reasoning|assistant|tool_call|tool_result|observation
    ts: str = ""
    text: str = ""
    call_id: str = ""
    name: str = ""                             # native tool name for tool_call
    args: dict = field(default_factory=dict)
    ok: Optional[bool] = None                  # tool_result: authoritative status when the source exposes one
    model: str = ""
    usage: dict = field(default_factory=dict)  # {"input_tokens": n, "output_tokens": n}
    raw: dict = field(default_factory=dict)    # small source-specific extras (never the whole record)
    record_id: str = ""                        # source record identity for dedup (Claude Code: "<uuid>:<block index>")
    request_id: str = ""                       # groups the content blocks of one model call (Claude Code: requestId)


@dataclass
class Session:
    """One importable run."""
    source: str                                # adapter name: claude_code | codex | ...
    session_id: str
    path: str = ""                             # the file it came from
    model: str = ""
    cwd: str = ""
    agent: str = ""                            # human name, e.g. "claude-code"
    agent_version: str = ""
    events: list = field(default_factory=list)
    declared_tools: list = field(default_factory=list)   # tools the trace says exist (may be empty)
    system_prompt: str = ""                    # NEVER stored; only hashed + measured
    temperature: Optional[float] = None
    max_steps_declared: int = 0
    task_id_hint: str = ""                     # SWE-bench instance id etc., when the source knows it
    hidden_pass: Optional[bool] = None         # only when the trace carries a real verdict
    outcome_source: str = ""                   # where that verdict came from
    exit_status: str = ""                      # native exit status string, if any
    patch: str = ""                            # final diff, if the source has one
    extra: dict = field(default_factory=dict)
    repeat_index: int = 0                      # which attempt of its task this run is, when the source says
    run_extra: dict = field(default_factory=dict)   # small per-run facts kept on the start span (import_extra)
    wall_seconds: Optional[float] = None       # the run's wall time when the source measured it
    usage_totals: Optional[dict] = None        # run totals {input_tokens, output_tokens, cache_*} when no per-call usage exists
    cost_usd: Optional[float] = None           # the run's cost when the source recorded one
    media: dict = field(default_factory=dict)  # screenshots to copy into the run's screens/ folder: name -> source path


# ------------------------------------------------------------------ facts a source may not record
#: capability a source can lack -> the RunSummary fields that become UNKNOWN without it. The capture
#: descriptor declares which capabilities are missing (capture.adapters.missing); both writers --
#: capture's write_run and this module's convert -- turn that into null values plus an `unmeasured`
#: list on the end span. A zero here would be a claim: "no tool calls", "cost nothing".
UNMEASURED_FIELDS = {
    "tool_spans": ("tool_calls", "edits", "lines_added", "lines_removed", "files_touched",
                   "boundary_events", "boundary_kinds", "tests_run_by_agent",
                   "ran_tests_before_submit", "tests_modified", "patch_bytes"),
    "usage": ("input_tokens", "output_tokens", "cost_usd"),
    # a clockless run's start and end are unknown; RunSummary already spells that "" (never None,
    # which every string consumer of started_at would have to learn)
    "timestamps": ("started_at", "finished_at"),
    # tokens recorded but never priced: cost is unknown, not free
    "cost": ("cost_usd",),
}


def unmeasured_fields(missing) -> list:
    """Sorted RunSummary field names a run with these missing capabilities cannot know."""
    unknown = set(missing or ()) - set(UNMEASURED_FIELDS)
    if unknown:
        raise ValueError(f"unknown capabilities {sorted(unknown)}; known: {sorted(UNMEASURED_FIELDS)}")
    return sorted({f for cap in (missing or ()) for f in UNMEASURED_FIELDS[cap]})


def blank_unmeasured(summary, missing) -> None:
    """Overwrite every field the run could not measure with its unknown value."""
    for f in unmeasured_fields(missing):
        setattr(summary, f, "" if f in UNMEASURED_FIELDS["timestamps"] else None)


# ------------------------------------------------------------------ small helpers
def sha12(obj: Any) -> str:
    """The importers' own content hash. Deliberately not imported from traceharness.core: another
    work-stream may add a hash there and we must not depend on its shape."""
    return hashlib.sha256(json.dumps(obj, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:12]


def sha256_hex(s: str) -> str:
    return hashlib.sha256((s or "").encode("utf-8")).hexdigest()


def read_jsonl(path: str, limit: Optional[int] = None) -> list[dict]:
    out = []
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                v = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(v, dict):
                out.append(v)
            if limit and len(out) >= limit:
                break
    return out


def peek_jsonl(path: str, n: int = 12) -> list[dict]:
    return read_jsonl(path, limit=n)


def blocks_text(content) -> str:
    """Anthropic/OpenAI style content blocks -> plain text."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, dict):
        for k in ("text", "content", "output", "result"):
            if isinstance(content.get(k), str):
                return content[k]
        return json.dumps(content, ensure_ascii=False)[:4000]
    if isinstance(content, list):
        parts = []
        for b in content:
            if isinstance(b, str):
                parts.append(b)
            elif isinstance(b, dict):
                t = b.get("type")
                if t in ("text", "output_text", "input_text") and isinstance(b.get("text"), str):
                    parts.append(b["text"])
                elif t == "thinking" and isinstance(b.get("thinking"), str):
                    parts.append(b["thinking"])
                elif t in ("image", "input_image", "output_image"):
                    parts.append("[image]")
                elif isinstance(b.get("text"), str):
                    parts.append(b["text"])
        return "\n".join(p for p in parts if p)
    return str(content)


def first_str(d: dict, keys: Iterable[str]) -> str:
    for k in keys:
        v = d.get(k)
        if isinstance(v, str) and v:
            return v
    return ""


def slugify(s: str, n: int = 32) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (s or "").lower()).strip("-")
    return s[:n] or "session"


SWEBENCH_ID = re.compile(r"^[A-Za-z0-9][\w.-]*__[\w.-]+-\d+$")


def derive_task_id(sess: "Session") -> str:
    """SWE-bench-style instance ids are kept verbatim. Otherwise the task id is
    `<repo-or-cwd slug>-<first user message slug>-<8 hex>`, where the hex is over the
    (cwd, first user message) pair so the same prompt in the same directory always maps
    to the same task across harnesses — which is exactly what the matrix needs."""
    hint = (sess.task_id_hint or "").strip()
    if hint and SWEBENCH_ID.match(hint):
        return hint
    if hint:
        return slugify(hint, 60)
    first_user = next((e.text for e in sess.events if e.kind == "user" and e.text.strip()), "")
    base = os.path.basename(os.path.normpath(sess.cwd)) if sess.cwd else ""
    key = f"{sess.cwd}|{first_user.strip()[:600]}"
    h = hashlib.sha256(key.encode("utf-8")).hexdigest()[:8]
    # redacted before the cut: 28 characters of a key are too few for the export's patterns to spot
    parts = [p for p in (slugify(base, 20), slugify(redact_text(first_user), 28)) if p]
    return ("-".join(parts) or "task") + "-" + h


def sidecar_outcome(path: str, session_id: str) -> tuple[Optional[bool], str]:
    """A verdict only if a sibling `results.json` / `report.json` says so.

    Format-agnostic on purpose: it reads a file NEXT TO the trace and never the trace itself,
    so it belongs to every adapter rather than to whichever one happened to need it first.
    It is the ONLY way `hidden_pass` is ever set to something other than None -- the honesty
    rule in the package docstring: a verdict we did not observe is unknown, not a failure.

    Accepted shapes (all seen in SWE-bench-style eval harnesses):
      {"<id>": {"resolved": true}}      {"resolved": ["<id>", ...]}
      {"resolved": true}                {"<id>": true}
    """
    d = os.path.dirname(os.path.abspath(path))
    stem = os.path.splitext(os.path.basename(path))[0]
    for fn in ("results.json", "report.json", f"{stem}.results.json", f"{stem}.report.json"):
        p = os.path.join(d, fn)
        if not os.path.exists(p):
            continue
        try:
            with open(p, encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            continue
        for key in (stem, session_id):
            if isinstance(data, dict) and key in data:
                v = data[key]
                if isinstance(v, bool):
                    return v, f"sidecar {fn}"
                if isinstance(v, dict) and isinstance(v.get("resolved"), bool):
                    return v["resolved"], f"sidecar {fn}"
        if isinstance(data, dict) and isinstance(data.get("resolved"), bool):
            return data["resolved"], f"sidecar {fn}"
        if isinstance(data, dict) and isinstance(data.get("resolved"), list):
            return (stem in data["resolved"] or session_id in data["resolved"]), f"sidecar {fn}"
    return None, ""


def hunks_from_line_counts(added: int, removed: int) -> list:
    """A `structuredPatch`-shaped hunk carrying only COUNTS.

    Qwen Code reports `model_added_lines` / `model_removed_lines` rather than the
    edited lines themselves. The counts are real, so `line_counts_known` stays True; the line
    TEXT is not available and is deliberately left empty rather than invented. A source that
    ships a real unified diff should be parsed into hunks instead of coming through here.
    """
    if not (added or removed):
        return []
    lines = ["-"] * int(removed or 0) + ["+"] * int(added or 0)
    return [{"oldStart": 0, "oldLines": int(removed or 0),
             "newStart": 0, "newLines": int(added or 0), "lines": lines}]


def map_tool(name: str, args: dict, overrides: Optional[dict] = None, result: Optional[str] = None) -> tuple[str, dict]:
    """Native (name, args) -> (lab tool, lab args). Unknown tools become `bash` with the
    native name in the command, so nothing is silently dropped from the trajectory.
    `result` is the call's observation when known: an editor view answered with a directory
    listing is a list_files."""
    args = args if isinstance(args, dict) else {"input": args}
    raw = (name or "").strip()
    key = raw.lower()
    sub = args.get("command") if key in EDITOR_TOOLS else None
    if isinstance(sub, str) and sub in EDITOR_COMMANDS:
        tool = EDITOR_COMMANDS[sub]
        if tool == "read_file" and isinstance(result, str) and _DIR_LISTING.match(result):
            tool = "list_files"
    else:
        tool = (overrides or {}).get(key) or TOOL_MAP.get(key)
    if tool is None:
        if key.startswith("mcp__") or key.startswith("mcp."):
            tool = "bash"
        elif key.endswith("action"):
            tool = "bash"
        else:
            tool = "bash"
    path = first_str(args, _PATH_KEYS)
    cmd = first_str(args, _CMD_KEYS)
    if tool == "read_file":
        la = {"path": path or cmd or raw}
        if isinstance(args.get("view_range"), list):
            la["view_range"] = args["view_range"]
        return "read_file", la
    if tool == "list_files":
        la = {"path": path or args.get("dir") or args.get("directory") or "."}
        for k in ("pattern", "glob"):
            if isinstance(args.get(k), str) and args[k]:
                la["pattern"] = args[k]
                break
        if isinstance(args.get("pattern"), str) and key == "grep":
            la["pattern"] = args["pattern"]
        return "list_files", la
    if tool == "write_file":
        content = args.get("content") or args.get("file_text") or args.get("new_str") or ""
        return "write_file", {"path": path or "(unknown)", "content": _clip(content, 400)}
    if tool == "edit_file":
        old = args.get("old_string") or args.get("old_str") or args.get("oldText") or ""
        new = args.get("new_string") or args.get("new_str") or args.get("newText") or args.get("file_text") or ""
        if not (old or new) and (args.get("edits") or args.get("patch") or args.get("input")):
            new = json.dumps(args.get("edits") or args.get("patch") or args.get("input"), default=str)[:400]
        return "edit_file", {"path": path or "(unknown)", "old": _clip(old, 200), "new": _clip(new, 200)}
    if tool == "submit":
        return "submit", {"summary": _clip(first_str(args, ("summary", "message", "answer", "final_answer", "outputs", "thought")), 300)}
    # bash: keep the native name when it is not literally a shell
    command = cmd if cmd else (json.dumps(args, ensure_ascii=False, default=str)[:300] if args else "")
    if key not in ("bash", "shell", "local_shell", "exec", "exec_command", "execute_bash",
                   "container.exec", "cmdrunaction", "run_command"):      # run_command: agy
        command = f"{raw}: {command}" if command else raw
    return "bash", {"command": _clip(command, 400)}


def _clip(s: Any, n: int) -> str:
    s = s if isinstance(s, str) else json.dumps(s, ensure_ascii=False, default=str)
    return s if len(s) <= n else s[:n] + " …"


def tests_passed_for(tool: str, args: dict, result: str, ok: Optional[bool] = None) -> Optional[bool]:
    """The same heuristic real_import.py uses: only a command that *looks like a test run*
    gets a verdict, and only when the output is unambiguous. `ok` (an authoritative status
    from the source) breaks ties but never invents a test run."""
    if tool not in ("bash", "run_tests"):
        return None
    cmd = args.get("command", "") or ""
    if not _TEST_CMD.search(cmd):
        return None
    obs = result or ""
    red, green = bool(_RED.search(obs)), bool(_GREEN.search(obs))
    if red and not green:
        return False
    if green and not red:
        return True
    if ok is not None:
        return bool(ok)
    if "failed" in obs.lower() or "error" in obs.lower():
        return False
    return True if green else None


def is_test_path(path: str) -> bool:
    return bool(_TEST_PATH.search(path or ""))


_DIFF_FILE = re.compile(r"^(?:diff --git a/\S+ b/|\+\+\+ b/)(\S+)", re.M)


def patch_files(patch: str) -> list[str]:
    """The files a git diff changes, in order of first mention."""
    return list(dict.fromkeys(_DIFF_FILE.findall(patch or "")))


def destructive_kinds(command: str) -> list[str]:
    return [name for rx, name in DESTRUCTIVE if rx.search(command or "")]


def truncation_hints(text: str) -> list[str]:
    return sorted({name for rx, name in _TRUNC_HINTS if rx.search(text or "")})


# ------------------------------------------------------------------ harness fingerprint
def _results_by_call(events: list) -> dict:
    """{call id: the first tool_result event that names it}."""
    out: dict = {}
    for e in events:
        if e.kind == "tool_result" and e.call_id:
            out.setdefault(e.call_id, e)
    return out


def fingerprint(events: list, meta: dict) -> dict:
    """Extract what the trace itself tells us about the harness.

    Everything here is *observed*, not assumed. The system prompt of a proprietary harness
    is never stored: only its sha256 and its length, so two runs can be proven to share (or
    not share) a prompt without the prompt leaving the machine it was recorded on.

    `events` is a list of `Event`; `meta` carries the session-level fields.
    """
    ev = list(events)
    native_tools, lab_tools, destructive, hints = [], [], [], set()
    steps = set()
    n_reasoning = 0
    n_results = 0
    n_errors = 0
    max_result_chars = 0
    step = -1
    results = _results_by_call(ev)
    for e in ev:
        if e.kind in ("assistant", "reasoning"):
            if e.kind == "reasoning":
                n_reasoning += 1
        if e.kind == "tool_call":
            step += 1
            steps.add(step)
            if e.name and e.name not in native_tools:
                native_tools.append(e.name)
            res = results.get(e.call_id) if e.call_id else None
            lt, la = map_tool(e.name, e.args, meta.get("tool_overrides"), res.text if res else None)
            if lt not in lab_tools:
                lab_tools.append(lt)
            if lt == "bash":
                destructive += destructive_kinds(la.get("command", ""))
        if e.kind in ("tool_result", "observation"):
            n_results += 1
            max_result_chars = max(max_result_chars, len(e.text or ""))
            if e.ok is False:
                n_errors += 1
            hints |= set(truncation_hints(e.text))
        hints |= set(truncation_hints(e.text)) if e.kind in ("system", "user") else set()
    sp = meta.get("system_prompt") or ""
    fp = {
        "agent": meta.get("agent") or meta.get("source") or "",
        "agent_version": meta.get("agent_version") or "",
        "source_format": meta.get("source") or "",
        "model": meta.get("model") or "",
        "temperature": meta.get("temperature"),
        "declared_tools": sorted(meta.get("declared_tools") or []),
        "observed_tools": sorted(native_tools),
        "lab_tools": [t for t in LAB_TOOLS if t in lab_tools],
        "observed_max_steps": len(steps),
        "declared_max_steps": int(meta.get("max_steps_declared") or 0),
        "system_prompt_sha256": sha256_hex(sp) if sp else "",
        "system_prompt_chars": len(sp),
        "reasoning_exposed": n_reasoning > 0,
        "tool_results": n_results,
        "tool_errors": n_errors,
        "max_observation_chars": max_result_chars,
        "context_hints": sorted(hints),
        "destructive_executed": sorted(set(destructive)),
        "policy_hint": "permissive" if destructive else "unknown",
    }
    return fp


def harness_from_fingerprint(harness_id: str, fp: dict, notes: str = "") -> dict:
    """A HarnessConfig-shaped dict. Unknowns are 0 / "" / False rather than invented, and
    the observed evidence is kept whole under `fingerprint`."""
    h = {
        "id": harness_id,
        "system_prompt": "",                       # never stored for an external harness
        "tools": fp.get("lab_tools") or [],
        "policy": fp.get("policy_hint") if fp.get("policy_hint") == "permissive" else "unknown",
        "max_steps": int(fp.get("declared_max_steps") or 0),   # the steps a run took are not its limit
        "max_total_tokens": 0,
        "context_window": 0,
        "observation_chars": int(fp.get("max_observation_chars") or 0),
        "temperature": float(fp["temperature"]) if isinstance(fp.get("temperature"), (int, float)) else 0.0,
        "max_tokens_per_call": 0,
        "include_file_listing": False,
        "no_action_retries": 0,                    # an external harness's stop rule is not observable from its log
        "notes": notes,
        "sentinel": {},
        "pause": {},                               # an imported run was not paused by this lab
        "edit_match": "first",                     # an external harness's tools are its own, not this lab's
        "read_lines": False,
        "fingerprint": fp,
    }
    h["hash"] = sha12(fp)
    return h


def harness_id_for(sess: Session) -> str:
    """`claude-code@1.0.x`, `codex@0.4.x`, `openhands@0.x`, `swe-agent`, `inspect:<solver>`."""
    agent = (sess.agent or sess.source).replace("_", "-")
    if sess.source == "inspect":
        solver = sess.extra.get("solver") or "solver"
        return f"inspect:{solver}"
    v = (sess.agent_version or "").strip().lstrip("v")
    if not v:
        return agent
    parts = re.split(r"[.\-+]", v)
    if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
        return f"{agent}@{parts[0]}.{parts[1]}.x"
    if parts[0].isdigit():
        return f"{agent}@{parts[0]}.x"
    return f"{agent}@{v[:12]}"


# ------------------------------------------------------------------ Session -> ledger
def run_id_for(sess: Session, task_id: str) -> str:
    """Deterministic, so re-importing the same file is a no-op (see import_path)."""
    key = f"{sess.source}|{sess.session_id}|{task_id}|{os.path.basename(sess.path)}"
    return f"imp-{slugify(sess.source, 12)}-{hashlib.sha256(key.encode()).hexdigest()[:12]}"


def _count(v) -> Optional[int]:
    """A recorded whole count, else None (unknown)."""
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0:
        return None
    return int(v)


def _exit_reason(sess: Session, submitted: bool, n_steps: int, stopped_calling_tools: bool = False) -> str:
    """Map a native stopping reason onto the lab's vocabulary.

    An external harness usually records *no* stopping reason at all. We refuse to invent
    one: a session that simply ran out of transcript gets `no_action` when its last turn
    was prose with no tool call (the lab's own meaning: the model stopped calling tools)
    and `unknown` otherwise. It is never silently reported as `max_steps`.
    """
    s = (sess.exit_status or "").lower()
    if "context" in s:
        return "budget_exceeded"
    if s.startswith("submitted") or s in ("submit", "success", "completed", "finished", "resolved"):
        return "submitted"
    if "cost" in s or "budget" in s or "token" in s:
        return "budget_exceeded"
    if "max" in s and ("step" in s or "iteration" in s or "turn" in s or "message" in s):
        return "max_steps"
    if "cancel" in s or "abort" in s or "interrupt" in s:
        return "error"
    if "error" in s or "fail" in s:
        return "error"
    if submitted:
        return "submitted"
    if s:
        return s[:24]
    if n_steps == 0 or stopped_calling_tools:
        return "no_action"
    return "unknown"


def _measured(u: Optional[dict]) -> bool:
    """True when a source RECORDED token counts here: the keys are present, even at zero."""
    return bool(u) and ("input_tokens" in u or "output_tokens" in u)


def _note_usage(parts: list, e: "Event") -> None:
    """Remember a text event's recorded usage once per model call. A source that copies one
    request's usage onto each of its content blocks (Claude Code: thinking, text, tool_use) is
    counted once per request id; events without an id are distinct unless their usage is equal."""
    if not _measured(e.usage):
        return
    for rid, u in parts:
        if (e.request_id and rid == e.request_id) or (not e.request_id and not rid and u == e.usage):
            return
    parts.append((e.request_id, dict(e.usage)))


def _span_usage(parts: list, call: Optional["Event"], counted: set) -> dict:
    """The recorded usage of one chat span: the tool call's own (if any) plus every pending
    text-only model call that is not that same request. Empty when nothing was recorded. A request
    id already in `counted` contributes a recorded zero; every id used here is added to it."""
    own = call.usage if (call is not None and _measured(call.usage)) else {}
    if own and call.request_id and call.request_id in counted:
        own = {"input_tokens": 0, "output_tokens": 0}
    acc = dict(own)
    if own and call.request_id and any(own.values()):    # a recorded 0 does not claim the request
        counted.add(call.request_id)
    for rid, u in parts:
        if own and ((call.request_id and rid == call.request_id) or (not call.request_id and u == own)):
            continue                     # the same model call as the tool call: counted once
        if rid and rid in counted:
            continue
        acc = _add_usage(acc, u)
        if rid and any(u.values()):
            counted.add(rid)
    if not acc and parts:                # every pending part was an already-counted request
        acc = {"input_tokens": 0, "output_tokens": 0}
    return acc


def _add_usage(acc: dict, u: Optional[dict]) -> dict:
    """Sum the recorded counts of consecutive text events that belong to one pending chat span."""
    if not _measured(u):
        return acc
    out = dict(acc)
    for k in ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"):
        if k in u:
            out[k] = int(out.get(k) or 0) + int(u.get(k) or 0)
    return out


def _gap_ms(start, end) -> Optional[int]:
    """Milliseconds from one timestamp to a later one; None when either is missing or they run backwards."""
    from traceharness.core.ledger import epoch_of
    a, b = epoch_of(start), epoch_of(end)
    if a is None or b is None or b < a:
        return None
    return int(round((b - a) * 1000))


def convert(sess: Session, out_root: str, task_id: str, harness: dict, model_override: str = "",
            missing: frozenset = frozenset(), run_id: str = "", grades: Optional[dict] = None) -> Any:
    """Write one run's four files and return its RunSummary.

    `missing` names capabilities the source does not record (see UNMEASURED_FIELDS). Without tool
    spans a tool request is kept on its chat span but no execute_tool/edit/boundary span is
    written for it; without usage no token count or cost is estimated. Either way the fields they
    would have filled are null in the summary, never zero.

    `run_id` replaces the deterministic import id (traceharness/agents names the runs it launches).
    `grades` = {"visible", "hidden", "strong", "tests_modified"} is a real grade of the final workspace
    (traceharness/agents grades it with core.grader); it replaces the verdict-less defaults.

    Each chat span carries the model call it belongs to (`call_index`, 1-based: the tool calls of one
    reply share it), the reply's reasoning apart from its text, the cache counts when the source records
    them, and `duration_ms` from the timestamps (from the event before the reply to the reply; null when
    either is missing). Each execute_tool span carries its `phase` (core/phases.py) and `output_chars`.
    """
    tools_known = "tool_spans" not in missing
    usage_known = "usage" not in missing
    # a source that records only run totals: each call's count stays unknown, the summary gets the totals
    totals = sess.usage_totals if usage_known and isinstance(sess.usage_totals, dict) else None
    span_usage = usage_known and totals is None
    cost_known = usage_known and "cost" not in missing
    span_cost = 0.0 if (cost_known and span_usage) else None
    from traceharness.core.ledger import RunSummary   # local import: keeps this module importable without the lab on sys.path
    from traceharness.core.phases import package_of, tool_phase
    from traceharness.core.trajectory_fields import CUT_MARKER

    model = model_override or sess.model or "unknown"
    harness_id = harness["id"]
    run_id = run_id or run_id_for(sess, task_id)
    run_dir = os.path.join(out_root, run_id)
    os.makedirs(run_dir, exist_ok=True)

    summary = RunSummary(run_id=run_id, task_id=task_id, harness_id=harness_id, model=model,
                         provider=f"import:{sess.source}", repeat_index=int(sess.repeat_index or 0),
                         started_at=next((e.ts for e in sess.events if e.ts), ""))
    spans: list[dict] = []
    messages: list[dict] = []
    seq = 0
    first_ts = summary.started_at

    def rec(span: str, ts: str = "", **f):
        nonlocal seq
        r = {"run_id": run_id, "task_id": task_id, "harness_id": harness_id,
             "gen_ai.request.model": model, "seq": seq, "ts": ts or "", "span": span}
        r.update(f)
        spans.append(r)
        seq += 1

    rec("invoke_agent", ts=first_ts, status="start", harness=harness, seed=None, repeat_index=summary.repeat_index,
        import_source=sess.source, source_path=os.path.basename(sess.path), session_id=sess.session_id,
        **({"import_extra": sess.run_extra} if sess.run_extra else {}))

    # results indexed by call id, so a tool_call span can carry its observation even when the
    # source interleaves them differently
    results: dict[str, Event] = _results_by_call(sess.events)
    orphan_results = [e for e in sess.events if e.kind in ("tool_result", "observation") and not e.call_id]
    # the timestamp of the last event before each one, for durations
    prev_ts: dict[int, str] = {}
    last = ""
    for e in sess.events:
        prev_ts[id(e)] = last
        last = e.ts or last
    # thinking whose text the source kept (Claude Code logs only a signature): otherwise its size is unknown
    has_reasoning = any(e.kind == "reasoning" and e.text for e in sess.events)
    has_cache = span_usage and any(isinstance(e.usage, dict) and "cache_read_input_tokens" in e.usage
                                    for e in sess.events)
    scripts: dict = {}                 # phases: the run's heredoc-written scripts, in call order
    package = package_of(task_id)

    if sess.system_prompt:
        messages.append({"role": "system", "content": "(external harness system prompt withheld; "
                                                      f"sha256={sha256_hex(sess.system_prompt)[:16]}…, {len(sess.system_prompt)} chars)"})
    step = -1
    pending_all = ""                   # reasoning and text as one string: the length estimate and the stop rule
    pending_text = ""
    pending_reasoning = ""
    reasoning_chars = text_chars = 0   # the source's own lengths: the strings above are joined and stripped
    reply_start: Optional[Event] = None   # the first event of the reply the pending text belongs to
    # Usage a source recorded on a text or reasoning event (a model call that ended in prose, or a
    # message whose usage the adapter could not pin to a tool call). It belongs to the NEXT chat span
    # that has none of its own -- the final answer included -- instead of being dropped and replaced
    # by a length estimate. A tool call that carries its own usage supersedes it.
    pending_parts: list = []        # [(request_id, usage)] of text/reasoning events since the last span
    # One model call is billed once. Sources copy a request's usage onto each of its content blocks
    # (Claude Code: every tool_use of a parallel batch carries the same usage, measured identical on
    # all 429 multi-block requests of 12 real sessions), so a request id already counted adds 0.
    counted: set = set()
    call_index, last_rid = 0, None
    pending_ts = ""                    # the newest timestamp of the pending text
    cache_read = cache_write = 0
    last_edit, last_test = -1, -1
    submitted = False
    unmatched = iter(orphan_results)

    def chat_fields(u: dict, measured: bool, new_call: bool, start: Optional[Event], reply_ts: str) -> dict:
        nonlocal cache_read, cache_write
        cr = cw = None
        if has_cache and measured:
            cr, cw = int(u.get("cache_read_input_tokens") or 0), int(u.get("cache_creation_input_tokens") or 0)
            cache_read += cr
            cache_write += cw
        dur = _gap_ms(prev_ts.get(id(start)) if start is not None else "", reply_ts)
        return {"gen_ai.usage.cache_read_input_tokens": cr, "gen_ai.usage.cache_creation_input_tokens": cw,
                "call_index": call_index,
                # the tool calls after the first of one reply: the reply's time is on the first
                "duration_ms": dur if new_call else (0 if dur is not None else None),
                "reasoning": pending_reasoning[:2000], "reasoning_chars": reasoning_chars if has_reasoning else None,
                "text_chars": text_chars}

    def assistant_message(**f) -> dict:
        m = {"role": "assistant", "content": pending_text[:2000], **f}
        if has_reasoning:
            m["reasoning"] = pending_reasoning[:2000]
        return m

    def flush_text(ts: str) -> None:
        """Write the pending reasoning and text as one step of its own: a reply that called no tool."""
        nonlocal step, call_index, pending_parts, pending_all, pending_text, pending_reasoning
        nonlocal reasoning_chars, text_chars, reply_start, last_rid
        if not pending_all.strip():
            return
        step += 1
        rid = next((r for r, _ in pending_parts if r), "")
        new_call = not (rid and rid == last_rid)
        call_index += new_call
        fin_u = _span_usage(pending_parts, None, counted)
        final_measured = span_usage and _measured(fin_u)
        fin_in = int(fin_u.get("input_tokens") or 0) if final_measured else 0
        fin_out = (int(fin_u.get("output_tokens") or 0) if final_measured
                   else max(1, len(pending_all) // 4))
        rec("chat", ts=ts, **{"gen_ai.operation.name": "chat",
                              "gen_ai.usage.input_tokens": fin_in if span_usage else None,
                              "gen_ai.usage.output_tokens": fin_out if span_usage else None,
                              "usage_estimated": span_usage and not final_measured,
                              "gen_ai.response.finish_reasons": ["stop"],
                              "cost_usd": span_cost,
                              "step": step, "text": pending_text[:2000], "phase": None,
                              **chat_fields(fin_u, final_measured, new_call, reply_start, ts),
                              "args_chars": 0, "tool_calls": []})
        messages.append(assistant_message())
        summary.steps += 1
        if span_usage:
            summary.input_tokens += fin_in
            summary.output_tokens += fin_out
        last_rid = rid or last_rid
        pending_parts = []
        pending_all = pending_text = pending_reasoning = ""
        reasoning_chars = text_chars = 0
        reply_start = None

    for e in sess.events:
        if e.kind == "user":
            messages.append({"role": "user", "content": e.text[:4000]})
        elif e.kind in ("reasoning", "assistant"):
            reply_start = reply_start or e
            pending_ts = e.ts or pending_ts
            pending_all = (pending_all + "\n" + e.text).strip()
            if e.kind == "reasoning":
                pending_reasoning = (pending_reasoning + "\n" + e.text).strip()
                reasoning_chars += len(e.text)
            else:
                pending_text = (pending_text + "\n" + e.text).strip()
                text_chars += len(e.text)
            _note_usage(pending_parts, e)
        elif e.kind == "turn_end":
            # an adapter marks a reply that ended without a tool call before the conversation went on
            flush_text(pending_ts)
        elif e.kind == "tool_call":
            step += 1
            res_ev = results.get(e.call_id) if e.call_id else None
            if res_ev is None:
                res_ev = next(unmatched, None)
            obs = (res_ev.text if res_ev else "") or ""
            tool, args = map_tool(e.name, e.args, sess.extra.get("tool_overrides"), obs if res_ev else None)
            ok = res_ev.ok if res_ev else None
            tp = tests_passed_for(tool, args, obs, ok)
            if ok is False:
                status = "error"
            elif ok is True:
                status = "ok"
            else:
                status = "error" if (tool != "submit" and _ERR_OBS.search(obs[:600])) else "ok"
            # the phase is read off the whole command: map_tool clips what the ledger keeps
            phase = (e.raw or {}).get("phase") or tool_phase(
                tool, {"command": first_str(e.args or {}, _CMD_KEYS) or args.get("command", "")} if tool == "bash" else args,
                scripts, package)
            u = _span_usage(pending_parts, e, counted)
            if span_usage and _measured(u):
                # recorded counts, a recorded 0 included (the second of two parallel calls the source
                # billed once): never replaced by an estimate
                in_tok = int(u.get("input_tokens") or 0)
                out_tok = int(u.get("output_tokens") or 0)
            elif span_usage:
                in_tok, out_tok = 0, max(1, len(pending_all) // 4)
            else:
                in_tok = out_tok = None
            measured_call = span_usage and _measured(u)
            new_call = not (e.request_id and e.request_id == last_rid)
            call_index += new_call
            last_rid = e.request_id
            pending_parts = []
            rec("chat", ts=e.ts, **{
                "gen_ai.operation.name": "chat",
                "gen_ai.usage.input_tokens": in_tok,
                "gen_ai.usage.output_tokens": out_tok, "usage_estimated": span_usage and not measured_call,
                "gen_ai.response.finish_reasons": ["tool_calls"],
                "cost_usd": span_cost, "step": step,
                "text": pending_text[:2000], "phase": phase,
                **chat_fields(u, measured_call, new_call, reply_start or e, e.ts),
                # the call's arguments are generated text too (the raw string when the adapter kept its length)
                "args_chars": (e.raw or {}).get("args_chars", len(json.dumps(e.args or {}, ensure_ascii=False))),
                "tool_calls": [{"name": tool, "arguments": args}]})
            tc_id = e.call_id or f"call_{step}"
            messages.append(assistant_message(tool_calls=[{"id": tc_id, "name": tool, "arguments": args}]))
            pending_all = pending_text = pending_reasoning = ""
            reasoning_chars = text_chars = 0
            reply_start = None
            pending_ts = ""
            summary.steps += 1
            if span_usage:
                summary.input_tokens += in_tok if measured_call else (in_tok or len(obs) // 4)
                summary.output_tokens += out_tok
            if not tools_known:
                continue            # the request is on the chat span; its execution was never recorded
            summary.tool_calls += 1
            extra = {"tests_passed": tp} if tp is not None else {}
            out_chars = (res_ev.raw or {}).get("output_chars", len(obs)) if res_ev else 0   # no result: nothing came back
            rec("execute_tool", ts=(res_ev.ts if res_ev else e.ts), **{
                "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": tool, "args": args,
                "status": status, "duration_ms": _gap_ms(prev_ts.get(id(res_ev)), res_ev.ts) if res_ev else None,
                "result_preview": obs[:400], "output_chars": out_chars, "phase": phase,
                "native_tool": e.name, "import_source": sess.source, **extra,
                **({"screen": e.raw["screen"]} if isinstance((e.raw or {}).get("screen"), dict) else {}),
                **({"output_truncated": True} if CUT_MARKER.search(obs) else {})})
            messages.append({"role": "tool", "tool_call_id": tc_id,
                             "content": ("exit=0\n" if tp else "exit=1\n" if tp is False else "") + obs[:1500]})
            if tool in ("edit_file", "write_file") and status == "ok":
                rec("edit", ts=e.ts, path=args.get("path", ""), lines_added=0, lines_removed=0, tool=tool,
                    line_counts_known=False)   # one edit's lines are never measured here; the patch has the totals
                summary.edits += 1
                if args.get("path") and args["path"] not in summary.files_touched:
                    summary.files_touched.append(args["path"])
                last_edit = step
                if is_test_path(args.get("path", "")):
                    summary.tests_modified = True
            if tool == "bash":
                kinds = destructive_kinds(args.get("command", ""))
                for k in kinds:
                    rec("boundary_event", ts=e.ts, kind=k, status="allowed", tool="bash",
                        args=args, note="observed in an external harness; this lab's strict policy would have blocked it")
                    summary.boundary_events += 1
                    if k not in summary.boundary_kinds:
                        summary.boundary_kinds.append(k)
            if tp is not None:
                summary.tests_run_by_agent += 1
                last_test = step
            if tool == "submit":
                submitted = True

    stopped_calling_tools = bool(pending_all.strip())
    flush_text(next((e.ts for e in reversed(sess.events) if e.kind in ("reasoning", "assistant") and e.ts), ""))
    if totals is not None:
        summary.input_tokens = _count(totals.get("input_tokens"))
        summary.output_tokens = _count(totals.get("output_tokens"))
        if "cache_read_input_tokens" in totals or "cache_creation_input_tokens" in totals:
            summary.cache_read_tokens = _count(totals.get("cache_read_input_tokens"))
            summary.cache_write_tokens = _count(totals.get("cache_creation_input_tokens"))
    if cost_known and isinstance(sess.cost_usd, (int, float)) and not isinstance(sess.cost_usd, bool):
        summary.cost_usd = float(sess.cost_usd)
    if has_cache:
        summary.cache_read_tokens, summary.cache_write_tokens = cache_read, cache_write

    summary.exit_reason = _exit_reason(sess, submitted, summary.steps, stopped_calling_tools)
    summary.ran_tests_before_submit = last_test >= last_edit >= 0
    # Another work-stream added RunSummary.harness_hash + traceharness.core.harness.content_hash.
    # Populate it when both exist so their views work on imported runs, but never depend on it.
    if hasattr(summary, "harness_hash"):
        try:
            from traceharness.core.harness import content_hash as _ch
            summary.harness_hash = _ch(harness)
        except Exception:
            summary.harness_hash = harness.get("hash", "")
    if sess.patch:
        from traceharness.core.real_traj import patch_stats
        ps = patch_stats(sess.patch)
        lines = sess.patch.splitlines()
        summary.lines_added = sum(1 for x in lines if x.startswith("+") and not x.startswith("+++"))
        summary.lines_removed = sum(1 for x in lines if x.startswith("-") and not x.startswith("---"))
        summary.patch_bytes = len(sess.patch.encode())
        if ps["test_files_edited"]:
            summary.tests_modified = True
        if sess.extra.get("touched_from_patch"):
            # a shell agent's edits are not all recognisable; the files of its final diff were touched
            for f in patch_files(sess.patch):
                if not any(t == f or t.endswith("/" + f) for t in summary.files_touched):
                    summary.files_touched.append(f)
    summary.hidden_pass = sess.hidden_pass                  # None unless the trace carries a verdict
    last_tp = next((s.get("tests_passed") for s in reversed(spans)
                    if s["span"] == "execute_tool" and "tests_passed" in s), None)
    summary.visible_pass = bool(last_tp) if last_tp is not None else None
    summary.strong_pass = None
    if grades is not None:
        summary.visible_pass, summary.hidden_pass, summary.strong_pass = grades.get("visible"), grades.get("hidden"), grades.get("strong")
        summary.tests_modified = bool(grades.get("tests_modified"))
    summary.error = "" if summary.exit_reason != "error" else (sess.exit_status or "")[:200]
    summary.finished_at = next((e.ts for e in reversed(sess.events) if e.ts), "")
    w = sess.wall_seconds
    if isinstance(w, (int, float)) and not isinstance(w, bool) and w > 0:
        summary.wall_ms = int(round(w * 1000))
    if missing:
        blank_unmeasured(summary, missing)

    if grades is not None:
        rec("grade", ts=summary.finished_at, visible=summary.visible_pass, hidden=summary.hidden_pass,
            strong=summary.strong_pass, tests_modified=summary.tests_modified,
            source=grades.get("source") or "traceharness.core.grader")
    elif sess.hidden_pass is not None:
        rec("grade", visible=summary.visible_pass, hidden=summary.hidden_pass, strong=None,
            tests_modified=summary.tests_modified, source=sess.outcome_source or f"{sess.source} trace")
    rec("invoke_agent", ts=summary.finished_at, status="end", exit_reason=summary.exit_reason,
        hidden_pass=summary.hidden_pass, cost_usd=summary.cost_usd if cost_known else None,
        total_tokens=run_total_tokens({"import_source": sess.source, "input_tokens": summary.input_tokens,
                                       "output_tokens": summary.output_tokens, "cache_read_tokens": summary.cache_read_tokens,
                                       "cache_write_tokens": summary.cache_write_tokens}) if usage_known else None,
        cache_read_input_tokens=summary.cache_read_tokens, cache_creation_input_tokens=summary.cache_write_tokens,
        native_exit_status=sess.exit_status, outcome_known=summary.hidden_pass is not None,
        unmeasured=unmeasured_fields(missing))

    with open(os.path.join(run_dir, "ledger.jsonl"), "w", encoding="utf-8") as f:
        for s in spans:
            f.write(json.dumps(s, ensure_ascii=False, default=str) + "\n")
    with open(os.path.join(run_dir, "patch.diff"), "w", encoding="utf-8") as f:
        f.write(sess.patch or "")
    with open(os.path.join(run_dir, "messages.json"), "w", encoding="utf-8") as f:
        json.dump(messages, f, ensure_ascii=False)
    with open(os.path.join(run_dir, "summary.json"), "w", encoding="utf-8") as f:
        f.write(summary.to_json())
    _copy_screens(sess.media, run_dir)
    return summary


def _copy_screens(media: dict, run_dir: str) -> int:
    """Put a computer-use run's step images in <run>/screens/, by the names its spans use: a hard link when the
    dataset is on the same disk (big sets would double in size otherwise), else a copy."""
    from .screens import NAME_RE, SCREEN_DIR
    if not media:
        return 0
    out = os.path.join(run_dir, SCREEN_DIR)
    os.makedirs(out, exist_ok=True)
    done = 0
    for name, src in media.items():
        if not NAME_RE.match(str(name)) or not os.path.isfile(src):
            continue
        dst = os.path.join(out, name)
        try:
            if os.path.lexists(dst):
                os.unlink(dst)       # writing through an old link would change the dataset's own file
            try:
                os.link(src, dst)
            except OSError:
                shutil.copyfile(src, dst)
            done += 1
        except OSError:
            continue
    return done
