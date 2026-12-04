"""catalog.hf_download: plan, streaming download, hash checks, resume, cancel, licence (fake Hub, no network)."""
import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.parse

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from tests_agentlab.hf_fake import FakeHub                # noqa: E402
from traceharness.catalog import hf_download as D        # noqa: E402
from traceharness.catalog import hf_fetch as F           # noqa: E402

NOSLEEP = lambda s: None                                  # noqa: E731
SHA = "c" * 40


def git_oid(data: bytes) -> str:
    return hashlib.sha1(b"blob %d\x00" % len(data) + data).hexdigest()


class FakeFiles:
    """The Hub's tree pages and file bytes. LFS files carry a sha256, the rest a git blob oid."""

    def __init__(self, files, lfs=("data/train-0.parquet",), page_size=2, unsafe=()):
        self.files, self.lfs, self.page_size, self.unsafe = dict(files), set(lfs), page_size, list(unsafe)
        self.opened, self.cut_after, self.honour_range = [], None, True

    def entries(self):
        out = [{"type": "directory", "path": "data", "oid": "d", "size": 0}]
        for p, data in self.files.items():
            e = {"type": "file", "path": p, "size": len(data), "oid": git_oid(data)}
            if p in self.lfs:
                e["oid"] = "pointer-oid"
                e["lfs"] = {"oid": hashlib.sha256(data).hexdigest(), "size": len(data), "pointerSize": 130}
            out.append(e)
        out += [{"type": "file", "path": p, "size": 1, "oid": "x"} for p in self.unsafe]
        return out

    def page(self, url):
        u = urllib.parse.urlsplit(url)
        assert u.hostname == "huggingface.co" and u.path.startswith("/api/datasets/acme/traj/tree/"), url
        q = dict(urllib.parse.parse_qsl(u.query))
        start = int(q.get("cursor", 0))
        items = self.entries()
        nxt = f"https://huggingface.co{u.path}?recursive=true&cursor={start + self.page_size}" if start + self.page_size < len(items) else None
        return items[start:start + self.page_size], nxt

    def open(self, url, start=0):
        u = urllib.parse.urlsplit(url)
        assert u.hostname == "huggingface.co" and f"/resolve/{SHA}/" in u.path, url
        path = urllib.parse.unquote(u.path.split(f"/resolve/{SHA}/", 1)[1])
        self.opened.append((path, start))
        data = self.files[path]
        if start and self.honour_range:
            body, status = data[start:], 206
        else:
            body, status = data, 200
        if self.cut_after is not None:
            body = body[:self.cut_after]
        r = io.BytesIO(body)
        r.status = status
        return r


FILES = {"README.md": b"---\nlicense: mit\n---\n# card\n", "data/train-0.parquet": b"P" * 5000,
         "data/part-1.jsonl": b'{"a": 1}\n' * 300, "data/part-2.jsonl.gz": b"\x1f\x8b" + b"z" * 700,
         "scripts/build.py": b"print('x')\n", ".gitattributes": b"* text\n", "logs/run.eval": b"PK" + b"e" * 100}


class Case(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="th-dl-")
        self.addCleanup(shutil.rmtree, self.root, True)
        self.hub = FakeHub(dataset="acme/traj", sha=SHA, license="mit")
        self.fx = FakeFiles(FILES)

    def plan(self, **kw):
        return D.plan("acme/traj", fetch=self.hub, page=self.fx.page, sleep=NOSLEEP, **kw)

    def download(self, **kw):
        kw.setdefault("free_bytes", 10 ** 12)
        return D.download("acme/traj", root=self.root, fetch=self.hub, page=self.fx.page, opener=self.fx.open, sleep=NOSLEEP, **kw)

    def base(self):
        return os.path.join(self.root, "acme__traj")


class Plan(Case):
    def test_data_files_and_the_card_across_pages_with_sizes_before_anything_is_fetched(self):
        p = self.plan()
        self.assertEqual(sorted(f["path"] for f in p["files"]),
                         ["README.md", "data/part-1.jsonl", "data/part-2.jsonl.gz", "data/train-0.parquet", "logs/run.eval"])
        self.assertEqual(p["total_bytes"], sum(len(FILES[f["path"]]) for f in p["files"]))
        self.assertEqual((p["revision"], p["license"], p["redistributable"]), (SHA, "mit", True))
        self.assertEqual(p["by_type"][".parquet"], {"files": 1, "bytes": 5000})
        self.assertEqual(self.fx.opened, [])

    def test_include_patterns_narrow_the_data_and_the_card_always_travels(self):
        p = self.plan(include=["data/*.jsonl"])
        self.assertEqual(sorted(f["path"] for f in p["files"]), ["README.md", "data/part-1.jsonl"])

    def test_unsafe_paths_from_the_hub_are_refused(self):
        self.fx = FakeFiles(FILES, unsafe=["../escape.json", "/abs.json", "a\\b.json", "a/./b.json", "x\x01.json", "a//b.json"])
        p = self.plan()
        self.assertEqual(p["unsafe_paths"], 6)
        self.assertFalse(any(".." in f["path"] or f["path"].startswith("/") for f in p["files"]))

    def test_bad_include_patterns_and_ids_are_refused_before_any_request(self):
        for bad in (["../*"], ["/etc/*"], ["a b"], "data/*", [1], ["x"] * 33):
            with self.subTest(bad=bad):
                with self.assertRaises(F.HFError):
                    self.plan(include=bad)
        for bad in ("a/../b", "a", "a/b/c"):
            with self.assertRaises(F.HFError):
                D.plan(bad, fetch=self.hub, page=self.fx.page)
        self.assertEqual(self.hub.calls, [])

    def test_a_gated_dataset_is_refused(self):
        self.hub = FakeHub(dataset="acme/traj", sha=SHA, gated="manual")
        with self.assertRaisesRegex(F.HFError, "gated"):
            self.plan()


class Download(Case):
    def test_files_land_under_the_dataset_folder_with_provenance_and_hashes(self):
        res = self.download()
        base = self.base()
        for path in ("README.md", "data/train-0.parquet", "data/part-1.jsonl", "logs/run.eval"):
            with open(os.path.join(base, "files", path), "rb") as f:
                self.assertEqual(f.read(), FILES[path])
        self.assertFalse(os.path.exists(os.path.join(base, "files", "scripts", "build.py")))
        prov = json.load(open(os.path.join(base, "provenance.json")))
        self.assertEqual((prov["dataset"], prov["revision"], prov["license"], prov["redistributable"], prov["complete"]),
                         ("acme/traj", SHA, "mit", True, True))
        self.assertEqual({f["path"]: f["sha256"] for f in prov["files"]},
                         {p: hashlib.sha256(FILES[p]).hexdigest() for p in (f["path"] for f in prov["files"])})
        self.assertEqual(prov["card"], "README.md")
        self.assertEqual(res["fetched_files"], 5)
        self.assertEqual(os.stat(base).st_mode & 0o077, 0)

    def test_a_rerun_fetches_nothing_that_is_already_here(self):
        self.download()
        self.fx.opened.clear()
        res = self.download()
        self.assertEqual((self.fx.opened, res["fetched_files"]), ([], 0))

    def test_an_interrupted_file_resumes_from_its_bytes(self):
        self.fx.cut_after = 2000
        with self.assertRaisesRegex(F.HubError, "resume"):
            self.download(include=["data/*.parquet"])
        part = os.path.join(self.base(), "files", "data", "train-0.parquet.part")
        self.assertEqual(os.path.getsize(part), 2000)
        self.assertFalse(os.path.exists(part[:-5]))
        self.fx.cut_after = None
        self.fx.opened.clear()
        self.download(include=["data/*.parquet"])
        self.assertIn(("data/train-0.parquet", 2000), self.fx.opened)
        with open(part[:-5], "rb") as f:
            self.assertEqual(f.read(), FILES["data/train-0.parquet"])

    def test_a_server_that_ignores_the_range_restarts_the_file_cleanly(self):
        self.fx.cut_after = 1000
        with self.assertRaises(F.HubError):
            self.download(include=["data/*.parquet"])
        self.fx.cut_after, self.fx.honour_range = None, False
        self.download(include=["data/*.parquet"])
        with open(os.path.join(self.base(), "files", "data", "train-0.parquet"), "rb") as f:
            self.assertEqual(f.read(), FILES["data/train-0.parquet"])

    def test_bytes_that_do_not_match_the_hash_are_never_kept(self):
        files = dict(FILES)
        fx = FakeFiles(files)
        entries = fx.entries()
        fx.entries = lambda: entries                            # the list states the old bytes
        fx.files["data/part-1.jsonl"] = b"x" * len(FILES["data/part-1.jsonl"])
        self.fx = fx
        with self.assertRaisesRegex(F.HubError, "do not match"):
            self.download(include=["data/part-1.jsonl"])
        d = os.path.join(self.base(), "files", "data")
        self.assertEqual([n for n in os.listdir(d) if n.startswith("part-1")], [])

    def test_cancel_stops_and_keeps_what_was_fetched(self):
        ev = threading.Event()
        ev.set()
        with self.assertRaises(D.Cancelled):
            self.download(include=["data/*.parquet"], cancel=ev)
        prov = json.load(open(os.path.join(self.base(), "provenance.json")))
        self.assertFalse(prov["complete"])

    def test_a_selection_larger_than_confirmed_or_than_the_disk_is_refused_before_fetching(self):
        with self.assertRaisesRegex(F.HFError, "confirmed"):
            self.download(confirm_bytes=100)
        with self.assertRaisesRegex(F.HFError, "disk"):
            self.download(free_bytes=10)
        self.assertEqual(self.fx.opened, [])

    def test_a_new_revision_does_not_overwrite_the_copy_unless_asked(self):
        self.download(include=["data/*.jsonl"])
        self.hub = FakeHub(dataset="acme/traj", sha="d" * 40, license="mit")
        with self.assertRaisesRegex(F.HFError, "replace"):
            D.download("acme/traj", root=self.root, fetch=self.hub, page=self.fx.page, opener=self.fx.open, free_bytes=10 ** 12)

    def test_the_licence_travels_and_a_non_permissive_one_is_marked(self):
        self.hub = FakeHub(dataset="acme/traj", sha=SHA, license="other")
        self.download(include=["data/*.jsonl"])
        prov = json.load(open(os.path.join(self.base(), "provenance.json")))
        self.assertEqual((prov["license"], prov["redistributable"]), ("other", False))
        self.assertIn("keep this copy on this computer", prov["license_note"])
        self.assertEqual(D.local(self.root)[0]["redistributable"], False)

    def test_progress_reports_bytes_against_the_planned_total(self):
        seen = []
        self.download(progress=lambda d, t, u: seen.append((d, t, u)))
        total = self.plan()["total_bytes"]
        self.assertEqual(seen[-1], (total, total, "bytes"))
        self.assertTrue(all(a[0] <= b[0] for a, b in zip(seen, seen[1:])))


if __name__ == "__main__":
    unittest.main()
