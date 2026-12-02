"""GET /api/hf/latest and hf_fetch.latest: the Hub's trajectory datasets, the union of three listings, newest
first, cached for 10 minutes (fake Hub listings, no network)."""
import os
import sys
import unittest
import urllib.parse

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from tests_agentlab.test_hf_workspace_api import Case        # noqa: E402
from traceharness.backend import hf_workspace_api as W       # noqa: E402
from traceharness.catalog import hf_fetch as F               # noqa: E402

TAG = "format:agent-traces"


def ds(i, when, downloads=None, likes=None, tags=(), private=False):
    return {"id": i, "lastModified": when, "downloads": downloads, "likes": likes, "tags": list(tags),
            "private": private, "gated": False}


#: listing key -> pages; a dataset may sit in several listings
LISTINGS = {
    ("filter", TAG): [[ds("acme/agent-runs", "2026-11-30T10:00:00.000Z", 5, 1, (TAG, "license:mit")),
                       ds("lab/sessions", "2026-11-02T00:00:00.000Z", 50, 9, (TAG,))]],
    ("search", "traj"): [[ds("acme/traj-v2", "2026-12-01T08:00:00.000Z", 3, None, ("license:cc-by-4.0",)),
                          ds("acme/agent-runs", "2026-11-30T10:00:00.000Z", 5, 1, (TAG, "license:mit")),
                          ds("x/private-traj", "2026-12-01T09:00:00.000Z", private=True),
                          {"id": "bad id/traj"}],
                         [ds("old/trajectories", "2024-01-01T00:00:00.000Z", 900, 40)]],
    ("search", "agent-trace"): [[ds("z/agent-trace-set", "2026-10-10T00:00:00.000Z", None, 2, (TAG,))]],
}


class Listings:
    """The Hub's /api/datasets pages for the three listings, linked by a `p` cursor."""

    def __init__(self, listings=None, endless=False):
        self.listings, self.endless, self.urls = listings or LISTINGS, endless, []

    def __call__(self, url):
        self.urls.append(url)
        u = urllib.parse.urlsplit(url)
        assert u.hostname == "huggingface.co" and u.path == "/api/datasets", url
        q = dict(urllib.parse.parse_qsl(u.query))
        assert (q["sort"], q["direction"], q["limit"]) == ("lastModified", "-1", "1000"), q
        key = ("filter", q["filter"]) if "filter" in q else ("search", q["search"])
        pages, n = self.listings[key], int(q.get("p", 0))
        more = self.endless or n + 1 < len(pages)
        nxt = f"https://huggingface.co/api/datasets?{urllib.parse.urlencode({**q, 'p': n + 1})}" if more else None
        return (pages[n] if n < len(pages) else []), nxt


class Union(unittest.TestCase):
    def test_the_three_listings_deduped_newest_first(self):
        hub = Listings()
        got = F.latest(page=hub)
        self.assertEqual([d["id"] for d in got], ["acme/traj-v2", "acme/agent-runs", "lab/sessions",
                                                  "z/agent-trace-set", "old/trajectories"])
        asked = [dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(u).query)) for u in hub.urls]
        self.assertEqual([(a.get("filter"), a.get("search"), a.get("p")) for a in asked],
                         [(TAG, None, None), (None, "traj", None), (None, "traj", "1"), (None, "agent-trace", None)])
        by = {d["id"]: d for d in got}
        self.assertEqual((by["acme/agent-runs"]["tagged"], by["acme/agent-runs"]["why"]), (True, ["tag", "name"]))
        self.assertEqual((by["acme/traj-v2"]["tagged"], by["acme/traj-v2"]["why"]), (False, ["name"]))
        self.assertEqual((by["lab/sessions"]["tagged"], by["lab/sessions"]["why"]), (True, ["tag"]))
        # tagged on the Hub, found by a name search: still a tag match
        self.assertEqual(by["z/agent-trace-set"]["why"], ["tag", "name"])
        self.assertEqual((by["acme/agent-runs"]["license"], by["acme/agent-runs"]["redistributable"]), ("mit", True))
        self.assertEqual(sorted(by["acme/agent-runs"]),
                         sorted(["id", "modified", "downloads", "likes", "license", "redistributable", "gated", "size",
                                 "formats", "tagged", "why"]))

    def test_each_listing_stops_at_the_page_cap(self):
        hub = Listings(endless=True)
        F.latest(page=hub, max_pages=3)
        self.assertEqual(len(hub.urls), 9)

    def test_an_answer_that_is_not_a_list_is_a_hub_error(self):
        with self.assertRaises(F.HubError):
            F.latest(page=lambda url: ({"error": "x"}, None))


class Api(Case):
    def setUp(self):
        super().setUp()
        self.listings = Listings()

    def page(self, url):
        self.pages.append(url)
        return self.listings(url)

    def get(self, query="", **headers):
        return self.client.get("/api/hf/latest" + ("?" + query if query else ""), headers=headers)

    def ids(self, query=""):
        r = self.get(query)
        self.assertEqual(r.status_code, 200, r.text)
        return [d["id"] for d in r.json()["datasets"]]

    def test_the_default_answer(self):
        r = self.get()
        self.assertEqual(r.status_code, 200, r.text)
        a = r.json()
        self.assertEqual((a["total"], a["matched"], a["sort"], a["match"], a["q"], a["offset"], a["limit"]),
                         (5, {"tag": 3, "name": 4}, "modified", "all", None, 0, 50))
        self.assertRegex(a["refreshed_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        self.assertEqual(a["datasets"][0]["id"], "acme/traj-v2")

    def test_match_q_sort_and_slice(self):
        self.assertEqual(self.ids("match=tag"), ["acme/agent-runs", "lab/sessions", "z/agent-trace-set"])
        self.assertEqual(self.ids("match=name"), ["acme/traj-v2", "acme/agent-runs", "z/agent-trace-set", "old/trajectories"])
        self.assertEqual(self.ids("q=ACME"), ["acme/traj-v2", "acme/agent-runs"])
        a = self.get("q=acme&match=tag").json()
        self.assertEqual((a["total"], a["matched"], a["q"]), (1, {"tag": 1, "name": 2}, "acme"))
        self.assertEqual(self.ids("sort=downloads"), ["old/trajectories", "lab/sessions", "acme/agent-runs",
                                                      "acme/traj-v2", "z/agent-trace-set"])
        self.assertEqual(self.ids("sort=likes"), ["old/trajectories", "lab/sessions", "z/agent-trace-set",
                                                  "acme/agent-runs", "acme/traj-v2"])
        a = self.get("offset=1&limit=2").json()
        self.assertEqual(([d["id"] for d in a["datasets"]], a["total"]), (["acme/agent-runs", "lab/sessions"], 5))
        self.assertEqual(self.ids("offset=9"), [])

    def test_the_hub_is_read_once_in_ten_minutes(self):
        self.get()
        n = len(self.pages)
        self.get("sort=likes&match=tag")
        self.assertEqual(len(self.pages), n)
        when, answer = W._CACHE[("latest",)]
        W._CACHE[("latest",)] = (when - 120, answer)        # older than the 60 s the other routes keep
        self.get()
        self.assertEqual(len(self.pages), n)
        W._CACHE[("latest",)] = (when - 601, answer)
        self.get()
        self.assertEqual(len(self.pages), 2 * n)

    def test_bad_params_and_cross_site_callers_are_refused_before_any_request(self):
        for q in ("sort=newest", "match=both", "offset=-1", "offset=x", "limit=0", "limit=201", "limit=1.5",
                  "q=a%3Bb", "q=" + "a" * 81):
            self.assertEqual(self.get(q).status_code, 400, q)
        self.assertEqual(self.get(**{"Origin": "https://evil.example"}).status_code, 403)
        self.assertEqual(self.get(**{"Sec-Fetch-Site": "cross-site"}).status_code, 403)
        self.assertEqual(self.pages, [])

    def test_a_hub_failure_is_reported_and_not_cached(self):
        def down(url):
            raise F.HubError("could not reach the Hub: URLError")
        self.listings = down
        r = self.get()
        self.assertEqual(r.status_code, 502)
        self.assertNotIn(("latest",), W._CACHE)


if __name__ == "__main__":
    unittest.main()
