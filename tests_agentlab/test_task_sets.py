"""Task sets: tasks a user brings in (a zip of task folders, or a function benchmark from the Hub) next to the lab's
own. Every folder is checked on the way in; nothing here needs the network (the Hub's rows are given by hand)."""
import base64
import io
import json
import os
import tempfile
import unittest
import zipfile

from traceharness.backend import task_sets as T
from traceharness.core.grader import grade, load_task

CMD = "python -m unittest discover -s tests -q"


def a_task(tid="adder", *, cmd=CMD, bug="a - b"):
    """The files of one small task, as {path: text}."""
    return {
        f"{tid}/task.json": json.dumps({"id": tid, "title": "add adds", "probe": "none", "src_files": ["calc/ops.py"], "test_cmd": cmd}),
        f"{tid}/issue.md": "# Issue #1: add subtracts\n\nadd(2, 3) gives -1.\n",
        f"{tid}/repo/calc/__init__.py": "",
        f"{tid}/repo/calc/ops.py": f"def add(a, b):\n    return {bug}\n",
        f"{tid}/repo/tests/test_ops.py": "import unittest\nfrom calc.ops import add\n\n\nclass TestAdd(unittest.TestCase):\n    def test_small(self):\n        self.assertEqual(add(2, 3), 5)\n",
        f"{tid}/hidden_tests/test_hidden.py": "import unittest\nfrom calc.ops import add\n\n\nclass TestAddHidden(unittest.TestCase):\n    def test_zero(self):\n        self.assertEqual(add(0, 0), 0)\n\n    def test_neg(self):\n        self.assertEqual(add(-2, 5), 3)\n",
    }


def zipped(files, links=()):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, text in files.items():
            z.writestr(name, text)
        for name, target in links:
            info = zipfile.ZipInfo(name)
            info.external_attr = 0o120777 << 16
            z.writestr(info, target)
    return buf.getvalue()


class Base(unittest.TestCase):
    def setUp(self):
        self.lab = os.path.realpath(tempfile.mkdtemp())
        self.tasks = os.path.join(self.lab, "tasks")
        self.sets = os.path.join(self.lab, "data", "task_sets")
        os.makedirs(os.path.join(self.tasks, "t01_slugify"))
        with open(os.path.join(self.tasks, "t01_slugify", "task.json"), "w") as f:
            json.dump({"id": "t01_slugify", "title": "slug", "src_files": [], "test_cmd": CMD}, f)
        with open(os.path.join(self.tasks, "t01_slugify", "issue.md"), "w") as f:
            f.write("# Issue\n")
        self.store = T.Store(self.tasks, self.sets)


class ZipImportTest(Base):
    def test_a_zip_of_task_folders_becomes_a_set_whose_tasks_can_be_graded(self):
        made = self.store.import_zip("mine", zipped({**a_task("adder"), **a_task("adder_two")}))
        self.assertEqual(made, {"id": "mine", "tasks": 2})
        self.assertEqual([s["id"] for s in self.store.sets()], ["lab", "mine"])
        self.assertEqual(self.store.sets()[1]["tasks"], 2)
        self.assertEqual([t["id"] for t in self.store.tasks("mine")], ["adder", "adder_two"])
        self.assertEqual(self.store.tasks("mine")[0]["set"], "mine")
        path = self.store.find("adder")
        self.assertEqual(path, os.path.join(self.sets, "mine", "adder"))
        # the bugged repo fails the hidden tier; the folder the strong tier reads was made for it
        g = grade(path, os.path.join(path, "repo"))
        self.assertFalse(g["hidden"])
        self.assertTrue(os.path.isdir(os.path.join(path, "hidden_tests_strong")))
        self.assertEqual(load_task(path)["test_cmd"], CMD)

    def test_a_zip_with_one_folder_around_the_tasks_is_read_too(self):
        files = {f"pack/{k}": v for k, v in a_task("adder").items()}
        self.assertEqual(self.store.import_zip("mine", zipped(files))["tasks"], 1)

    def test_the_lab_task_wins_and_is_found_first(self):
        self.assertEqual(self.store.find("t01_slugify"), os.path.join(self.tasks, "t01_slugify"))
        self.assertIsNone(self.store.find("nope"))
        self.assertIsNone(self.store.find("../etc"))

    def test_it_refuses_what_it_should(self):
        ok = a_task("adder")
        cases = {
            "a task that would run another command": a_task("adder", cmd="rm -rf ~ ; python -m unittest"),
            "a name the lab already has": a_task("t01_slugify"),
            "no hidden tests": {k: v for k, v in ok.items() if "hidden_tests" not in k},
            "no visible tests": {k: v for k, v in ok.items() if "/repo/tests/" not in k},
            "no issue": {k: v for k, v in ok.items() if not k.endswith("issue.md")},
            "an id that is not the folder's name": {**ok, "adder/task.json": json.dumps({"id": "other", "title": "x", "src_files": [], "test_cmd": CMD})},
            "a path that climbs out": {**ok, "adder/../../evil.py": "x = 1\n"},
            "nothing that is a task": {"readme.txt": "hello"},
        }
        for why, files in cases.items():
            with self.subTest(why), self.assertRaises(T.Refused):
                self.store.import_zip("mine", zipped(files))
            self.assertFalse(os.path.exists(os.path.join(self.sets, "mine")), why)
        with self.assertRaises(T.Refused):
            self.store.import_zip("mine", zipped(ok, links=[("adder/repo/link", "/etc/passwd")]))
        with self.assertRaises(T.Refused):
            self.store.import_zip("../up", zipped(ok))
        with self.assertRaises(T.Refused):
            self.store.import_zip("lab", zipped(ok))
        with self.assertRaises(T.Refused):
            self.store.import_zip("mine", b"not a zip")
        with self.assertRaises(T.Refused):
            self.store.import_zip("mine", b"0" * (T.MAX_ZIP + 1))

    def test_a_set_is_not_written_twice_and_two_sets_cannot_share_a_task_name(self):
        self.store.import_zip("mine", zipped(a_task("adder")))
        with self.assertRaises(T.Refused):
            self.store.import_zip("mine", zipped(a_task("other")))
        with self.assertRaises(T.Refused):
            self.store.import_zip("second", zipped(a_task("adder")))


ROWS = [
    {"task_id": "HumanEval/0", "entry_point": "double", "prompt": 'def double(x: int) -> int:\n    """ Return twice x.\n    >>> double(2)\n    4\n    """\n',
     "canonical_solution": "    return 2 * x\n", "test": "\n\nMETADATA = {}\n\n\ndef check(candidate):\n    assert candidate(3) == 6\n    assert candidate(0) == 0\n"},
    {"task_id": "HumanEval/1", "entry_point": "last", "prompt": 'from typing import List\n\n\ndef last(xs: List[int]) -> int:\n    """ Return the last item.\n    """\n',
     "canonical_solution": "    return xs[-1]\n", "test": "def check(candidate):\n    assert candidate([1, 2]) == 2\n"},
]


class FunctionBenchmarkTest(Base):
    def test_rows_become_tasks_the_stub_fails_and_the_reference_passes(self):
        made = self.store.import_functions("humaneval", ROWS, origin={"dataset": "openai/openai_humaneval"})
        self.assertEqual(made, {"id": "humaneval", "tasks": 2})
        ids = [t["id"] for t in self.store.tasks("humaneval")]
        self.assertEqual(ids, ["humaneval_000", "humaneval_001"])
        path = self.store.find("humaneval_000")
        t = load_task(path)
        self.assertEqual(t["src_files"], ["solution.py"])
        self.assertIn("double", t["title"])
        self.assertIn("def double", t["issue"])
        with open(os.path.join(path, "reference", "solution.py")) as f:
            self.assertEqual(f.read(), ROWS[0]["prompt"] + ROWS[0]["canonical_solution"])
        # as given, the function does nothing: the examples and the hidden check both fail
        g = grade(path, os.path.join(path, "repo"))
        self.assertFalse(g["visible"])
        self.assertFalse(g["hidden"])
        # with the dataset's own solution in place, every tier passes
        work = tempfile.mkdtemp()
        import shutil
        shutil.copytree(os.path.join(path, "repo"), work, dirs_exist_ok=True)
        with open(os.path.join(work, "solution.py"), "w") as f:
            f.write(ROWS[0]["prompt"] + ROWS[0]["canonical_solution"])
        g = grade(path, work)
        self.assertTrue(g["visible"] and g["hidden"] and g["strong"], g["logs"])

    def test_a_row_that_is_not_a_function_task_is_refused(self):
        with self.assertRaises(T.Refused):
            self.store.import_functions("x", [{"task_id": "a", "prompt": "def f(): pass"}], origin={})
        with self.assertRaises(T.Refused):
            self.store.import_functions("x", [], origin={})

    def test_the_hub_reader_asks_only_for_a_benchmark_it_knows(self):
        asked = []

        def fetch(url):
            asked.append(url)
            return {"rows": [{"row": r} for r in ROWS], "num_rows_total": 164}
        made = T.import_from_hub(self.store, "openai/openai_humaneval", limit=2, fetch=fetch)
        self.assertEqual(made["tasks"], 2)
        self.assertIn("dataset=openai%2Fopenai_humaneval", asked[0])
        self.assertIn("length=2", asked[0])
        # a benchmark offered by name is read where it is known to be, without asking the Hub for its splits
        self.assertFalse([u for u in asked if "/size?" in u])


class HubAnyTest(Base):
    """Any Hub dataset whose rows are function tasks (prompt, test with check(candidate), entry_point) can be brought in;
    one that holds something else (recorded runs) is said not to be runnable, with the columns it has."""

    def fake(self, rows, splits=(("default", "test", 2),)):
        asked = []

        def fetch(url):
            asked.append(url)
            if "/size?" in url:
                return {"size": {"dataset": {"num_rows": 2}, "splits": [{"config": c, "split": s, "num_rows": n} for c, s, n in splits]}}
            if "/first-rows?" in url or "/rows?" in url:
                return {"rows": [{"row": r, "truncated_cells": []} for r in rows], "num_rows_total": len(rows)}
            raise AssertionError(url)
        return fetch, asked

    def test_a_dataset_of_function_tasks_is_runnable_and_comes_in_under_its_own_name(self):
        fetch, asked = self.fake(ROWS)
        c = T.hub_check("someone/My-Bench", fetch=fetch)
        self.assertEqual((c["runnable"], c["config"], c["split"], c["rows"]), (True, "default", "test", 2))
        made = T.import_from_hub(self.store, "someone/My-Bench", limit=2, fetch=fetch)
        self.assertEqual(made, {"id": "my_bench", "tasks": 2})
        self.assertEqual([t["id"] for t in self.store.tasks("my_bench")], ["my_bench_000", "my_bench_001"])

    def test_the_check_shows_the_code_that_would_run_and_whether_the_dataset_is_a_suggested_one(self):
        fetch, _ = self.fake(ROWS)
        c = T.hub_check("someone/My-Bench", fetch=fetch)
        self.assertFalse(c["suggested"])
        self.assertIn("def check(candidate)", c["code"])
        self.assertIn("assert candidate(3) == 6", c["code"])
        self.assertEqual(c["code_of"], "HumanEval/0")
        long = [{**ROWS[0], "test": "def check(candidate):\n" + "    assert candidate(1) == 2\n" * 400}]
        fetch, _ = self.fake(long)
        c = T.hub_check("someone/Long-Bench", fetch=fetch)
        self.assertLessEqual(len(c["code"]), T.CODE_SHOWN + 40)
        self.assertTrue(c["code"].endswith("(cut here: the rest is longer)"))
        fetch, _ = self.fake(ROWS)
        self.assertTrue(T.hub_check("openai/openai_humaneval", fetch=fetch)["suggested"])

    def test_a_dataset_of_recorded_runs_is_not_runnable_and_says_what_it_holds(self):
        fetch, _ = self.fake([{"messages": [], "reward": 1.0, "instance_id": "x"}])
        c = T.hub_check("someone/agent-traces", fetch=fetch)
        self.assertFalse(c["runnable"])
        self.assertIn("instance_id", c["columns"])
        self.assertIn("recorded runs", c["why"])
        with self.assertRaises(T.Refused):
            T.import_from_hub(self.store, "someone/agent-traces", limit=2, fetch=fetch)


class FolderTest(Base):
    def write(self, root, files):
        for rel, text in files.items():
            p = os.path.join(root, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w") as f:
                f.write(text)

    def test_a_folder_of_task_folders_on_this_computer_comes_in_checked(self):
        src = tempfile.mkdtemp()
        self.write(src, {**a_task("adder"), **a_task("adder_two")})
        self.assertEqual(self.store.import_folder("mine", src), {"id": "mine", "tasks": 2})
        self.assertTrue(os.path.isdir(os.path.join(src, "adder")))          # the folder itself is left as it was

    def test_a_folder_with_a_link_or_nothing_in_it_is_refused(self):
        src = tempfile.mkdtemp()
        self.write(src, a_task("adder"))
        os.symlink("/etc/passwd", os.path.join(src, "adder", "repo", "link"))
        with self.assertRaises(T.Refused):
            self.store.import_folder("mine", src)
        with self.assertRaises(T.Refused):
            self.store.import_folder("other", tempfile.mkdtemp())
        with self.assertRaises(T.Refused):
            self.store.import_folder("other", os.path.join(src, "no-such-folder"))

    def test_the_machine_side_packs_a_folder_into_a_zip_this_side_reads(self):
        import subprocess
        src = tempfile.mkdtemp()
        self.write(src, {**a_task("adder"), ".hidden/x.py": "x = 1\n", "adder/__pycache__/y.pyc": "z"})
        os.symlink("/etc/passwd", os.path.join(src, "adder", "repo", "link"))
        cmd = T.pack_command(src)
        out = subprocess.run(["sh", "-c", cmd], capture_output=True, text=True, check=True).stdout
        data = base64.b64decode(out)
        names = zipfile.ZipFile(io.BytesIO(data)).namelist()
        self.assertIn("adder/task.json", names)
        self.assertFalse([n for n in names if ".hidden" in n or "__pycache__" in n or n.endswith("/link")])
        self.assertEqual(self.store.import_zip("mine", data)["tasks"], 1)
        missing = subprocess.run(["sh", "-c", T.pack_command(os.path.join(src, "nope"))], capture_output=True, text=True)
        self.assertEqual(missing.returncode, T.PACK_NO_FOLDER)


class PayloadTest(Base):
    def test_a_zip_arrives_as_base64_text(self):
        data = base64.b64encode(zipped(a_task("adder"))).decode()
        self.assertEqual(self.store.import_zip_b64("mine", data)["tasks"], 1)
        with self.assertRaises(T.Refused):
            self.store.import_zip_b64("other", "%%% not base64 %%%")


class ApiTest(Base):
    def setUp(self):
        super().setUp()
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from traceharness.backend.task_sets_api import make_router
        self.changed = []
        app = FastAPI()
        app.include_router(make_router(self.store, changed=lambda: self.changed.append(1)))
        self.c = TestClient(app)

    def test_it_lists_the_sets_and_takes_a_zip(self):
        got = self.c.get("/api/task-sets").json()
        self.assertEqual([s["id"] for s in got["sets"]], ["lab"])
        self.assertEqual(got["hub"], [{"dataset": "openai/openai_humaneval", "label": "HumanEval", "set": "humaneval", "have": False}])
        r = self.c.post("/api/task-sets/import", json={"name": "mine", "zip_b64": base64.b64encode(zipped(a_task("adder"))).decode(), "filename": "t.zip", "trusted": True})
        self.assertEqual((r.status_code, r.json()), (200, {"id": "mine", "tasks": 1}))
        self.assertEqual(self.changed, [1])
        self.assertEqual([s["id"] for s in self.c.get("/api/task-sets").json()["sets"]], ["lab", "mine"])

    def test_nothing_is_kept_unless_the_caller_says_the_code_is_trusted(self):
        good = base64.b64encode(zipped(a_task("adder"))).decode()
        for body, path in (({"name": "mine", "zip_b64": good}, "/api/task-sets/import"), ({"name": "mine", "zip_b64": good, "trusted": False}, "/api/task-sets/import"),
                           ({"dataset": "openai/openai_humaneval"}, "/api/task-sets/hub")):
            r = self.c.post(path, json=body)
            self.assertEqual(r.status_code, 400, body)
            self.assertIn("runs on this computer", r.json()["detail"])
        self.assertEqual([s["id"] for s in self.store.sets()], ["lab"])
        self.assertEqual(self.changed, [])

    def test_a_console_reachable_beyond_this_computer_wants_its_token_first(self):
        from unittest import mock
        from traceharness.backend import pause_api
        body = {"name": "mine", "zip_b64": base64.b64encode(zipped(a_task("adder"))).decode(), "trusted": True}
        with mock.patch.object(pause_api, "token_required", return_value=True), mock.patch.object(pause_api, "PAUSE_TOKEN", "the-token"):
            for headers in ({}, {pause_api.TOKEN_HEADER: "wrong"}):
                r = self.c.post("/api/task-sets/import", json=body, headers=headers)
                self.assertEqual(r.status_code, 403, headers)
                r = self.c.post("/api/task-sets/hub", json={"dataset": "openai/openai_humaneval", "trusted": True}, headers=headers)
                self.assertEqual(r.status_code, 403, headers)
            self.assertEqual([s["id"] for s in self.store.sets()], ["lab"])
            r = self.c.post("/api/task-sets/import", json=body, headers={pause_api.TOKEN_HEADER: "the-token"})
            self.assertEqual(r.status_code, 200)
        self.assertEqual([s["id"] for s in self.store.sets()], ["lab", "mine"])

    def test_a_local_console_with_a_live_token_wants_it_too(self):
        from unittest import mock
        body = {"name": "mine", "zip_b64": base64.b64encode(zipped(a_task("adder"))).decode(), "trusted": True}
        with mock.patch.dict(os.environ, {"TRACEHARNESS_LIVE_TOKEN": "live-tok"}):
            self.assertEqual(self.c.post("/api/task-sets/import", json=body).status_code, 401)
            self.assertEqual(self.c.post("/api/task-sets/import", json=body, headers={"authorization": "Bearer live-tok"}).status_code, 200)

    def test_a_folder_on_this_computer_comes_in_through_the_gate(self):
        src = tempfile.mkdtemp()
        FolderTest.write(self, src, a_task("adder"))
        r = self.c.post("/api/task-sets/folder", json={"name": "mine", "path": src})
        self.assertEqual(r.status_code, 400)                                  # not said to be trusted
        r = self.c.post("/api/task-sets/folder", json={"name": "mine", "path": src, "trusted": True})
        self.assertEqual((r.status_code, r.json()), (200, {"id": "mine", "tasks": 1}))

    def test_a_refusal_is_a_400_with_its_reason(self):
        r = self.c.post("/api/task-sets/import", json={"name": "mine", "zip_b64": base64.b64encode(b"nope").decode(), "trusted": True})
        self.assertEqual(r.status_code, 400)
        self.assertIn("not a zip", r.json()["detail"])
        r = self.c.post("/api/task-sets/hub", json={"dataset": "not a dataset id!", "trusted": True})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.changed, [])


if __name__ == "__main__":
    unittest.main()
