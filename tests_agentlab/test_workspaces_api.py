"""Saved workspaces (backend/workspaces_api.py): one JSON file per workspace in the lab folder.

The router is mounted on a small app with temporary data and runs folders and the console's real guard,
so nothing is written into the checkout. Every dataset and value here is invented.
"""
import json
import os
import re
import tempfile
import threading
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from starlette.testclient import TestClient

from traceharness.backend import workspaces_api as W
from traceharness.backend.guard import security_guard
from traceharness.backend.private_guard import OPT_IN_HEADER


def _dataset(root, name, rows, files=None):
    d = os.path.join(root, name)
    os.makedirs(d)
    with open(os.path.join(d, "index.jsonl"), "w") as f:
        f.write("".join(json.dumps(r) + "\n" for r in rows))
    for fn, doc in (files or {}).items():
        with open(os.path.join(d, fn), "w") as f:
            json.dump(doc, f)


def _row(i, task, model="acme/alpha", harness="baseline", provider="openai"):
    return {"run_id": f"r{i}", "task_id": task, "model": model, "harness_id": harness, "provider": provider}


class WorkspacesApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = os.path.join(self.tmp.name, "data")
        self.runs = os.path.join(self.data, "runs")
        os.makedirs(self.runs)
        _dataset(self.runs, "alpha_runs", [_row(0, "t1"), _row(1, "t2"), _row(2, "t2", harness="terse")],
                 files={"dataset.json": {"display_name": "Alpha runs"}})
        _dataset(self.runs, "beta_import", [_row(0, "t1", provider="import:openhands")])
        _dataset(self.runs, "captured", [_row(0, "t1", provider="capture:claude_code")])
        app = FastAPI()
        app.include_router(W.workspaces_router(lambda: self.data, lambda: self.runs))
        app.middleware("http")(security_guard())
        self.client = TestClient(app)

    def tearDown(self):
        self.tmp.cleanup()

    def create(self, dir="alpha_runs", **body):
        r = self.client.post("/api/workspaces", json={"dir": dir, **body})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def file_of(self, wid):
        return os.path.join(self.data, "workspaces", wid + ".json")

    # ---------------------------------------------------------------- create
    def test_create_makes_one_versioned_private_file_with_a_server_made_id(self):
        doc = self.create()
        self.assertRegex(doc["id"], r"^w-[0-9a-f]{12}$")
        self.assertEqual((doc["version"], doc["revision"], doc["dir"]), (W.SCHEMA_VERSION, 1, "alpha_runs"))
        self.assertEqual(doc["name"], "Alpha runs")                    # suggested from the dataset's own name
        self.assertEqual(doc["source"]["kind"], "recorded")
        with open(self.file_of(doc["id"])) as f:
            self.assertEqual(json.load(f), doc)
        self.assertEqual(oct(os.stat(self.file_of(doc["id"])).st_mode & 0o777), "0o600")
        self.assertEqual(set(doc["state"]), set(W.STATE_PARTS))

    def test_a_suggested_name_already_taken_gets_a_number(self):
        self.assertEqual(self.create()["name"], "Alpha runs")
        self.assertEqual(self.create()["name"], "Alpha runs 2")
        self.assertEqual(self.create(name="  My   look  ")["name"], "My look")

    def test_a_taken_name_at_full_length_still_gets_a_number(self):
        _dataset(self.runs, "long_runs", [_row(0, "t1")], files={"dataset.json": {"display_name": "y" * W.NAME_MAX}})
        self.assertEqual(self.create("long_runs")["name"], "y" * W.NAME_MAX)
        out = {}
        # the second create used to spin forever: the number was cut off again
        t = threading.Thread(target=lambda: out.update(doc=self.create("long_runs")), daemon=True)
        t.start()
        t.join(5)
        self.assertFalse(t.is_alive(), "suggesting a name did not finish")
        name = out["doc"]["name"]
        self.assertTrue(name.endswith(" 2"), name)
        self.assertLessEqual(len(name), W.NAME_MAX)

    def test_the_client_cannot_choose_the_id_or_unknown_fields(self):
        for body in ({"dir": "alpha_runs", "id": "w-000000000000"}, {"dir": "alpha_runs", "revision": 9}):
            with self.subTest(body=body):
                self.assertEqual(self.client.post("/api/workspaces", json=body).status_code, 422)

    def test_create_refuses_a_dataset_that_is_not_there_or_a_path(self):
        self.assertEqual(self.client.post("/api/workspaces", json={"dir": "nope"}).status_code, 404)
        for bad in ("../alpha_runs", "a/b", "", ".hidden", "x" * 200):
            with self.subTest(dir=bad):
                self.assertEqual(self.client.post("/api/workspaces", json={"dir": bad}).status_code, 400)

    def test_create_can_carry_pins_migrated_from_the_old_case_file(self):
        pins = [{"id": "run:r1", "kind": "run", "label": "run r1", "dir": "alpha_runs", "at": "2026-01-01T00:00:00Z"}]
        doc = self.create(state={"pins": pins})
        self.assertEqual(doc["state"]["pins"], pins)

    def test_the_captured_store_needs_the_private_opt_in(self):
        self.assertEqual(self.client.post("/api/workspaces", json={"dir": "captured"}).status_code, 404)
        r = self.client.post("/api/workspaces", json={"dir": "captured"}, headers={OPT_IN_HEADER: "1"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["source"]["kind"], "captured")
        wid = r.json()["id"]
        self.assertEqual(self.client.get(f"/api/workspaces/{wid}").status_code, 404)
        listed = self.client.get("/api/workspaces").json()["workspaces"]
        self.assertEqual((listed[0]["private"], listed[0]["dataset"]), (True, None))

    # ---------------------------------------------------------------- list
    def test_the_list_has_badge_counts_and_last_opened_first(self):
        a = self.create()
        b = self.create("beta_import")
        self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 1, "state": {
            "pins": [{"id": "run:r1", "kind": "run", "label": "r1"}, {"id": "run:r2", "kind": "run", "label": "r2"}],
            "notes": [{"id": "n1", "text": "first look"}]}})
        self.client.post(f"/api/workspaces/{b['id']}/open", json={})
        self.client.post(f"/api/workspaces/{a['id']}/open", json={})
        rows = self.client.get("/api/workspaces").json()["workspaces"]
        self.assertEqual([r["id"] for r in rows], [a["id"], b["id"]])
        top = rows[0]
        self.assertEqual(top["counts"], {"pins": 2, "notes": 1, "cards": 0})
        self.assertEqual((top["dataset"]["runs"], top["dataset"]["tasks"]), (3, 2))
        self.assertEqual(top["dataset"]["display_name"], "Alpha runs")
        self.assertEqual(rows[1]["dataset"]["source"], {"kind": "imported", "via": "file", "adapter": "openhands"})
        self.assertTrue(top["opened_at"])

    def test_a_workspace_whose_dataset_was_removed_is_listed_as_missing(self):
        a = self.create("beta_import")
        os.remove(os.path.join(self.runs, "beta_import", "index.jsonl"))
        row = self.client.get("/api/workspaces").json()["workspaces"][0]
        self.assertEqual((row["id"], row["missing"], row["dataset"]), (a["id"], True, None))

    def test_the_index_is_rebuilt_when_missing_or_out_of_step(self):
        a, b = self.create(), self.create()
        os.remove(os.path.join(self.data, "workspaces", "index.json"))
        self.assertEqual(len(self.client.get("/api/workspaces").json()["workspaces"]), 2)
        os.remove(self.file_of(b["id"]))                               # removed behind the index's back
        with open(os.path.join(self.data, "workspaces", "w-badbadbadbad.json"), "w") as f:
            f.write("{not json")                                        # unreadable: skipped, never raised
        rows = self.client.get("/api/workspaces").json()["workspaces"]
        self.assertEqual([r["id"] for r in rows], [a["id"]])

    def test_listing_an_empty_lab_writes_nothing(self):
        self.assertEqual(self.client.get("/api/workspaces").json(), {"workspaces": []})
        self.assertFalse(os.path.exists(os.path.join(self.data, "workspaces")))

    # ---------------------------------------------------------------- read and write
    def test_get_and_unknown_or_malformed_ids(self):
        a = self.create()
        self.assertEqual(self.client.get(f"/api/workspaces/{a['id']}").json(), a)
        for wid in ("w-000000000000", "w-xyz", "..", "index"):
            with self.subTest(wid=wid):
                self.assertEqual(self.client.get(f"/api/workspaces/{wid}").status_code, 404)

    def test_patch_replaces_only_the_parts_given_and_bumps_the_revision(self):
        a = self.create()
        state = {"panes": [{"tabs": ["ws:" + a["id"], "field:alpha_runs"], "active": 1}],
                 "args": {"c": "alpha_runs:acme%2Falpha:terse", "o": "strengthened", "sel": "cell:acme/alpha:terse",
                          "dock": "case"},
                 "tab_state": [{"spec": "field:alpha_runs", "key": "q", "value": "t2"},
                               {"spec": "field:alpha_runs", "key": "v", "value": "f"}],
                 "scroll": {"0|field:alpha_runs": {"top": 420, "win": 0}}}
        r = self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 1, "state": state})
        self.assertEqual(r.status_code, 200, r.text)
        doc = r.json()
        self.assertEqual(doc["revision"], 2)
        for k, v in state.items():
            self.assertEqual(doc["state"][k], v)
        r = self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 2, "name": "Renamed",
                                                                   "state": {"notes": [{"id": "n1", "text": "x"}]}})
        doc = r.json()
        self.assertEqual((doc["revision"], doc["name"]), (3, "Renamed"))
        self.assertEqual(doc["state"]["tab_state"], state["tab_state"])   # untouched part kept
        self.assertEqual(doc["state"]["notes"][0]["text"], "x")

    def test_a_stale_revision_is_refused_and_nothing_is_lost(self):
        a = self.create()
        self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 1, "state": {"notes": [{"id": "n1", "text": "one"}]}})
        r = self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 1, "state": {"notes": []}})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["detail"]["revision"], 2)
        r = self.client.put(f"/api/workspaces/{a['id']}", json={"revision": 1, "name": "x", "state": {}})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(self.client.get(f"/api/workspaces/{a['id']}").json()["state"]["notes"][0]["text"], "one")

    def test_put_replaces_name_and_state(self):
        a = self.create()
        r = self.client.put(f"/api/workspaces/{a['id']}", json={"revision": 1, "name": "New",
                                                                 "state": {"notes": [{"id": "n1", "text": "kept"}]}})
        self.assertEqual(r.status_code, 200, r.text)
        doc = r.json()
        self.assertEqual((doc["name"], doc["revision"], doc["state"]["notes"][0]["text"]), ("New", 2, "kept"))
        self.assertEqual(doc["state"]["pins"], [])

    def test_open_stamps_the_time_and_returns_the_document(self):
        a = self.create()
        self.assertIsNone(a["opened_at"])
        doc = self.client.post(f"/api/workspaces/{a['id']}/open", json={}).json()
        self.assertRegex(doc["opened_at"], r"^\d{4}-\d\d-\d\dT")
        self.assertEqual(doc["revision"], 2)

    def test_canvas_cards_and_links_round_trip(self):
        a = self.create()
        canvas = {"cards": [{"id": "c1", "kind": "pin", "ref": "run:r1", "x": 10.5, "y": -4, "w": 240, "h": 160},
                            {"id": "c2", "kind": "note", "ref": "n1", "x": 300, "y": 0, "w": 200, "h": 120}],
                  "links": [{"from": "c1", "to": "c2", "kind": "explains"}]}
        doc = self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 1, "state": {"canvas": canvas}}).json()
        self.assertEqual(doc["state"]["canvas"], canvas)

    # ---------------------------------------------------------------- validation and limits
    def test_bad_state_is_refused_and_the_file_is_unchanged(self):
        a = self.create()
        before = open(self.file_of(a["id"])).read()
        bad = [
            {"panes": [{"tabs": ["a\nb"]}]},                                            # control character
            {"panes": [{"tabs": ["home"]}] * 3},                                        # three panes
            {"panes": [{"tabs": ["home"] * 41}]},                                       # too many tabs
            {"args": {"dock": "nowhere"}},
            {"args": {"o": "secret"}},
            {"args": {"theme": "dark"}},                                                # not a kept argument
            {"canvas": {"cards": [{"id": "c1", "kind": "pin", "x": 1e9}]}},
            {"canvas": {"cards": [{"id": "c 1", "kind": "pin"}]}},
            {"notes": [{"id": "n1", "text": "x" * (W.TEXT_MAX + 1)}]},
            {"pins": [{"kind": "run"}]},                                                # no id
            {"pins": [{"id": "x", "nested": {"a": 1}}]},
            {"reviews": {"r1": {"status": "done"}}},
            {"unknown_part": 1},
        ]
        for state in bad:
            with self.subTest(state=state):
                r = self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 1, "state": state})
                self.assertEqual(r.status_code, 422, r.text)
        self.assertEqual(open(self.file_of(a["id"])).read(), before)
        for name in ("", "x" * (W.NAME_MAX + 1), "nul\x00here", " \n "):
            with self.subTest(name=name):
                r = self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 1, "name": name})
                self.assertEqual(r.status_code, 422)

    def test_an_oversized_body_is_refused(self):
        a = self.create()
        big = [{"spec": "field:alpha_runs", "key": f"k{i}", "value": "x" * 2000} for i in range(1100)]
        r = self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 1, "state": {"tab_state": big}})
        self.assertEqual(r.status_code, 413)

    def test_writes_from_another_origin_or_without_json_are_refused(self):
        r = self.client.post("/api/workspaces", json={"dir": "alpha_runs"}, headers={"Origin": "https://evil.example"})
        self.assertEqual(r.status_code, 403)
        r = self.client.post("/api/workspaces", content=json.dumps({"dir": "alpha_runs"}),
                             headers={"Content-Type": "text/plain"})
        self.assertEqual(r.status_code, 403)
        self.assertFalse(os.path.exists(os.path.join(self.data, "workspaces")))

    def test_a_failed_write_leaves_the_old_file_and_no_temp_file(self):
        a = self.create()
        before = open(self.file_of(a["id"])).read()
        with patch.object(W.os, "replace", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.client.patch(f"/api/workspaces/{a['id']}", json={"revision": 1, "name": "Lost"})
        self.assertEqual(open(self.file_of(a["id"])).read(), before)
        leftovers = [n for n in os.listdir(os.path.join(self.data, "workspaces")) if n.startswith(".tmp-")]
        self.assertEqual(leftovers, [])

    def test_the_number_of_workspaces_is_bounded(self):
        with patch.object(W, "MAX_WORKSPACES", 2):
            self.create(), self.create()
            self.assertEqual(self.client.post("/api/workspaces", json={"dir": "alpha_runs"}).status_code, 409)

    # ---------------------------------------------------------------- delete and restore
    def test_delete_moves_to_the_trash_and_restore_brings_it_back(self):
        a = self.create()
        self.assertEqual(self.client.request("DELETE", f"/api/workspaces/{a['id']}", json={}).json(), {"id": a["id"], "trashed": True})
        self.assertEqual(self.client.get(f"/api/workspaces/{a['id']}").status_code, 404)
        self.assertEqual(self.client.get("/api/workspaces").json()["workspaces"], [])
        self.assertTrue(os.path.exists(os.path.join(self.data, "workspaces", "trash", a["id"] + ".json")))
        trash = self.client.get("/api/workspaces/trash").json()["workspaces"]
        self.assertEqual([t["id"] for t in trash], [a["id"]])
        self.assertEqual(self.client.post(f"/api/workspaces/{a['id']}/restore", json={}).status_code, 200)
        self.assertEqual(self.client.get(f"/api/workspaces/{a['id']}").json(), a)
        self.assertEqual(self.client.post(f"/api/workspaces/{a['id']}/restore", json={}).status_code, 404)


    def test_a_private_workspace_is_restored_only_with_the_opt_in(self):
        wid = self.client.post("/api/workspaces", json={"dir": "captured"}, headers={OPT_IN_HEADER: "1"}).json()["id"]
        self.client.request("DELETE", f"/api/workspaces/{wid}", json={}, headers={OPT_IN_HEADER: "1"})
        self.assertEqual(self.client.post(f"/api/workspaces/{wid}/restore", json={}).status_code, 404)
        r = self.client.post(f"/api/workspaces/{wid}/restore", json={}, headers={OPT_IN_HEADER: "1"})
        self.assertEqual(r.status_code, 200)


class MountedTest(unittest.TestCase):
    def test_the_console_answers_the_routes_ahead_of_the_page_catch_all(self):
        from traceharness.backend.app import app
        client = TestClient(app)
        r = client.get("/api/workspaces/w-000000000000")
        self.assertEqual((r.status_code, r.headers["content-type"]), (404, "application/json"))
        r = client.get("/api/workspaces/trash")
        self.assertEqual(r.status_code, 200)
        self.assertIsInstance(r.json()["workspaces"], list)


_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@unittest.skipUnless(os.path.isfile(os.path.join(_ROOT, ".gitignore")), "requires the full checkout: .gitignore")
class GitignoreTest(unittest.TestCase):
    def test_workspace_files_are_never_committed(self):
        root = _ROOT
        with open(os.path.join(root, ".gitignore")) as f:
            self.assertTrue(re.search(r"^data/workspaces/$", f.read(), re.M))


if __name__ == "__main__":
    unittest.main()
