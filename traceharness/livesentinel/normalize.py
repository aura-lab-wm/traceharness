"""One session-file record -> the events the Live view shows.

The shapes are the ones the importers already document (Claude Code, Codex,
Qwen Code, Cursor). A record that is only transport is skipped. Text is clipped
here; the server redacts again on the way in. Nothing in this module invents a
token count, a timestamp or a tool result the file did not carry.
"""
from __future__ import annotations

import base64

import json

SUMMARY = 240

_CLAUDE_SKIP = {
    "progress", "queue-operation", "file-history-snapshot", "summary", "system",
    "pr-link", "last-prompt", "custom-title", "ai-title", "agent-name",
    "permission-mode", "attachment", "mode", "x-anthropic-hook",
}
_SHELL_NAMES = {"bash", "shell", "exec", "awaitshell", "run_terminal_cmd"}
_FILE_NAMES = {
    "edit", "multiedit", "write", "strreplace", "notebookedit", "apply_patch",
    "edit_file", "write_file",
}
_INJECTED = ("<environment_context>", "<user_instructions>", "<permissions instructions>", "<turn_context>")


def _clip(text, n: int = SUMMARY) -> str:
    text = " ".join(str(text or "").split())
    if len(text) <= n:
        return text
    return text[: n - 1].rstrip() + "…"


def _text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict):
                if isinstance(block.get("text"), str):
                    parts.append(block["text"])
                elif isinstance(block.get("content"), str):
                    parts.append(block["content"])
        return "\n".join(parts)
    if isinstance(content, dict):
        for key in ("text", "output", "content"):
            if isinstance(content.get(key), str):
                return content[key]
    return ""


def _event(kind: str, summary: str, agent_seq: int, index: int, detail: dict | None = None, ts=None) -> dict:
    ev = {
        "kind": kind,
        "summary": _clip(summary),
        "detail": {k: v for k, v in (detail or {}).items() if v not in ("", None)},
        "agent_seq": agent_seq * 1000 + index,
    }
    if isinstance(ts, str) and ts:
        ev["ts"] = ts
    return ev


def _tool_kind(name: str) -> str:
    key = (name or "").lower().replace("-", "").replace("_", "")
    if key in _SHELL_NAMES or key.endswith("shell"):
        return "shell"
    if key in {n.replace("_", "") for n in _FILE_NAMES} or "edit" in key or key in {"write", "strreplace"}:
        return "file_change"
    return "tool_call"


def _args_summary(name: str, args) -> str:
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except ValueError:
            return _clip(f"{name} {args}")
    if not isinstance(args, dict):
        return name or "tool"
    for key in ("command", "cmd", "file_path", "path", "target_file", "pattern", "query"):
        if isinstance(args.get(key), str) and args[key].strip():
            return _clip(f"{name} {args[key]}")
    return name or "tool"


def events_from_record(source: str, record: dict, agent_seq: int) -> list[dict]:
    """Events for one JSON object. ``agent_seq`` is the 1-based line number in the file."""
    if not isinstance(record, dict) or agent_seq < 1:
        return []
    if source == "claude_code":
        return _claude(record, agent_seq)
    if source == "codex":
        return _codex(record, agent_seq)
    if source == "qwen_code":
        return _qwen(record, agent_seq)
    if source == "cursor":
        return _cursor(record, agent_seq)
    return []


def _png_size(b64: str):
    """(width, height) from a base64 PNG's header, or None: only the first bytes are decoded."""
    try:
        head = base64.b64decode(b64[:44] + "=" * (-len(b64[:44]) % 4))
    except (ValueError, TypeError):
        return None
    if len(head) < 24 or head[:8] != b"\x89PNG\r\n\x1a\n" or head[12:16] != b"IHDR":
        return None
    return int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")


def _images(content) -> dict:
    """What the image blocks in a message or tool result are (count, kind, pixel size, file size), never their data."""
    n, size, kinds, dims = 0, 0, [], []
    for block in content if isinstance(content, list) else []:
        if not isinstance(block, dict) or block.get("type") != "image":
            continue
        src = block.get("source") if isinstance(block.get("source"), dict) else {}
        data = src.get("data") if isinstance(src.get("data"), str) else ""
        n += 1
        size += len(data) * 3 // 4
        kind = str(src.get("media_type") or "").split("/")[-1].upper() or "image"
        if kind not in kinds:
            kinds.append(kind)
        wh = _png_size(data) if data else None
        if wh and f"{wh[0]}×{wh[1]}" not in dims:
            dims.append(f"{wh[0]}×{wh[1]}")
    if not n:
        return {}
    kb = "under 1 KB" if size < 1024 else f"{size / 1024:.0f} KB" if size < 1024 * 1024 else f"{size / 1024 / 1024:.1f} MB"
    what = " ".join([", ".join(kinds), ", ".join(dims[:3])]).strip()
    return {"images": n, "image_bytes": size, "image_note": f"({what}, {kb}{' in all' if n > 1 else ''})"}


def _image_line(info: dict, verb: str) -> str:
    n = info["images"]
    return f"{n} image{'s' if n != 1 else ''} {verb} {info['image_note']}"


def _queued_prompt(record: dict, n: int) -> list[dict]:
    """A prompt the person typed while the agent was working: Claude Code keeps it as a queued_command attachment."""
    att = record.get("attachment")
    if not isinstance(att, dict) or att.get("type") != "queued_command":
        return []
    origin = att.get("origin") if isinstance(att.get("origin"), dict) else {}
    if not (att.get("humanTurn") is True or origin.get("kind") == "human"):
        return []
    text = _text_of(att.get("prompt"))
    pics = _images(att.get("prompt"))
    if pics:
        text = (text.rstrip() + "\n" if text.strip() else "") + _image_line(pics, "attached")
    if not text.strip():
        return []
    ts = record.get("timestamp") if isinstance(record.get("timestamp"), str) else None
    cwd = record.get("cwd") if isinstance(record.get("cwd"), str) else None
    detail = {"role": "user", "cwd": cwd, "queued": True}
    if pics:
        detail.update(images=pics["images"], image_bytes=pics["image_bytes"])
    return [_event("turn", text, n, 0, detail, ts)]


def _claude_setup(record: dict) -> dict:
    """The harness facts Claude Code stamps on each line: its version, the git branch, how it was started."""
    out = {}
    for src, key in (("version", "harness_version"), ("gitBranch", "git_branch"), ("entrypoint", "entrypoint"), ("sessionKind", "session_kind")):
        if isinstance(record.get(src), str) and record[src]:
            out[key] = record[src]
    return out


def _claude(record: dict, n: int) -> list[dict]:
    kind = record.get("type")
    if kind == "attachment":
        return _queued_prompt(record, n)
    if kind == "permission-mode" and isinstance(record.get("permissionMode"), str) and record["permissionMode"]:
        mode = record["permissionMode"]
        return [_event("status", f"permission mode: {mode}", n, 0, {"permission_mode": mode}, None)]
    if kind in _CLAUDE_SKIP or kind not in ("user", "assistant"):
        return []
    # a line Claude Code writes itself into the user's turn (isMeta: how a pasted image was shrunk, a command's
    # output) is a note in the activity, not a prompt the person typed, and never the session's title
    if kind == "user" and record.get("isMeta") is True:
        msg = record.get("message") if isinstance(record.get("message"), dict) else {}
        note = _text_of(msg.get("content"))
        ts = record.get("timestamp") if isinstance(record.get("timestamp"), str) else None
        return [_event("note", note, n, 0, {"meta": True}, ts)] if note.strip() else []
    message = record.get("message")
    if not isinstance(message, dict):
        return []
    ts = record.get("timestamp") if isinstance(record.get("timestamp"), str) else None
    cwd = record.get("cwd") if isinstance(record.get("cwd"), str) else None
    out = []
    content = message.get("content")
    blocks = content if isinstance(content, list) else [{"type": "text", "text": content if isinstance(content, str) else ""}]
    i = 0
    text = _text_of(content)
    role = message.get("role") or kind
    toolish = isinstance(content, list) and any(isinstance(b, dict) and b.get("type") in ("tool_use", "tool_result") for b in content)
    pics = _images(content)
    if pics and not (toolish and role == "user"):
        text = (text.rstrip() + "\n" if text.strip() else "") + _image_line(pics, "attached")
    if text.strip() and not (toolish and role == "user"):
        detail = {"role": role, "cwd": cwd, "model": message.get("model"), **_claude_setup(record)}
        if pics:
            detail.update(images=pics["images"], image_bytes=pics["image_bytes"])
        out.append(_event("turn", text, n, i, detail, ts))
        i += 1
    if isinstance(content, list):
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_use":
                name = str(block.get("name") or "tool")
                args = block.get("input") if isinstance(block.get("input"), dict) else {}
                ev_kind = _tool_kind(name)
                detail = {"tool": name, "cwd": cwd}
                if ev_kind == "shell" and isinstance(args.get("command"), str):
                    detail["command"] = args["command"]
                elif isinstance(args.get("file_path"), str):
                    detail["path"] = args["file_path"]
                out.append(_event(ev_kind, _args_summary(name, args), n, i, detail, ts))
                i += 1
            elif block.get("type") == "tool_result":
                body = _text_of(block.get("content"))
                detail = {"tool_use_id": block.get("tool_use_id")}
                pics = _images(block.get("content"))
                if pics:
                    body = (body.rstrip() + "\n" if body.strip() else "") + _image_line(pics, "returned")
                    detail.update(images=pics["images"], image_bytes=pics["image_bytes"])
                if block.get("is_error") is True:
                    detail["is_error"] = True
                out.append(_event("tool_result", body or ("error" if block.get("is_error") else "result"), n, i, detail, ts))
                i += 1
    usage = message.get("usage") if isinstance(message.get("usage"), dict) else None
    if usage and any(isinstance(usage.get(k), (int, float)) for k in ("input_tokens", "output_tokens")):
        inn = int(usage.get("input_tokens") or 0)
        outn = int(usage.get("output_tokens") or 0)
        detail = {"input_tokens": inn, "output_tokens": outn}
        if isinstance(usage.get("cache_read_input_tokens"), (int, float)):
            detail["cache_read_tokens"] = int(usage["cache_read_input_tokens"])
        if isinstance(usage.get("cache_creation_input_tokens"), (int, float)):
            detail["cache_write_tokens"] = int(usage["cache_creation_input_tokens"])
        if isinstance(message.get("model"), str):
            detail["model"] = message["model"]
        out.append(_event("usage", f"{inn} in · {outn} out", n, i, detail, ts))
    return out


def _codex(record: dict, n: int) -> list[dict]:
    ts = record.get("timestamp") if isinstance(record.get("timestamp"), str) else None
    payload = record.get("payload") if isinstance(record.get("payload"), dict) else record
    rtype = record.get("type")
    out = []
    if rtype == "session_meta":
        cwd = payload.get("cwd") if isinstance(payload.get("cwd"), str) else None
        detail = {"cwd": cwd}
        if isinstance(payload.get("cli_version"), str) and payload["cli_version"]:
            detail["harness_version"] = payload["cli_version"]
        return [_event("status", "session opened", n, 0, detail, ts)]
    if rtype == "turn_context":
        detail = {}
        if isinstance(payload.get("model"), str):
            detail["model"] = payload["model"]
        if isinstance(payload.get("cwd"), str):
            detail["cwd"] = payload["cwd"]
        if isinstance(payload.get("approval_policy"), str) and payload["approval_policy"]:
            detail["approval_policy"] = payload["approval_policy"]
        sandbox = payload.get("sandbox_policy")
        sandbox = sandbox.get("mode") or sandbox.get("type") if isinstance(sandbox, dict) else sandbox
        if isinstance(sandbox, str) and sandbox:
            detail["sandbox"] = sandbox
        effort = payload.get("effort") or payload.get("reasoning_effort")
        if isinstance(effort, str) and effort:
            detail["reasoning_effort"] = effort
        return [_event("status", "turn", n, 0, detail, ts)] if detail else []
    if rtype == "event_msg":
        ptype = payload.get("type")
        if ptype == "agent_reasoning":
            return [_event("note", str(payload.get("text") or ""), n, 0, {}, ts)] if payload.get("text") else []
        if ptype == "token_count":
            info = payload.get("info") if isinstance(payload.get("info"), dict) else {}
            usage = info.get("last_token_usage") if isinstance(info.get("last_token_usage"), dict) else {}
            if not usage:
                return []
            inn = int(usage.get("input_tokens") or 0)
            outn = int(usage.get("output_tokens") or 0)
            return [_event("usage", f"{inn} in · {outn} out", n, 0, {"input_tokens": inn, "output_tokens": outn}, ts)]
        if ptype == "item_completed":
            item = payload.get("item") if isinstance(payload.get("item"), dict) else {}
            if item.get("type") == "FileChange":
                changes = item.get("changes") if isinstance(item.get("changes"), dict) else {}
                path = next(iter(changes), "")
                return [_event("file_change", path or "file change", n, 0, {"path": path} if path else {}, ts)]
            if item.get("type") == "CommandExecution":
                cmd = item.get("command")
                text = " ".join(cmd) if isinstance(cmd, list) else str(cmd or "")
                return [_event("shell", text or "command", n, 0, {"command": text}, ts)]
        return []
    if rtype == "response_item":
        ptype = payload.get("type")
        if ptype == "message":
            text = _text_of(payload.get("content"))
            if any(text.startswith(p) for p in _INJECTED):
                return []
            if not text.strip():
                return []
            return [_event("turn", text, n, 0, {"role": payload.get("role") or "assistant"}, ts)]
        if ptype in ("function_call", "custom_tool_call"):
            name = str(payload.get("name") or "tool")
            args = payload.get("arguments", payload.get("input"))
            ev_kind = _tool_kind(name)
            detail = {"tool": name}
            if isinstance(args, str) and ev_kind == "shell":
                detail["command"] = args
            return [_event(ev_kind, _args_summary(name, args), n, 0, detail, ts)]
        if ptype in ("function_call_output", "custom_tool_call_output"):
            text = _text_of(payload.get("output"))
            return [_event("tool_result", text or "result", n, 0, {}, ts)]
    return out


def _qwen(record: dict, n: int) -> list[dict]:
    ts = record.get("timestamp") if isinstance(record.get("timestamp"), str) else None
    message = record.get("message") if isinstance(record.get("message"), dict) else {}
    parts = message.get("parts") if isinstance(message.get("parts"), list) else []
    cwd = record.get("cwd") if isinstance(record.get("cwd"), str) else None
    out = []
    i = 0
    texts = []
    for part in parts:
        if not isinstance(part, dict):
            continue
        if part.get("thought") is True:
            continue
        if isinstance(part.get("text"), str) and part["text"].strip():
            texts.append(part["text"])
        call = part.get("functionCall") if isinstance(part.get("functionCall"), dict) else None
        if call:
            if texts:
                role = "user" if record.get("type") == "user" else "assistant"
                out.append(_event("turn", "\n".join(texts), n, i, {"role": role, "cwd": cwd}, ts))
                i += 1
                texts = []
            name = str(call.get("name") or "tool")
            args = call.get("args") if isinstance(call.get("args"), dict) else {}
            ev_kind = _tool_kind(name)
            detail = {"tool": name, "cwd": cwd}
            if isinstance(args.get("file_path"), str):
                detail["path"] = args["file_path"]
            out.append(_event(ev_kind, _args_summary(name, args), n, i, detail, ts))
            i += 1
    if texts:
        role = "user" if record.get("type") == "user" else "assistant"
        out.append(_event("turn", "\n".join(texts), n, i, {"role": role, "cwd": cwd, "model": record.get("model")}, ts))
        i += 1
    usage = record.get("usageMetadata") if isinstance(record.get("usageMetadata"), dict) else None
    if usage:
        inn = int(usage.get("promptTokenCount") or 0)
        outn = int(usage.get("candidatesTokenCount") or 0)
        if inn or outn:
            detail = {"input_tokens": inn, "output_tokens": outn}
            if isinstance(record.get("model"), str):
                detail["model"] = record["model"]
            out.append(_event("usage", f"{inn} in · {outn} out", n, i, detail, ts))
    return out


def _cursor(record: dict, n: int) -> list[dict]:
    if record.get("type") == "turn_ended":
        status = record.get("status") or "ended"
        kind = "status" if status == "success" else "status"
        summary = "turn ended" if status == "success" else f"turn ended: {status}"
        detail = {"status": status}
        if isinstance(record.get("error"), str):
            detail["error"] = record["error"]
        return [_event(kind, summary, n, 0, detail, None)]
    message = record.get("message") if isinstance(record.get("message"), dict) else None
    if not isinstance(message, dict):
        return []
    content = message.get("content")
    role = record.get("role") or "assistant"
    out = []
    i = 0
    text = _text_of(content if not isinstance(content, list) else [b for b in content if isinstance(b, dict) and b.get("type") == "text"])
    if text.strip():
        out.append(_event("turn", text, n, i, {"role": role}, None))
        i += 1
    if isinstance(content, list):
        for block in content:
            if not isinstance(block, dict) or block.get("type") != "tool_use":
                continue
            name = str(block.get("name") or "tool")
            args = block.get("input") if isinstance(block.get("input"), dict) else {}
            ev_kind = _tool_kind(name)
            detail = {"tool": name}
            if isinstance(args.get("command"), str):
                detail["command"] = args["command"]
            path = args.get("path") or args.get("file_path") or args.get("target_file")
            if isinstance(path, str):
                detail["path"] = path
            out.append(_event(ev_kind, _args_summary(name, args), n, i, detail, None))
            i += 1
    return out
