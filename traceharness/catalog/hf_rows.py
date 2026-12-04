"""Streaming readers for a downloaded dataset's row files: one row at a time, in bounded memory.

    rows(path) -> iterator of (row, bytes of the file read so far)

A row is a dict; None for a line or element that is not a JSON object; a RowTooLarge for one over MAX_VALUE bytes,
which is skipped without being held in memory (a line is read with a bounded readline and the rest discarded up
to the next newline; a JSON list element is scanned to its end without keeping it). The decompressed bytes of a
.gz file are capped (RATIO times its size on disk, or MAX_DECOMPRESSED, whichever is larger); past that the file
stops with an error.

.jsonl and .jsonl.gz are read line by line; a .json file holding a list is scanned one element at a time (each
element parsed once, when its end is found); a .json holding one object is one row, or its "data" / "rows" list,
read whole only up to MAX_WHOLE; .parquet needs the optional pyarrow package and is read in record batches.
"""
from __future__ import annotations

import gzip
import json
import os
import re
from typing import Iterable, Iterator

ROW_SUFFIXES = (".jsonl", ".jsonl.gz", ".json", ".json.gz", ".parquet")
CHUNK = 1024 * 1024
MAX_VALUE = 64 * 1024 * 1024         # one row (the largest rows seen on the Hub are under 10 MB)
MAX_WHOLE = 256 * 1024 * 1024        # a .json object read whole
MAX_LEAD = 1024 * 1024               # whitespace before the first token, or between two rows
RATIO = 20
MAX_DECOMPRESSED = 8 * 1024 * 1024 * 1024
BATCH = 256
PARQUET_NEEDS = "parquet files need the optional pyarrow package (pip install pyarrow; in a checkout: pip install -e '.[hf]')"
PARQUET_WITH_OTHERS = "; without it the parquet files are left out and the other files still load"
_WS = b" \t\r\n"
_NOT_SEP = re.compile(rb"[^ \t\r\n,]")
_STRUCT = re.compile(rb'["\[\]{}]')
_IN_STRING = re.compile(rb'["\\]')
_SCALAR_END = re.compile(rb"[,\] \t\r\n]")


class RowTooLarge:
    """Stands for a row over MAX_VALUE bytes that was skipped; `size` is how many bytes it had."""

    def __init__(self, size: int):
        self.size = size

    def __str__(self) -> str:
        return f"the row is {self.size:,} bytes, over the {MAX_VALUE:,}-byte limit for one row; skipped"


def pyarrow_available() -> bool:
    try:
        import pyarrow.parquet  # noqa: F401
        return True
    except ImportError:
        return False


def is_row_file(path: str) -> bool:
    return path.lower().endswith(ROW_SUFFIXES)


def decompressed_cap(compressed_size: int) -> int:
    return max(RATIO * compressed_size, MAX_DECOMPRESSED)


class _Source:
    """The file's bytes (decompressed for .gz) with two counters: bytes read from the disk, and bytes produced,
    which may not pass the cap."""

    def __init__(self, path: str):
        self.disk = open(path, "rb")
        self.gz = path.lower().endswith(".gz")
        self.read_disk = 0
        self.produced = 0
        self.f = gzip.GzipFile(fileobj=_Tally(self), mode="rb") if self.gz else self.disk
        self.cap = decompressed_cap(os.path.getsize(path)) if self.gz else None

    def _count(self, b: bytes) -> bytes:
        if not self.gz:
            self.read_disk += len(b)
        self.produced += len(b)
        if self.cap is not None and self.produced > self.cap:
            raise ValueError(f"the file decompressed past {self.cap:,} bytes ({RATIO}x its size, "
                             f"or {MAX_DECOMPRESSED:,}); stopped")
        return b

    def readline(self, limit: int) -> bytes:
        return self._count(self.f.readline(limit))

    def read(self, n: int) -> bytes:
        return self._count(self.f.read(n))

    def chunks(self) -> Iterator[bytes]:
        while True:
            b = self.read(CHUNK)
            if not b:
                return
            yield b

    def close(self) -> None:
        if self.gz:
            self.f.close()
        self.disk.close()


class _Tally:
    """The compressed side of a .gz: counts what is read from the disk."""

    def __init__(self, src: _Source):
        self.src = src

    def read(self, n=-1):
        b = self.src.disk.read(n)
        self.src.read_disk += len(b)
        return b

    def __getattr__(self, name):
        return getattr(self.src.disk, name)


def _parse(b) -> object:
    try:
        v = json.loads(b)
    except ValueError:
        return None
    return v if isinstance(v, dict) else None


def jsonl_rows(path: str) -> Iterator[tuple]:
    src = _Source(path)
    try:
        while True:
            line = src.readline(MAX_VALUE + 1)
            if not line:
                return
            if len(line) > MAX_VALUE and not (len(line) == MAX_VALUE + 1 and line.endswith(b"\n")):
                size, line = len(line), None
                while True:                       # discard the rest of the line, a chunk at a time
                    more = src.readline(CHUNK)
                    size += len(more)
                    if not more or more.endswith(b"\n"):
                        break
                yield RowTooLarge(size), src.read_disk
                continue
            line = line.strip()
            if line:
                yield _parse(line), src.read_disk
    finally:
        src.close()


def array_values(chunks: Iterable[bytes], first: bytes = b"") -> Iterator:
    """The elements of a JSON list arriving in chunks (the first may already be read: `first`). Each element is
    found by scanning only new bytes and parsed once; an element over MAX_VALUE is discarded while it is scanned
    and stands as a RowTooLarge. Non-object elements come out as None."""
    it = iter(chunks)
    buf = bytearray(first)
    lead = 0
    while True:                                   # up to the opening [
        stripped = bytes(buf).lstrip(_WS)
        lead += len(buf) - len(stripped)
        if stripped:
            buf = bytearray(stripped)
            break
        if lead > MAX_LEAD:
            raise ValueError("over 1 MB of whitespace before the first JSON token")
        nxt = next(it, None)
        if nxt is None:
            return
        buf = bytearray(nxt)
    if buf[:1] != b"[":
        raise ValueError("not a JSON list")
    del buf[:1]
    while True:
        gap = 0
        while True:                               # to the start of the next element
            m = _NOT_SEP.search(buf)
            if m:
                del buf[:m.start()]
                break
            gap += len(buf)
            if gap > MAX_LEAD:
                raise ValueError("over 1 MB of whitespace between two rows of the JSON list")
            nxt = next(it, None)
            if nxt is None:
                raise ValueError("the JSON list ends without its closing ]")
            buf = bytearray(nxt)
        if buf[0] == ord("]"):
            return
        end, dropped = _scan_value(buf, it)
        if end is None:
            yield RowTooLarge(dropped)
            continue
        yield _parse(bytes(buf[:end]))
        del buf[:end]


def _scan_value(buf: bytearray, it) -> tuple:
    """Find the end of the element that starts at buf[0], reading more chunks into buf as needed.
    (end index, 0) when it is kept; (None, size) when it was over MAX_VALUE: then buf holds only what follows it."""
    i, depth, in_str = 0, 0, False
    c = buf[0]
    scalar = c not in b'{["'
    if c == ord('"'):
        in_str, i = True, 1
    dropped, too_big = 0, False
    while True:
        end = None
        if in_str:
            m = _IN_STRING.search(buf, i)
            if m is None:
                i = len(buf)
            elif buf[m.start()] == ord("\\"):
                if m.start() + 1 < len(buf):
                    i = m.start() + 2
                    continue
                i = m.start()
                m = None
            else:
                in_str, i = False, m.end()
                if depth == 0:
                    end = i
        elif scalar:
            m = _SCALAR_END.search(buf, i)
            if m is None:
                i = len(buf)
            else:
                end = m.start()
        else:
            m = _STRUCT.search(buf, i)
            if m is None:
                i = len(buf)
            else:
                ch, i = buf[m.start()], m.end()
                if ch == ord('"'):
                    in_str = True
                elif ch in b"{[":
                    depth += 1
                else:
                    depth -= 1
                    if depth == 0:
                        end = i
        if end is not None:
            if too_big:
                del buf[:end]
                return None, dropped + end
            return end, 0
        if m is not None:
            continue
        if not too_big and len(buf) > MAX_VALUE:
            too_big = True
        if too_big:                               # keep the scan state, not the bytes
            dropped += i
            del buf[:i]
            i = 0
        nxt = next(it, None)
        if nxt is None:
            raise ValueError("the JSON list ends in the middle of a row")
        buf += nxt


def json_rows(path: str) -> Iterator[tuple]:
    """A JSON list scanned element by element, else the one object (or its data / rows list)."""
    src = _Source(path)
    try:
        chunks = src.chunks()
        head, lead = b"", 0
        for b in chunks:
            s = b.lstrip(_WS)
            lead += len(b) - len(s)
            if s:
                head = s
                break
            if lead > MAX_LEAD:
                raise ValueError("over 1 MB of whitespace before the first JSON token")
        if not head:
            return
        if head[:1] == b"[":
            for v in array_values(chunks, head):
                yield v, src.read_disk
            return
        whole = bytearray(head)
        for b in chunks:
            whole += b
            if len(whole) > MAX_WHOLE:
                raise ValueError("a .json file that is not a list is read whole, and this one is over 256 MB")
        try:
            v = json.loads(bytes(whole))
        except ValueError:
            raise ValueError("the .json file is not valid JSON") from None
        items = next((v[k] for k in ("data", "rows", "instances", "trajectories")
                      if isinstance(v, dict) and isinstance(v.get(k), list)), None)
        if items is not None:
            for x in items:
                yield (x if isinstance(x, dict) else None), src.read_disk
        else:
            yield (v if isinstance(v, dict) else None), src.read_disk
    finally:
        src.close()


def parquet_rows(path: str, batch: int = BATCH) -> Iterator[tuple]:
    try:
        import pyarrow.parquet as pq
    except ImportError:
        raise RuntimeError(PARQUET_NEEDS) from None
    pf = pq.ParquetFile(path)
    total, size, done = pf.metadata.num_rows or 1, os.path.getsize(path), 0
    for b in pf.iter_batches(batch_size=batch):
        for r in b.to_pylist():
            done += 1
            yield (r if isinstance(r, dict) else None), int(size * done / total)


def rows(path: str) -> Iterator[tuple]:
    p = path.lower()
    if p.endswith(".parquet"):
        return parquet_rows(path)
    if p.endswith((".jsonl", ".jsonl.gz")):
        return jsonl_rows(path)
    return json_rows(path)
