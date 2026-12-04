"""The small map of a workspace's board in the list summaries (My Workspaces draws it as a thumbnail).

Same mounting as test_workspaces_api.py: temporary data and runs folders, the console's guard. Every
dataset and value here is invented.
"""
import json
import os
import tempfile
import unittest

from fastapi import FastAPI
from starlette.testclient import TestClient

from traceharness.backend import workspaces_api as W
from traceharness.backend.guard import security_guard


def _dataset(root, name, rows):
    d = os.path.join(root, name)
    os.makedirs(d)
    with open(os.path.join(d, "index.jsonl"), "w") as f:
        f.write("".join(json.dumps(r) + "\n" for r in rows))


class WorkspaceMapTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = os.path.join(self.tmp.name, "data")
        self.runs = os.path.join(self.data, "runs")
        os.makedirs(self.runs)
        _dataset(self.runs, "alpha_runs", [{"run_id": "r0", "task_id": "t1", "model": "acme/alpha", "harness_id": "baseline"}])
        app = FastAPI()
        app.include_router(W.workspaces_router(lambda: self.data, lambda: self.runs))
        app.middleware("http")(security_guard())
        self.client = TestClient(app)

    def tearDown(self):
        self.tmp.cleanup()

    def create(self):
        r = self.client.post("/api/workspaces", json={"dir": "alpha_runs"})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def put_canvas(self, doc, cards, links):
        r = self.client.patch(f"/api/workspaces/{doc['id']}", json={"revision": doc["revision"], "state": {"canvas": {"cards": cards, "links": links}}})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def summary(self, wid):
        rows = self.client.get("/api/workspaces").json()["workspaces"]
        return next(r for r in rows if r["id"] == wid)

    def test_the_summary_carries_each_card_kind_place_and_size_and_the_lines_by_index(self):
        doc = self.create()
        cards = [{"id": "data", "kind": "dataset", "ref": "alpha_runs", "x": 0, "y": 80, "w": 300, "h": 210.6},
                 {"id": "p-1", "kind": "figure", "ref": "figure:alpha_runs:fit", "x": 380.4, "y": 80, "w": 340, "h": 150},
                 {"id": "n-1", "kind": "note", "ref": "n-1", "x": 800, "y": 80, "w": 300, "h": 120}]
        links = [{"from": "p-1", "to": "data", "kind": "from"}, {"from": "n-1", "to": "p-1", "kind": "about"}]
        self.put_canvas(doc, cards, links)
        m = self.summary(doc["id"])["map"]
        self.assertEqual(m["cards"], [["dataset", 0, 80, 300, 211], ["figure", 380, 80, 340, 150], ["note", 800, 80, 300, 120]])
        self.assertEqual(m["links"], [[1, 0, "from"], [2, 1, "about"]])
        self.assertEqual(m["more"], 0)

    def test_a_big_board_is_cut_to_the_map_limits_and_says_how_many_were_left_out(self):
        doc = self.create()
        n = W.MAP_CARDS + 7
        cards = [{"id": f"c{i}", "kind": "note", "x": 0, "y": 40 * i} for i in range(n)]
        links = [{"from": f"c{i}", "to": f"c{i + k}", "kind": "about"} for i in range(n) for k in (1, 2, 3) if i + k < n]
        self.put_canvas(doc, cards, links)
        m = self.summary(doc["id"])["map"]
        self.assertEqual(len(m["cards"]), W.MAP_CARDS)
        self.assertEqual(m["more"], 7)
        # a line to a card left out of the map is left out with it
        self.assertTrue(all(a < W.MAP_CARDS and b < W.MAP_CARDS for a, b, _ in m["links"]))
        self.assertEqual(len(m["links"]), W.MAP_LINKS)

    def test_an_empty_board_has_an_empty_map(self):
        doc = self.create()
        self.assertEqual(self.summary(doc["id"])["map"], {"cards": [], "links": [], "more": 0})

    def test_an_index_written_before_maps_existed_is_rebuilt_with_them(self):
        doc = self.create()
        self.put_canvas(doc, [{"id": "data", "kind": "dataset", "x": 0, "y": 80}], [])
        path = os.path.join(self.data, "workspaces", "index.json")
        with open(path) as f:
            index = json.load(f)
        for e in index["workspaces"].values():
            e.pop("map", None)
        with open(path, "w") as f:
            json.dump(index, f)
        self.assertEqual(self.summary(doc["id"])["map"]["cards"], [["dataset", 0, 80, 240, 160]])

    def test_a_hand_edited_file_with_broken_cards_still_lists(self):
        doc = self.create()
        path = os.path.join(self.data, "workspaces", doc["id"] + ".json")
        with open(path) as f:
            raw = json.load(f)
        raw["state"]["canvas"] = {"cards": [{"id": "ok", "kind": "note", "x": 1, "y": 2}, {"id": "bad"}, "not a card", {"id": "nan", "kind": "note", "x": "a", "y": 0}],
                                  "links": [{"to": "ok"}, {"from": "ok", "to": "ok", "kind": "about"}, 7]}
        with open(path, "w") as f:
            json.dump(raw, f)
        os.remove(os.path.join(self.data, "workspaces", "index.json"))
        r = self.client.get("/api/workspaces")
        self.assertEqual(r.status_code, 200, r.text)
        m = r.json()["workspaces"][0]["map"]
        self.assertEqual(m["cards"], [["note", 1, 2, 240, 160]])
        self.assertEqual(m["links"], [[0, 0, "about"]])

    def test_the_trash_lists_maps_too(self):
        doc = self.create()
        self.put_canvas(doc, [{"id": "data", "kind": "dataset", "x": 0, "y": 80}], [])
        self.client.request("DELETE", f"/api/workspaces/{doc['id']}", json={})
        rows = self.client.get("/api/workspaces/trash").json()["workspaces"]
        self.assertEqual(rows[0]["map"]["cards"], [["dataset", 0, 80, 240, 160]])


if __name__ == "__main__":
    unittest.main()
