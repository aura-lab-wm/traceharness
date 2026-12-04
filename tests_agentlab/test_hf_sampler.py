"""catalog.hf_fetch sampling: blocks of neighbouring rows (nothing read that is not kept), and a failed row request
that costs its rows instead of the import (fake Hub, no network)."""
import os
import sys
import unittest
import urllib.parse

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from tests_agentlab.hf_fake import FakeHub, swe_row      # noqa: E402
from traceharness.catalog import hf_fetch as F           # noqa: E402

NOSLEEP = lambda s: None                                  # noqa: E731


def rows_read(hub):
    return sum(int(dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(c).query))["length"]) for c in hub.rows_calls())


class Offsets(unittest.TestCase):
    def test_offsets_are_distinct_in_range_ascending_and_seeded(self):
        for total, n in ((80036, 200), (1000, 37), (25, 25), (7, 3), (1, 1)):
            with self.subTest(total=total, n=n):
                a = F.offsets_for(total, n, 4)
                self.assertEqual(a, F.offsets_for(total, n, 4))
                self.assertEqual(len(a), n)
                self.assertEqual(len(set(a)), n)
                self.assertEqual(a, sorted(a))
                self.assertTrue(all(0 <= o < total for o in a))

    def test_rows_come_in_blocks_of_neighbours(self):
        a = F.offsets_for(80036, 200, 0)
        wins = F.windows(a)
        self.assertLessEqual(len(wins), 200 // F.BLOCK + 1)
        self.assertTrue(all(off % F.BLOCK == 0 for off, _ in wins))
        starts = {o - o % F.BLOCK for o in a}
        self.assertLessEqual(len(starts), 200 // F.BLOCK + 1)

    def test_windows_hold_only_wanted_rows(self):
        offs = [0, 1, 2, 5, 6, 40, 41, 42, 43, 199]
        wins = F.windows(offs)
        self.assertEqual(wins, [(0, 3), (5, 2), (40, 4), (199, 1)])
        self.assertEqual(sum(n for _, n in wins), len(offs))
        self.assertTrue(all(n <= F.MAX_PER_REQUEST for _, n in F.windows(list(range(450)))))


class Spread(unittest.TestCase):
    """A random sample is spread over the split: a small one is single rows, a larger one at least SPREAD places;
    still nothing read that is not kept, and at most about 2 * SPREAD requests below n = SPREAD * BLOCK."""

    def test_a_small_sample_is_single_rows_far_apart(self):
        for seed in range(5):
            with self.subTest(seed=seed):
                a = F.offsets_for(80036, 5, seed)
                self.assertEqual(len(F.windows(a)), 5)
                self.assertGreater(a[-1] - a[0], 80036 // 10)

    def test_every_sample_touches_at_least_spread_places(self):
        for n in (5, 39, 40, 50, 199, 200, 2000):
            for seed in range(3):
                with self.subTest(n=n, seed=seed):
                    a = F.offsets_for(80036, n, seed)
                    self.assertEqual(len(a), n)
                    self.assertGreaterEqual(len(F.windows(a)), min(n, F.SPREAD))

    def test_requests_stay_few_and_every_row_read_is_kept(self):
        for n in (5, 39, 60):
            with self.subTest(n=n):
                hub = FakeHub(rows=[swe_row(i) for i in range(3000)])
                s = F.sample_rows("acme/data", None, None, n, 1, fetch=hub, sleep=NOSLEEP, pause=0)
                self.assertEqual(len(s["rows"]), n)
                self.assertEqual(rows_read(hub), n)
                self.assertLessEqual(len(hub.rows_calls()), 2 * F.SPREAD)


class NoOverRead(unittest.TestCase):
    def test_every_row_read_is_a_row_kept(self):
        hub = FakeHub(rows=[swe_row(i) for i in range(3000)])
        s = F.sample_rows("acme/data", None, None, 200, 0, fetch=hub, sleep=NOSLEEP, pause=0)
        self.assertEqual(len(s["rows"]), 200)
        self.assertEqual(rows_read(hub), 200)
        self.assertLessEqual(len(hub.rows_calls()), 200 // F.BLOCK + 1)


class FailedWindow(unittest.TestCase):
    def failing(self, how_many, error=None):
        seen = []

        def fail(url, k):
            if "/rows?" in url and len(seen) < how_many:
                seen.append(url)
                return error or F.HubError("the Hub answered HTTP 500")
            return None
        return fail

    def test_one_failed_request_costs_its_rows_and_the_sample_goes_on(self):
        hub = FakeHub(rows=[swe_row(i) for i in range(500)], fail=self.failing(1))
        s = F.sample_rows("acme/data", None, None, 30, 2, fetch=hub, sleep=NOSLEEP, pause=0)
        self.assertEqual(len(s["rows"]) + len(s["skipped"]), 30)
        self.assertGreater(len(s["skipped"]), 0)
        self.assertTrue(all("could not serve" in x["reason"] for x in s["skipped"]))
        self.assertEqual(sorted(s["offsets"] + [x["offset"] for x in s["skipped"]]), F.offsets_for(500, 30, 2))

    def test_too_many_failed_requests_stop_the_sample(self):
        hub = FakeHub(rows=[swe_row(i) for i in range(500)], fail=self.failing(99))
        with self.assertRaisesRegex(F.HubError, "row requests failed"):
            F.sample_rows("acme/data", None, None, 30, 2, fetch=hub, sleep=NOSLEEP, pause=0)

    def test_rate_limiting_still_stops_at_once(self):
        hub = FakeHub(rows=[swe_row(i) for i in range(500)], fail=self.failing(99, F.RateLimited("429")))
        with self.assertRaises(F.RateLimited):
            F.sample_rows("acme/data", None, None, 30, 2, fetch=hub, sleep=NOSLEEP, pause=0)


class Transport(unittest.TestCase):
    def test_file_downloads_open_only_hub_urls(self):
        for url in ("http://huggingface.co/datasets/a/b/resolve/x/f", "https://evil.example/f", "https://cdn-lfs.hf.co/f",
                    "https://huggingface.co.evil.example/f", "file:///etc/passwd"):
            with self.subTest(url=url):
                with self.assertRaises(F.HFError):
                    F.http_open(url)

    def test_redirects_may_reach_the_hub_cdn_only(self):
        self.assertTrue(F._hub_or_cdn("https://cas-bridge.xethub.hf.co/x"))
        self.assertTrue(F._hub_or_cdn("https://cdn-lfs.huggingface.co/x"))
        for bad in ("https://hf.co.evil.example/x", "https://evilhf.co/x", "http://cdn-lfs.hf.co/x", "https://example.com/x"):
            self.assertFalse(F._hub_or_cdn(bad), bad)

    def test_a_resumed_download_asks_for_the_missing_bytes_only(self):
        from unittest import mock
        seen = []

        class Opener:
            def open(self, req, timeout=None):
                seen.append(dict(req.header_items()))
                return "response"
        with mock.patch.object(F.urllib.request, "build_opener", lambda *h: Opener()):
            F.http_open("https://huggingface.co/datasets/a/b/resolve/" + "c" * 40 + "/f.jsonl", start=100)
            F.http_open("https://huggingface.co/datasets/a/b/resolve/" + "c" * 40 + "/f.jsonl")
        self.assertEqual(seen[0].get("Range"), "bytes=100-")
        self.assertNotIn("Range", seen[1])

    def test_listing_pages_only_from_the_hub(self):
        for url in ("https://datasets-server.huggingface.co/x", "https://evil.example/api", "http://huggingface.co/api"):
            with self.assertRaises(F.HFError):
                F.http_page(url)


if __name__ == "__main__":
    unittest.main()
