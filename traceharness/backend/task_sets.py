"""Task sets: tasks a user brings in, kept next to the lab's own.

The lab ships its tasks in LAB_ROOT/tasks. A set is one more folder of task folders in the same layout
(tasks/AUTHORING.md), under LAB_ROOT/data/task_sets/<set>/. Two ways in:

- a zip of task folders (import_zip): every folder is checked before anything is kept;
- a function benchmark of the Hub (import_from_hub): each row (a signature with its docstring, and a check) is
  written out as a task. Only the benchmarks named in HUB are read, since their checks are code that runs here.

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

TEST_CMD = "python -m unittest discover -s tests -q"
NAME = re.compile(r"[a-z0-9][a-z0-9_]{0,59}")
MAX_ZIP = 1_400_000          # the zip as sent (the server reads 2 MiB a request, and base64 adds a third)
MAX_UNPACKED = 20_000_000
MAX_FILE = 1_000_000
MAX_FILES = 3000
MAX_TASKS = 200
LAB = "lab"

#: The function benchmarks of the Hub this reads: {dataset: (config, split, the row's keys)}.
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
            p = os.path.join(root, tid)
            if os.path.isfile(os.path.join(p, "task.json")):
                return p
        return None

    # ------------------------------------------------------------------ writing
    def _keep(self, set_id: str, folders: list, info: dict) -> dict:
        """Check every folder, then move them in as the set `set_id`; nothing is kept unless all of it is."""
        _name(set_id, "a set's name")
        if set_id == LAB or os.path.exists(os.path.join(self.sets_root, set_id)):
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
        os.makedirs(self.sets_root, exist_ok=True)
        stage = tempfile.mkdtemp(prefix=".incoming-", dir=self.sets_root)
        try:
            for f in folders:
                shutil.move(f, os.path.join(stage, os.path.basename(f)))
            with open(os.path.join(stage, "set.json"), "w") as out:
                json.dump({**info, "imported": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}, out, indent=1)
            os.rename(stage, os.path.join(self.sets_root, set_id))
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
                    p = os.path.join(tmp, tid, rel)
                    os.makedirs(os.path.dirname(p), exist_ok=True)
                    with open(p, "w") as f:
                        f.write(text)
                folders.append(os.path.join(tmp, tid))
            return self._keep(set_id, folders, {"label": label or set_id, "source": {"kind": "hub", **origin}})
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


def import_from_hub(store: Store, dataset: str, limit: int = 20, fetch=None, set_id: str | None = None) -> dict:
    """The first `limit` rows of one of the HUB benchmarks, as a task set."""
    known = HUB.get(dataset)
    if not known:
        raise Refused("only these benchmarks are read as tasks: " + ", ".join(sorted(HUB)))
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 100:
        raise Refused("between 1 and 100 tasks at a time")
    if fetch is None:
        from ..catalog.hf_fetch import http_fetch as fetch
    url = f"{SERVER}/rows?" + urllib.parse.urlencode({"dataset": dataset, "config": known["config"], "split": known["split"], "offset": 0, "length": limit})
    got = fetch(url)
    rows = [r.get("row") for r in (got.get("rows") or []) if isinstance(r, dict)][:limit]
    return store.import_functions(set_id or known["set"], rows, origin={"dataset": dataset, "config": known["config"], "split": known["split"]}, label=known["label"])
