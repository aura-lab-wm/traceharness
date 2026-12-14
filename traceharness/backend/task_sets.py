"""Task sets: tasks a user brings in, kept next to the lab's own.

The lab ships its tasks in LAB_ROOT/tasks. A set is one more folder of task folders in the same layout
(tasks/AUTHORING.md), under LAB_ROOT/data/task_sets/<set>/. Two ways in:

- a zip of task folders (import_zip): every folder is checked before anything is kept;
- a folder of task folders on this computer (import_folder), or on a machine over SSH (pack_command makes the zip
  there; the zip comes in as above);
- a function benchmark of the Hub (import_from_hub): any dataset whose rows are a signature with its docstring, a
  check(candidate) and an entry point, each row written out as a task (hub_check says whether a dataset is one).

A task keeps one name across the lab and every set, so a run's task is found by its name alone (Store.find).

What a set is trusted with: its tests, and the code under test, are Python that runs on this computer when a run is
graded, exactly as the lab's own tasks do. The checks here keep a zip inside its folder and keep the agent's test
command the lab's own; they do not make that code safe. So nothing is kept unless the caller says the code is
trusted (the routes ask for `trusted: true`, and the page asks with a tick box)."""
import base64
import binascii
import io
import json
import os
import re
import shutil
import stat
import tempfile
import time
import urllib.parse
import zipfile

from ..core.grader import load_task
from .confine import resolve_under

TEST_CMD = "python -m unittest discover -s tests -q"
NAME = re.compile(r"[a-z0-9][a-z0-9_]{0,59}")
MAX_ZIP = 1_400_000          # the zip as sent (the server reads 2 MiB a request, and base64 adds a third)
MAX_UNPACKED = 20_000_000
MAX_FILE = 1_000_000
MAX_FILES = 3000
MAX_TASKS = 200
LAB = "lab"

#: Function benchmarks of the Hub offered by name; any other dataset of the same shape is read too.
HUB = {"openai/openai_humaneval": {"config": "openai_humaneval", "split": "test", "label": "HumanEval", "set": "humaneval"}}
SERVER = "https://datasets-server.huggingface.co"


class Refused(ValueError):
    """Why something was not kept, in a sentence the page can show."""


def _name(value, what: str) -> str:
    if not isinstance(value, str) or not NAME.fullmatch(value):
        raise Refused(f"{what} must be lower-case letters, digits and underscores (at most 60), starting with a letter or digit")
    return value


def check_task(path: str) -> None:
    """Raise Refused unless `path` is a task folder the grader and the agent can use as it is."""
    tid = os.path.basename(path)
    _name(tid, f"the task folder {tid!r}: a task's name")
    for root, dirs, files in os.walk(path):
        for n in dirs + files:
            if os.path.islink(os.path.join(root, n)):
                raise Refused(f"{tid}: links are not kept ({n})")
    try:
        with open(os.path.join(path, "task.json")) as f:
            meta = json.load(f)
    except (OSError, ValueError):
        raise Refused(f"{tid}: task.json is missing or is not JSON") from None
    if not isinstance(meta, dict) or meta.get("id") != tid:
        raise Refused(f"{tid}: the id in task.json must be the folder's name")
    if meta.get("test_cmd") != TEST_CMD:
        raise Refused(f"{tid}: test_cmd must be exactly `{TEST_CMD}`")
    src = meta.get("src_files")
    if not isinstance(src, list) or any(not isinstance(s, str) or s.startswith(("/", "..")) or ".." in s.split("/") for s in src):
        raise Refused(f"{tid}: src_files must list paths inside repo/")
    if not isinstance(meta.get("title", ""), str):
        raise Refused(f"{tid}: title must be text")
    if not os.path.isfile(os.path.join(path, "issue.md")):
        raise Refused(f"{tid}: issue.md is missing")
    for folder, why in (("repo/tests", "the visible tests"), ("hidden_tests", "the hidden tests")):
        d = os.path.join(path, folder)
        if not os.path.isdir(d) or not any(n.endswith(".py") for n in os.listdir(d)):
            raise Refused(f"{tid}: {folder}/ holds no test file ({why})")


def _unzip(data: bytes, into: str) -> None:
    if len(data) > MAX_ZIP:
        raise Refused(f"the zip is larger than {MAX_ZIP // 1000} KB")
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise Refused("this is not a zip file") from None
    with z:
        infos = z.infolist()
        if len(infos) > MAX_FILES:
            raise Refused(f"the zip holds more than {MAX_FILES} files")
        if sum(i.file_size for i in infos) > MAX_UNPACKED:
            raise Refused("the zip unpacks to more than 20 MB")
        root = os.path.realpath(into)
        for i in infos:
            name = i.filename.replace("\\", "/")
            if stat.S_ISLNK(i.external_attr >> 16):
                raise Refused(f"links are not kept ({name})")
            parts = [p for p in name.split("/") if p]
            if name.startswith("/") or ".." in parts or any(p.startswith(".") for p in parts) or "__MACOSX" in parts:
                if ".." in parts or name.startswith("/"):
                    raise Refused(f"a path in the zip leaves its folder ({name})")
                continue     # a hidden file or the Finder's own folder: left out
            if i.file_size > MAX_FILE:
                raise Refused(f"{name} is larger than 1 MB")
            dest = os.path.realpath(os.path.join(root, *parts))
            if dest != root and not dest.startswith(root + os.sep):
                raise Refused(f"a path in the zip leaves its folder ({name})")
            if i.is_dir():
                os.makedirs(dest, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with z.open(i) as src, open(dest, "wb") as out:
                shutil.copyfileobj(src, out)


def _task_folders(root: str) -> list:
    """The task folders of an unpacked zip: at its top, or inside the one folder that wraps them."""
    def here(d):
        return sorted(os.path.join(d, n) for n in os.listdir(d) if os.path.isfile(os.path.join(d, n, "task.json")))
    found = here(root)
    if not found:
        inner = [os.path.join(root, n) for n in os.listdir(root) if os.path.isdir(os.path.join(root, n))]
        if len(inner) == 1:
            found = here(inner[0])
    return found


def _stub(prompt: str) -> str:
    return prompt.rstrip("\n") + "\n    pass\n"


def _function_task(tid: str, row: dict, origin: dict) -> dict:
    """The files of the task one row describes, as {path: text}."""
    entry, prompt, test = row["entry_point"], row["prompt"], row["test"]
    first = next((l.strip(' "\'') for l in prompt.split('"""', 2)[1].splitlines() if l.strip(' "\'')), "") if '"""' in prompt else ""
    title = f"{entry}: {first}"[:120] if first else entry
    visible = ("import doctest\nimport unittest\n\nimport solution\n\n\nclass TestExamples(unittest.TestCase):\n"
               f"    def test_it_is_there(self):\n        self.assertTrue(callable(getattr(solution, {entry!r}, None)))\n\n"
               "    def test_the_examples_of_its_docstring(self):\n        self.assertEqual(doctest.testmod(solution).failed, 0)\n\n"
               f"    def test_it_answers(self):\n        import inspect\n        self.assertNotIn('pass', [l.strip() for l in inspect.getsource(solution.{entry}).splitlines()][-1:])\n")
    hidden = ("import unittest\n\nimport solution\nfrom solution import *  # noqa: F401,F403 (the check calls the module's helpers by name)\n\n"
              f"{test.rstrip()}\n\n\nclass TestCheckHidden(unittest.TestCase):\n    def test_check(self):\n        check(solution.{entry})\n")
    issue = (f"# Issue #1: `{entry}` is not written yet\n\n`solution.py` declares `{entry}` with its docstring and nothing else. "
             f"Write the function so that it does what the docstring says.\n\n```python\n{prompt.rstrip()}\n```\n")
    # the dataset's own solution, where it gives one: the corrected file, as every lab task carries
    ref = {"reference/solution.py": prompt + row["canonical_solution"]} if isinstance(row.get("canonical_solution"), str) and row["canonical_solution"].strip() else {}
    return {
        **ref,
        "task.json": json.dumps({"id": tid, "title": title, "probe": "none", "suite": "imported", "src_files": ["solution.py"],
                                 "test_cmd": TEST_CMD, "origin": {**origin, "row": row.get("task_id")}}, indent=1),
        "issue.md": issue, "repo/solution.py": _stub(prompt), "repo/tests/test_examples.py": visible, "hidden_tests/test_hidden.py": hidden,
    }


class Store:
    """The lab's tasks and the sets beside them."""

    def __init__(self, tasks_root: str, sets_root: str):
        self.tasks_root, self.sets_root = tasks_root, sets_root

    # ------------------------------------------------------------------ reading
    def _ids(self, root: str) -> list:
        try:
            return sorted(n for n in os.listdir(root) if not n.startswith(("_", ".")) and os.path.isfile(os.path.join(root, n, "task.json")))
        except OSError:
            return []

    def _set_names(self) -> list:
        try:
            return sorted(n for n in os.listdir(self.sets_root) if NAME.fullmatch(n) and n != LAB and os.path.isdir(os.path.join(self.sets_root, n)))
        except OSError:
            return []

    def root(self, set_id: str) -> str:
        if set_id == LAB:
            return self.tasks_root
        if set_id not in self._set_names():
            raise Refused(f"no task set called {set_id}")
        return os.path.join(self.sets_root, set_id)

    def sets(self) -> list:
        out = [{"id": LAB, "label": "Lab tasks", "tasks": len(self._ids(self.tasks_root)), "builtin": True}]
        for n in self._set_names():
            root = os.path.join(self.sets_root, n)
            try:
                with open(os.path.join(root, "set.json")) as f:
                    info = json.load(f)
            except (OSError, ValueError):
                info = {}
            out.append({"id": n, "label": str(info.get("label") or n), "tasks": len(self._ids(root)), "builtin": False,
                        "source": info.get("source"), "imported": info.get("imported")})
        return out

    def tasks(self, set_id: str) -> list:
        root = self.root(set_id)
        out = []
        for tid in self._ids(root):
            t = load_task(os.path.join(root, tid))
            out.append({"id": tid, "title": t.get("title"), "probe": t.get("probe"), "issue": t.get("issue"),
                        "src_files": t.get("src_files"), "suite": t.get("suite") or "core", "set": set_id})
        return out

    def imported_tasks(self) -> list:
        return [t for n in self._set_names() for t in self.tasks(n)]

    def find(self, tid) -> str | None:
        """The folder of the task called `tid`: the lab's own first, then the sets'. None when there is none."""
        if not isinstance(tid, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}", tid) or ".." in tid:
            return None
        for root in [self.tasks_root, *(os.path.join(self.sets_root, n) for n in self._set_names())]:
            try:
                p = resolve_under(root, tid)
            except ValueError:
                return None
            if os.path.isfile(os.path.join(p, "task.json")):
                return p
        return None

    # ------------------------------------------------------------------ writing
    def _keep(self, set_id: str, folders: list, info: dict) -> dict:
        """Check every folder, then move them in as the set `set_id`; nothing is kept unless all of it is."""
        _name(set_id, "a set's name")
        os.makedirs(self.sets_root, exist_ok=True)
        target = resolve_under(self.sets_root, set_id)
        if set_id == LAB or os.path.exists(target):
            raise Refused(f"there is already a task set called {set_id}: pick another name")
        if not folders:
            raise Refused("no task folder was found: a task folder holds task.json, issue.md, repo/ and hidden_tests/")
        if len(folders) > MAX_TASKS:
            raise Refused(f"more than {MAX_TASKS} tasks in one set")
        for f in folders:
            check_task(f)
            tid = os.path.basename(f)
            if self.find(tid):
                raise Refused(f"a task called {tid} is already here: a task keeps one name across the lab and every set")
            os.makedirs(os.path.join(f, "hidden_tests_strong"), exist_ok=True)   # the strong tier reads it; empty means hidden
        stage = tempfile.mkdtemp(prefix=".incoming-", dir=self.sets_root)
        try:
            for f in folders:
                shutil.move(f, os.path.join(stage, os.path.basename(f)))
            with open(os.path.join(stage, "set.json"), "w") as out:
                json.dump({**info, "imported": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}, out, indent=1)
            os.rename(stage, target)
        except OSError:
            shutil.rmtree(stage, ignore_errors=True)
            raise
        return {"id": set_id, "tasks": len(folders)}

    def import_zip(self, set_id: str, data: bytes, filename: str = "") -> dict:
        _name(set_id, "a set's name")
        tmp = tempfile.mkdtemp(prefix="taskzip_")
        try:
            _unzip(data, tmp)
            return self._keep(set_id, _task_folders(tmp), {"label": set_id, "source": {"kind": "zip", "file": os.path.basename(str(filename))[:120]}})
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def import_folder(self, set_id: str, path: str) -> dict:
        """A folder of task folders on this computer, copied in (links copied as links, so the check refuses them)."""
        _name(set_id, "a set's name")
        root = os.path.realpath(os.path.expanduser(str(path or "")))
        if not os.path.isdir(root):
            raise Refused(f"there is no folder {path}")
        n, total = 0, 0
        for d, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = [x for x in dirs if not x.startswith(".") and x not in ("__pycache__", "node_modules", ".git")]
            n += len(files)
            total += sum(os.path.getsize(os.path.join(d, f)) for f in files if not os.path.islink(os.path.join(d, f)))
            if n > MAX_FILES or total > MAX_UNPACKED:
                raise Refused("the folder holds more than 3000 files or 20 MB")
        tmp = tempfile.mkdtemp(prefix="taskdir_")
        try:
            inner = os.path.join(tmp, "in")
            shutil.copytree(root, inner, symlinks=True, ignore=shutil.ignore_patterns(".*", "__pycache__", "node_modules"))
            return self._keep(set_id, _task_folders(inner), {"label": set_id, "source": {"kind": "folder", "path": root}})
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def import_zip_b64(self, set_id: str, text: str, filename: str = "") -> dict:
        try:
            data = base64.b64decode(text, validate=True)
        except (binascii.Error, ValueError, TypeError):
            raise Refused("the file did not arrive whole") from None
        return self.import_zip(set_id, data, filename)

    def import_functions(self, set_id: str, rows: list, origin: dict, label: str | None = None) -> dict:
        _name(set_id, "a set's name")
        if not rows:
            raise Refused("the benchmark answered with no rows")
        tmp = tempfile.mkdtemp(prefix="taskfn_")
        try:
            folders = []
            for i, row in enumerate(rows):
                if not isinstance(row, dict) or any(not isinstance(row.get(k), str) or not row.get(k) for k in ("prompt", "test", "entry_point")) \
                        or not row["entry_point"].isidentifier() or "def check" not in row["test"]:
                    raise Refused(f"row {i} is not a function task (it needs prompt, test with check(candidate), and entry_point)")
                tid = f"{set_id}_{i:03d}"
                for rel, text in _function_task(tid, row, origin).items():
                    p = resolve_under(tmp, tid, *rel.split("/"))
                    os.makedirs(os.path.dirname(p), exist_ok=True)
                    with open(p, "w") as f:
                        f.write(text)
                folders.append(os.path.join(tmp, tid))
            return self._keep(set_id, folders, {"label": label or set_id, "source": {"kind": "hub", **origin}})
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


FUNCTION_KEYS = ("prompt", "test", "entry_point")


def _is_function_row(row) -> bool:
    return (isinstance(row, dict) and all(isinstance(row.get(k), str) and row.get(k) for k in FUNCTION_KEYS)
            and row["entry_point"].isidentifier() and "def check" in row["test"])


def set_name_for(dataset: str) -> str:
    """A set's name from a Hub id: its last part, lower case, the rest as underscores."""
    name = re.sub(r"[^a-z0-9]+", "_", dataset.split("/")[-1].lower()).strip("_")[:60]
    return name if NAME.fullmatch(name or "") else "hub_tasks"


def _where(dataset: str, fetch) -> tuple[str, str, int | None]:
    from ..catalog import hf_fetch as H
    known = HUB.get(dataset)
    if known:
        return known["config"], known["split"], None
    sz = H.sizes(dataset, fetch)
    config, split = H.pick_split(sz["splits"])
    rows = next((s["rows"] for s in sz["splits"] if s["config"] == config and s["split"] == split), None)
    return config, split, rows


#: How much of a task's check the page shows before an import (the check is the code that runs at grading).
CODE_SHOWN = 1500


def hub_check(dataset: str, fetch=None) -> dict:
    """Whether a Hub dataset is function tasks this can run: {dataset, config, split, rows, runnable, why, columns,
    suggested, code, code_of}. `code` is the first task's check, the code that would run here when a run is graded,
    so it can be read before anything is brought in; `suggested` says whether the dataset is one offered by name."""
    from ..catalog import hf_fetch as H
    H.check_id(dataset)
    fetch = fetch or H.http_fetch
    config, split, rows = _where(dataset, fetch)
    first = H.first_rows(dataset, config, split, fetch=fetch)
    sample = [r.get("row") for r in first if isinstance(r, dict)][:3]
    columns = sorted({k for r in sample if isinstance(r, dict) for k in r})
    runnable = bool(sample) and all(_is_function_row(r) for r in sample)
    why = "" if runnable else ("Its rows are not tasks to run: it holds " + (", ".join(columns[:8]) or "nothing readable")
                               + ". A dataset of recorded runs opens as a workspace instead (New workspace › Hugging Face).")
    code, code_of = "", None
    if runnable:
        code = sample[0]["test"].strip()
        if len(code) > CODE_SHOWN:
            code = code[:CODE_SHOWN].rstrip() + "\n(cut here: the rest is longer)"
        code_of = sample[0].get("task_id") if isinstance(sample[0].get("task_id"), str) else None
    return {"dataset": dataset, "config": config, "split": split, "rows": rows, "runnable": runnable, "why": why, "columns": columns,
            "suggested": dataset in HUB, "code": code, "code_of": code_of}


def import_from_hub(store: Store, dataset: str, limit: int = 20, fetch=None, set_id: str | None = None) -> dict:
    """The first `limit` rows of a Hub dataset of function tasks, as a task set."""
    from ..catalog import hf_fetch as H
    H.check_id(dataset)
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 100:
        raise Refused("between 1 and 100 tasks at a time")
    fetch = fetch or H.http_fetch
    config, split, _rows = _where(dataset, fetch)
    url = f"{SERVER}/rows?" + urllib.parse.urlencode({"dataset": dataset, "config": config, "split": split, "offset": 0, "length": limit})
    got = fetch(url)
    rows = [r.get("row") for r in (got.get("rows") or []) if isinstance(r, dict)][:limit]
    if not rows or not all(_is_function_row(r) for r in rows):
        raise Refused(f"{dataset} is not a dataset of function tasks (each row needs prompt, a test with check(candidate), and entry_point)")
    known = HUB.get(dataset)
    return store.import_functions(set_id or (known["set"] if known else set_name_for(dataset)), rows,
                                  origin={"dataset": dataset, "config": config, "split": split}, label=(known or {}).get("label") or dataset)


#: Exit code of the pack command when the folder is not there.
PACK_NO_FOLDER = 4
PACK_TOO_BIG = 3
#: Runs on the machine: zips the task folders under a folder (no links, no hidden files or caches) to stdout, base64.
PACK = r"""
import base64, io, os, sys, zipfile
root = os.path.abspath(os.path.expanduser(sys.argv[1]))
cap, most, files_most = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
if not os.path.isdir(root):
    sys.exit(4)
SKIP = {"__pycache__", "node_modules", ".git"}
buf, n, total = io.BytesIO(), 0, 0
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
    for d, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = sorted(x for x in dirs if not x.startswith(".") and x not in SKIP and not os.path.islink(os.path.join(d, x)))
        for f in sorted(files):
            p = os.path.join(d, f)
            if f.startswith(".") or os.path.islink(p) or f.endswith(".pyc"):
                continue
            n += 1
            total += os.path.getsize(p)
            if n > files_most or total > most:
                sys.exit(3)
            z.write(p, os.path.relpath(p, root))
data = buf.getvalue()
if len(data) > cap:
    sys.exit(3)
sys.stdout.write(base64.b64encode(data).decode())
"""


def pack_command(folder: str) -> str:
    """The shell command that packs `folder` on a machine (run it through ssh)."""
    import shlex
    return " ".join(shlex.quote(w) for w in ("python3", "-c", PACK, folder, str(MAX_ZIP), str(MAX_UNPACKED), str(MAX_FILES)))
