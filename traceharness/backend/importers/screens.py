"""Screenshots of computer-use runs: the picture a step acted on, the picture after it, and where it clicked.

An importer that has the step images builds one `screen` per tool call:

    {"before": "0004.png" | None, "after": "0005.png" | None,
     "click": {"x": 1890.0, "y": 139.5} | None, "drag_from": {...} | None,
     "image": [1920, 1080], "target": "LICENSES & IDS menu item" | None}

`click` is in the image's own pixels, so a viewer marks it at x / image[0], y / image[1]. The names are files the
importer copies into the run's `screens/` folder (Session.media). Coordinates a source records in another space
(OSWorld's Claude agent works on a 1280 x 720 copy of the screen) are scaled here, never in the viewer.
"""
from __future__ import annotations

import os
import re
import struct
from typing import Optional

from traceharness.core.safe_paths import PathRefused, confine

SCREEN_DIR = "screens"
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}\.(png|webp|jpe?g)$")
_PYAUTOGUI_XY = re.compile(
    r"pyautogui\.(click|doubleClick|tripleClick|rightClick|middleClick|moveTo|dragTo|mouseDown|mouseUp)\(\s*"
    r"(?:x\s*=\s*)?(-?\d+(?:\.\d+)?)\s*,\s*(?:y\s*=\s*)?(-?\d+(?:\.\d+)?)")


def image_size(path: str) -> Optional[tuple]:
    """(width, height) of a PNG, WebP or JPEG file from its header; None when unreadable."""
    try:
        with open(path, "rb") as f:
            head = f.read(64 * 1024)
    except OSError:
        return None
    if head[:8] == b"\x89PNG\r\n\x1a\n" and len(head) >= 24:
        return struct.unpack(">II", head[16:24])
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        kind = head[12:16]
        if kind == b"VP8L" and len(head) >= 25:
            b = head[21:25]
            return 1 + (((b[1] & 0x3F) << 8) | b[0]), 1 + (((b[3] & 0xF) << 10) | (b[2] << 2) | ((b[1] & 0xC0) >> 6))
        if len(head) < 30:
            return None
        if kind == b"VP8 ":
            w, h = struct.unpack("<HH", head[26:30])
            return w & 0x3FFF, h & 0x3FFF
        if kind == b"VP8X":
            return 1 + int.from_bytes(head[24:27], "little"), 1 + int.from_bytes(head[27:30], "little")
        return None
    if head[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(head):
            if head[i] != 0xFF:
                i += 1
                continue
            marker = head[i + 1]
            if marker in (0xC0, 0xC1, 0xC2):
                h, w = struct.unpack(">HH", head[i + 5:i + 9])
                return w, h
            i += 2 + struct.unpack(">H", head[i + 2:i + 4])[0]
    return None


def local_image(root: str, rel: str) -> Optional[str]:
    """The real path of root/rel when it stays inside root (symlinks resolved) and is a picture; else None.
    rel comes from the recorded run, so a "../" or a link out of the folder is never copied or served."""
    if not root or not rel:
        return None
    try:
        p = confine(root, *[x for x in rel.replace("\\", "/").split("/") if x not in ("", ".")])
    except PathRefused:
        return None
    return p if os.path.isfile(p) and image_size(p) else None


def point_of(v) -> Optional[dict]:
    """{x, y} from a two-number list such as Claude's `coordinate`; None for anything else."""
    if isinstance(v, (list, tuple)) and len(v) == 2 and all(isinstance(a, (int, float)) and not isinstance(a, bool) for a in v):
        return {"x": float(v[0]), "y": float(v[1])}
    return None


def pyautogui_point(code: str) -> Optional[dict]:
    """The first absolute point a pyautogui script clicks or moves to."""
    m = _PYAUTOGUI_XY.search(code or "")
    return {"x": float(m.group(2)), "y": float(m.group(3))} if m else None


def pyautogui_call(code: str) -> Optional[str]:
    """The pyautogui function behind pyautogui_point (click, moveTo, dragTo, ...)."""
    m = _PYAUTOGUI_XY.search(code or "")
    return m.group(1) if m else None


_ACTIONS = (("drag", "drag"), ("scroll", "scroll"), ("zoom", "zoom"), ("write", "type"), ("type", "type"),
            ("double", "double-click"), ("triple", "triple-click"), ("right", "right-click"), ("middle", "middle-click"),
            ("mousedown", "press"), ("mouse_down", "press"), ("mouseup", "release"), ("mouse_up", "release"),
            ("move", "move"), ("click", "click"))


def pointer_action(name: Optional[str], button: Optional[str] = None) -> str:
    """What a positioned action did, as one word the viewer turns into a verb: click, double-click, right-click,
    scroll, move, drag, type, zoom, press, release, or point when the name says nothing more."""
    n = str(name or "").lower()
    if isinstance(button, str) and button.lower() in ("right", "middle") and "click" in n and "double" not in n:
        return button.lower() + "-click"
    return next((word for key, word in _ACTIONS if key in n), "point")


def scaled(p: Optional[dict], sx: float, sy: float) -> Optional[dict]:
    return {"x": round(p["x"] * sx, 1), "y": round(p["y"] * sy, 1)} if p else None


def screen(before: Optional[str], after: Optional[str], image: Optional[tuple], click: Optional[dict] = None,
           drag_from: Optional[dict] = None, target: Optional[str] = None,
           recorded: Optional[dict] = None, action: Optional[str] = None, later: int = 0,
           step_calls: int = 1, before_step: Optional[int] = None) -> Optional[dict]:
    """One step's screen record, or None when the step has no picture at all. `click` is the action's position,
    whatever the action was (`action`, from pointer_action); `recorded` keeps the point as the source wrote it
    ({x, y, space}) when it had to be converted to the image's pixels. `later` counts the later steps that also ran
    before the After picture was taken, `step_calls` the actions of this step that it follows, and `before_step` the
    earlier step whose screenshot Before is when none was taken for this step."""
    if not before and not after:
        return None
    return {"before": before, "after": after, "click": click, "drag_from": drag_from,
            "image": list(image) if image else None, "target": target or None, "recorded": recorded,
            "action": action if click else None, "after_later_steps": later, "step_calls": step_calls,
            "before_step": before_step}


GRID_RE = re.compile(r"\b0\s*(?:-|\u2013|to)\s*(\d{3,5})\s+grid\b", re.I)


def grid_of(system_prompt: str) -> Optional[int]:
    """N when the agent was told its pointer coordinates are on a 0-N grid over the screenshot (Holo4: 1000)."""
    m = GRID_RE.search(system_prompt or "")
    return int(m.group(1)) if m and int(m.group(1)) > 0 else None
