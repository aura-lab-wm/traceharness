"""The saved-workspace document: its schema, limits and validation (workspaces_api.py stores it).

Every write goes through these models, so a file on disk is always one a reader can open: ids and keys of
plain characters, one-line specs, bounded lists, finite coordinates and pins of flat plain values.
"""
from __future__ import annotations

import re
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, JsonValue, field_validator, model_validator

SCHEMA_VERSION = 1
ID_RE = re.compile(r"^w-[0-9a-f]{12}$")
DIR_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
#: the largest workspace file and request body
MAX_BYTES = 2 * 1024 * 1024
MAX_WORKSPACES = 500
NAME_MAX = 120
TEXT_MAX = 20_000
SPEC_MAX = 1024
LIMITS = {"tabs": 40, "tab_state": 2000, "pins": 1000, "notes": 1000, "reviews": 2000, "cards": 1000,
          "links": 2000, "scroll": 400}
COORD_MAX = 1_000_000.0
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_PLAIN_KEY = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
_ITEM_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")


def _line(v: str, limit: int, what: str) -> str:
    if not isinstance(v, str) or len(v) > limit or _CONTROL.search(v):
        raise ValueError(f"{what} must be one line of at most {limit} characters")
    return v


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Pane(_Strict):
    tabs: list[str] = Field(min_length=1, max_length=LIMITS["tabs"])
    active: int = Field(default=0, ge=0, le=LIMITS["tabs"] - 1)

    @field_validator("tabs")
    @classmethod
    def _specs(cls, v):
        return [_line(s, SPEC_MAX, "a tab") for s in v if s]


class Args(_Strict):
    """The hash's query arguments a workspace keeps, written as the hash writes them (route.js)."""
    c: Optional[str] = Field(default=None, max_length=600)
    o: Optional[Literal["visible", "hidden", "strengthened"]] = None
    sel: Optional[str] = Field(default=None, max_length=600)
    dock: Optional[Literal["buddy", "log", "capture", "case", "agent"]] = None

    @field_validator("c", "sel")
    @classmethod
    def _plain(cls, v):
        return None if v is None else _line(v, 600, "an argument")


class TabEntry(_Strict):
    spec: str = Field(max_length=SPEC_MAX)
    key: str = Field(max_length=200)
    value: JsonValue = None


class Note(_Strict):
    id: str
    text: str = Field(max_length=TEXT_MAX)
    at: str = Field(default="", max_length=40)
    ref: Optional[str] = Field(default=None, max_length=SPEC_MAX)

    @field_validator("id")
    @classmethod
    def _id(cls, v):
        if not _ITEM_ID.match(v):
            raise ValueError("a note id is 1 to 64 plain characters")
        return v


class Review(_Strict):
    text: str = Field(default="", max_length=TEXT_MAX)
    status: Literal["reviewed", "unreviewed"] = "unreviewed"
    saved: Optional[str] = Field(default=None, max_length=40)


class Card(_Strict):
    id: str
    kind: str
    ref: str = Field(default="", max_length=SPEC_MAX)
    x: float = 0
    y: float = 0
    w: float = Field(default=240, ge=0, le=COORD_MAX)
    h: float = Field(default=160, ge=0, le=COORD_MAX)

    @field_validator("id")
    @classmethod
    def _id(cls, v):
        if not _ITEM_ID.match(v):
            raise ValueError("a card id is 1 to 64 plain characters")
        return v

    @field_validator("kind")
    @classmethod
    def _kind(cls, v):
        if not _PLAIN_KEY.match(v):
            raise ValueError("a card kind is a short lower-case word")
        return v

    @field_validator("x", "y")
    @classmethod
    def _coord(cls, v):
        if not (-COORD_MAX <= v <= COORD_MAX):      # also refuses NaN
            raise ValueError("a coordinate is a finite number")
        return v


class Link(_Strict):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    src: str = Field(alias="from", max_length=64)
    to: str = Field(max_length=64)
    kind: str = Field(default="link", max_length=32)


class Canvas(_Strict):
    cards: list[Card] = Field(default_factory=list, max_length=LIMITS["cards"])
    links: list[Link] = Field(default_factory=list, max_length=LIMITS["links"])


class ScrollAt(_Strict):
    top: int = Field(default=0, ge=0, le=10_000_000)
    win: int = Field(default=0, ge=0, le=10_000_000)


def _pin(v: Any) -> dict:
    """A pinned item (caseFile.js): an id, then flat fields of plain values."""
    if not isinstance(v, dict) or not isinstance(v.get("id"), str) or not 0 < len(v["id"]) <= SPEC_MAX:
        raise ValueError("a pin is an object with an id")
    if len(v) > 24:
        raise ValueError("a pin has at most 24 fields")
    out = {}
    for k, x in v.items():
        if not isinstance(k, str) or not _PLAIN_KEY.match(k):
            raise ValueError("pin field names are short lower-case words")
        if isinstance(x, str):
            if len(x) > TEXT_MAX:
                raise ValueError("a pin's text is too long")
        elif isinstance(x, float):
            if x != x or x in (float("inf"), float("-inf")):
                raise ValueError("a pin's number is finite")
        elif x is not None and not isinstance(x, (bool, int)):
            raise ValueError("a pin holds plain values only")
        out[k] = x
    return out


class State(_Strict):
    panes: list[Pane] = Field(default_factory=list, max_length=2)
    focus: int = Field(default=0, ge=0, le=1)
    args: Args = Field(default_factory=Args)
    tab_state: list[TabEntry] = Field(default_factory=list, max_length=LIMITS["tab_state"])
    pins: list[dict] = Field(default_factory=list, max_length=LIMITS["pins"])
    notes: list[Note] = Field(default_factory=list, max_length=LIMITS["notes"])
    reviews: dict[str, Review] = Field(default_factory=dict, max_length=LIMITS["reviews"])
    canvas: Canvas = Field(default_factory=Canvas)
    scroll: dict[str, ScrollAt] = Field(default_factory=dict, max_length=LIMITS["scroll"])

    @field_validator("pins", mode="before")
    @classmethod
    def _pins(cls, v):
        if not isinstance(v, list):
            raise ValueError("pins is a list")
        return [_pin(x) for x in v]

    @field_validator("reviews", "scroll")
    @classmethod
    def _keys(cls, v):
        for k in v:
            _line(k, SPEC_MAX, "a key")
        return v


STATE_PARTS = tuple(State.model_fields)


class CreateIn(_Strict):
    dir: str
    name: Optional[str] = None
    state: Optional[State] = None


class PutIn(_Strict):
    revision: int = Field(ge=1)
    name: str
    state: State


class PatchIn(_Strict):
    revision: int = Field(ge=1)
    name: Optional[str] = None
    state: Optional[dict] = None

    @model_validator(mode="after")
    def _parts(self):
        if self.state is not None:
            unknown = set(self.state) - set(STATE_PARTS)
            if unknown:
                raise ValueError(f"unknown state parts: {', '.join(sorted(unknown))}")
        return self
