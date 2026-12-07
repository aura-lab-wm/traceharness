"""The wheel copied to another machine (docs/REMOTE.md): the TraceHarness running here, so both ends are one build.

From a checkout (pyproject.toml beside the package) pip builds it; an installed copy is repacked from the files its
RECORD lists. Either way it is cached by version and content, so the second connection copies nothing new.
"""
from __future__ import annotations

import base64
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

CACHE = Path.home() / ".cache" / "traceharness" / "remote"
# what never reaches the wheel: the console's sources and modules, and caches
SKIP_DIRS = {"node_modules", "__pycache__", ".pytest_cache", ".mypy_cache"}
SKIP_PATHS = {os.path.join("frontend", "src")}


def _package_dir() -> Path:
    import traceharness
    return Path(traceharness.__file__).resolve().parent


def _checkout_tag(root: Path, pkg: Path) -> str:
    m = re.search(r'(?m)^version\s*=\s*"([^"]+)"', (root / "pyproject.toml").read_text(encoding="utf-8"))
    version = m.group(1) if m else "0"
    h = hashlib.sha256()
    for name in ("pyproject.toml", "setup.py"):
        if (root / name).exists():
            h.update((root / name).read_bytes())
    for dirpath, dirnames, filenames in os.walk(pkg):
        rel_dir = os.path.relpath(dirpath, pkg)
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and os.path.join(rel_dir, d).lstrip("./") not in SKIP_PATHS)
        for f in sorted(filenames):
            if f.endswith((".pyc", ".pyo")):
                continue
            path = os.path.join(dirpath, f)
            h.update(os.path.relpath(path, pkg).encode() + b"\0")
            with open(path, "rb") as fh:
                h.update(hashlib.sha256(fh.read()).digest())
    return f"{version}-{h.hexdigest()[:12]}"


def _dist_info(site: Path) -> Path | None:
    found = sorted(site.glob("traceharness-*.dist-info"))
    return found[-1] if found else None


def _repack(site: Path, info: Path, out: Path) -> Path:
    """A wheel of the files `info`/RECORD lists inside `site`, with a fresh RECORD."""
    version = re.search(r"(?m)^Version:\s*(\S+)", (info / "METADATA").read_text(encoding="utf-8")).group(1)
    wheel = out / f"traceharness-{version}-py3-none-any.whl"
    record_name = f"{info.name}/RECORD"
    rows = []
    with zipfile.ZipFile(wheel, "w", zipfile.ZIP_DEFLATED) as z:
        for line in (info / "RECORD").read_text(encoding="utf-8").splitlines():
            rel = line.rsplit(",", 2)[0] if line.strip() else ""
            # scripts outside site-packages, pip's own notes and the old RECORD stay behind
            if not rel or rel.startswith("..") or rel == record_name or rel.endswith(("/INSTALLER", "/REQUESTED", "/direct_url.json")):
                continue
            data = (site / rel).read_bytes()
            z.writestr(rel, data)
            digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
            rows.append(f"{rel},sha256={digest},{len(data)}")
        rows.append(f"{record_name},,")
        z.writestr(record_name, "\n".join(rows) + "\n")
    return wheel


def local_tag(pkg_dir: Path | None = None) -> str:
    """"<version>-<12 hex of the content>" of the TraceHarness in `pkg_dir` (default: the running one), without building."""
    pkg = Path(pkg_dir) if pkg_dir else _package_dir()
    root = pkg.parent
    if (root / "pyproject.toml").exists():
        return _checkout_tag(root, pkg)
    info = _dist_info(root)
    if info is None:
        raise RuntimeError(f"cannot tell which TraceHarness this is: no pyproject.toml or dist-info beside {pkg}")
    return re.search(r"(?m)^Version:\s*(\S+)", (info / "METADATA").read_text(encoding="utf-8")).group(1) + "-" \
        + hashlib.sha256((info / "RECORD").read_bytes()).hexdigest()[:12]


def local_wheel(cache: Path = CACHE, *, pkg_dir: Path | None = None, build=subprocess.run) -> tuple[Path, str]:
    """(wheel path, tag) of the TraceHarness in `pkg_dir` (default: the running one)."""
    pkg = Path(pkg_dir) if pkg_dir else _package_dir()
    root = pkg.parent
    checkout = (root / "pyproject.toml").exists()
    info = None if checkout else _dist_info(root)
    tag = local_tag(pkg)
    target = Path(cache) / tag
    done = sorted(target.glob("traceharness-*.whl")) if target.exists() else []
    if done:
        return done[0], tag
    tmp = Path(tempfile.mkdtemp(prefix="th-wheel-"))
    try:
        if checkout:
            build([sys.executable, "-m", "pip", "wheel", "--no-deps", "--quiet", "-w", str(tmp), str(root)],
                  check=True, capture_output=True, text=True)
            wheel = sorted(tmp.glob("traceharness-*.whl"))[0]
        else:
            wheel = _repack(root, info, tmp)
        target.mkdir(parents=True, exist_ok=True)
        final = target / wheel.name
        shutil.move(str(wheel), final)
        return final, tag
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
