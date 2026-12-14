"""Models from the Hugging Face Hub for a machine's page (docs/REMOTE.md): search, a repository's GGUF files by
quantization, and the models a machine's page remembers. No test here talks to the Hub: `fetch` is a stand-in."""
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi import FastAPI                       # noqa: E402
from fastapi.testclient import TestClient         # noqa: E402

from traceharness.catalog import hf_fetch         # noqa: E402
from traceharness.remote import api, hub          # noqa: E402

GB = 1000 ** 3
FOUND = [
    {"id": "acme/all-round-27b-GGUF", "downloads": 900, "likes": 12, "tags": ["gguf"], "private": False},
    {"id": "someone/all-round-27b-remix-GGUF", "downloads": 50, "likes": 1, "pipeline_tag": "image-text-to-text",
     "tags": ["gguf", "image-text-to-text"]},
    {"id": "bad id", "downloads": 5},
    "not a model",
]
FILES = {"id": "acme/all-round-27b-GGUF", "gated": False, "siblings": [
    {"rfilename": "README.md", "size": 2000},
    {"rfilename": "all-round-27b-Q8_0.gguf", "size": 29 * GB},
    {"rfilename": "all-round-27b-UD-Q4_K_M.gguf", "size": int(16.5 * GB)},
    {"rfilename": "BF16/all-round-27b-BF16-00001-of-00002.gguf", "size": 50 * GB},
    {"rfilename": "BF16/all-round-27b-BF16-00002-of-00002.gguf", "size": 5 * GB},
    {"rfilename": "mmproj-F16.gguf", "size": GB},
    {"rfilename": "imatrix_acme.gguf", "size": 1000},
    {"rfilename": "MTP/mtp-all-round-27b-Q4_0.gguf", "size": GB},
    {"rfilename": "notes.gguf", "size": 10},
]}


def fetching(answers: dict):
    seen = []

    def fetch(url):
        seen.append(url)
        for part, answer in answers.items():
            if part in url:
                if isinstance(answer, Exception):
                    raise answer
                return answer, None
        raise AssertionError(url)
    fetch.seen = seen
    return fetch


class SearchTest(unittest.TestCase):
    def test_it_asks_the_hub_for_gguf_models_by_downloads_and_reads_what_it_needs(self):
        fetch = fetching({"/api/models?": FOUND})
        got = hub.search("all round 27b", fetch=fetch)
        self.assertEqual(got, {"models": [
            {"repo": "acme/all-round-27b-GGUF", "downloads": 900, "pictures": False},
            {"repo": "someone/all-round-27b-remix-GGUF", "downloads": 50, "pictures": True}]})
        url = fetch.seen[0]
        self.assertTrue(url.startswith("https://huggingface.co/api/models?"))
        for part in ("search=all+round+27b", "filter=gguf", "sort=downloads", "limit=20"):
            self.assertIn(part, url)

    def test_too_little_to_search_for_asks_nothing(self):
        fetch = fetching({})
        self.assertEqual(hub.search(" q ", fetch=fetch), {"models": []})
        self.assertEqual(fetch.seen, [])

    def test_a_hub_that_refuses_is_a_sentence_of_ours_never_the_exception_text(self):
        got = hub.search("qwen", fetch=fetching({"/api/models?": hf_fetch.RateLimited("the Hub is rate-limiting /internal/path")}))
        self.assertEqual(got["models"], [])
        self.assertIn("wait a moment", got["error"])
        self.assertNotIn("/internal/path", got["error"])
        got = hub.search("qwen", fetch=fetching({"/api/models?": hf_fetch.HubError("socket detail 10.0.0.1")}))
        self.assertIn("could not be reached", got["error"])
        self.assertNotIn("10.0.0.1", got["error"])


class FilesTest(unittest.TestCase):
    def test_a_repository_is_its_quantizations_smallest_first_with_split_files_added_up(self):
        fetch = fetching({"/api/models/acme/all-round-27b-GGUF?blobs=true": FILES})
        got = hub.files("acme/all-round-27b-GGUF", fetch=fetch)
        self.assertEqual(got["repo"], "acme/all-round-27b-GGUF")
        self.assertEqual(got["quants"], [{"quant": "Q4_K_M", "gb": 16.5}, {"quant": "Q8_0", "gb": 29.0},
                                         {"quant": "BF16", "gb": 55.0}])
        # the picture projector is how a GGUF model reads pictures; the Hub's own tag can be missing
        self.assertTrue(got["pictures"])

    def test_two_files_of_one_quantization_are_not_added_together(self):
        # a base and an instruct build, or an old and a new set: the tag resolves to one of them, so the larger is shown
        files = {"siblings": [
            {"rfilename": "m-Q4_K_M.gguf", "size": 4 * GB}, {"rfilename": "m-it-Q4_K_M.gguf", "size": 5 * GB},
            {"rfilename": "old/m-Q8_0-00001-of-00002.gguf", "size": 6 * GB}, {"rfilename": "old/m-Q8_0-00002-of-00002.gguf", "size": 2 * GB},
            {"rfilename": "new/m-Q8_0.gguf", "size": 7 * GB}]}
        got = hub.files("acme/m-GGUF", fetch=fetching({"blobs=true": files}))
        self.assertEqual(got["quants"], [{"quant": "Q4_K_M", "gb": 5.0}, {"quant": "Q8_0", "gb": 8.0}])

    def test_a_projector_or_calibration_file_is_never_a_size_wherever_its_name_says_so(self):
        files = {"siblings": [
            {"rfilename": "m-Q4_K_M.gguf", "size": 4 * GB}, {"rfilename": "m-vl-mmproj-f16.gguf", "size": GB},
            {"rfilename": "m-imatrix-Q8_0.gguf", "size": GB}]}
        got = hub.files("acme/m-GGUF", fetch=fetching({"blobs=true": files}))
        self.assertEqual(got["quants"], [{"quant": "Q4_K_M", "gb": 4.0}])
        self.assertTrue(got["pictures"])

    def test_no_projector_and_no_picture_tag_means_text_only(self):
        files = dict(FILES, siblings=[s for s in FILES["siblings"] if not s["rfilename"].startswith("mmproj")])
        got = hub.files("acme/all-round-27b-GGUF", fetch=fetching({"blobs=true": files}))
        self.assertFalse(got["pictures"])

    def test_a_name_that_is_not_a_repository_asks_nothing(self):
        fetch = fetching({})
        for bad in ("../etc", "acme", "acme/x/../y", "https://evil.example/a/b", ""):
            self.assertIn("error", hub.files(bad, fetch=fetch), bad)
        self.assertEqual(fetch.seen, [])

    def test_a_repository_with_no_gguf_file_says_so(self):
        got = hub.files("acme/all-round-27b", fetch=fetching({"blobs=true": {"siblings": [{"rfilename": "model.safetensors", "size": GB}]}}))
        self.assertEqual(got["quants"], [])
        self.assertIn("no GGUF file", got["error"])


class KeptTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = os.path.join(self.dir.name, "remote", "kept_models.json")
        patch = mock.patch.object(hub, "kept_path", lambda: self.path)
        patch.start()
        self.addCleanup(patch.stop)

    def entry(self, **kw):
        return {"name": "acme/all-round-27b-GGUF", "gguf": "acme/all-round-27b-GGUF", "quant": "Q4_K_M", "gb": 16.5,
                "pictures": True, **kw}

    def test_a_model_kept_for_a_machine_is_there_next_time_newest_first_and_only_for_that_machine(self):
        hub.keep("gpu13", self.entry())
        hub.keep("gpu13", self.entry(quant="Q8_0", gb=29.0))
        hub.keep("here", self.entry(name="acme/small-GGUF", gguf="acme/small-GGUF"))
        self.assertEqual([(m["name"], m["quant"]) for m in hub.kept("gpu13")],
                         [("acme/all-round-27b-GGUF", "Q8_0"), ("acme/all-round-27b-GGUF", "Q4_K_M")])
        self.assertEqual([m["name"] for m in hub.kept("here")], ["acme/small-GGUF"])
        with open(self.path) as f:
            self.assertEqual(sorted(json.load(f)), ["gpu13", "here"])

    def test_keeping_the_same_model_again_does_not_list_it_twice(self):
        hub.keep("gpu13", self.entry())
        hub.keep("gpu13", self.entry(gb=16.6))
        got = hub.kept("gpu13")
        self.assertEqual((len(got), got[0]["gb"]), (1, 16.6))

    def test_forget_removes_one_and_a_broken_file_is_an_empty_list(self):
        hub.keep("gpu13", self.entry())
        hub.keep("gpu13", self.entry(quant="Q8_0"))
        hub.forget("gpu13", "acme/all-round-27b-GGUF", "Q4_K_M")
        self.assertEqual([m["quant"] for m in hub.kept("gpu13")], ["Q8_0"])
        with open(self.path, "w") as f:
            f.write("{not json")
        self.assertEqual(hub.kept("gpu13"), [])
        # the unreadable file is set aside, not written over by the next model kept
        hub.keep("gpu13", self.entry())
        with open(self.path + ".unreadable") as f:
            self.assertEqual(f.read(), "{not json")

    def test_an_entry_that_could_not_be_served_is_refused(self):
        for bad in (self.entry(gguf="../x"), self.entry(quant="Q4 K;rm"), self.entry(name=""), self.entry(gb=-1),
                    self.entry(quant="Q4-K.M"),      # serving takes letters, digits and _ only: do not keep what it would refuse
                    self.entry(gguf=None, ollama=None), self.entry(ollama="a b")):
            with self.assertRaises(ValueError, msg=str(bad)):
                hub.keep("gpu13", bad)
        self.assertEqual(hub.kept("gpu13"), [])

    def test_a_model_known_by_an_ollama_name_is_kept_too(self):
        hub.keep("gpu13", {"name": "Qwen/Qwen3.8-27B", "ollama": "qwen3.8:27b", "quant": "Q8_0", "gb": 31.7})
        self.assertEqual(hub.kept("gpu13")[0]["ollama"], "qwen3.8:27b")


class RoutesTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        for p in (mock.patch.object(hub, "kept_path", lambda: os.path.join(self.dir.name, "kept.json")),
                  mock.patch.object(api, "_hosts", lambda: {"aliases": ["gpu13"], "patterns": []})):
            p.start()
            self.addCleanup(p.stop)
        app = FastAPI()
        app.include_router(api.router)
        self.c = TestClient(app)

    def test_search_and_files_pass_through(self):
        with mock.patch.object(hub, "search", return_value={"models": [{"repo": "a/b", "downloads": 1, "pictures": False}]}) as s, \
                mock.patch.object(hub, "files", return_value={"repo": "a/b", "quants": [], "pictures": False}) as f:
            self.assertEqual(self.c.get("/api/remote/hub/search", params={"q": "qwen"}).json()["models"][0]["repo"], "a/b")
            self.assertEqual(self.c.get("/api/remote/hub/files", params={"repo": "a/b"}).json()["repo"], "a/b")
        s.assert_called_once_with("qwen")
        f.assert_called_once_with("a/b")
        self.assertEqual(self.c.get("/api/remote/hub/search", params={"q": "x" * 300}).status_code, 400)

    def test_kept_models_are_per_machine_and_an_unknown_machine_is_refused(self):
        entry = {"host": "gpu13", "name": "acme/m-GGUF", "gguf": "acme/m-GGUF", "quant": "Q4_K_M", "gb": 4.2, "pictures": False}
        self.assertEqual(self.c.post("/api/remote/kept", json=entry).status_code, 200)
        self.assertEqual([m["name"] for m in self.c.get("/api/remote/kept", params={"host": "gpu13"}).json()["models"]], ["acme/m-GGUF"])
        self.assertEqual(self.c.get("/api/remote/kept", params={"host": "here"}).json()["models"], [])
        self.assertEqual(self.c.post("/api/remote/kept", json=dict(entry, host="not-mine")).status_code, 400)
        self.assertEqual(self.c.post("/api/remote/kept", json=dict(entry, gguf="../x")).status_code, 400)
        self.assertEqual(self.c.get("/api/remote/kept", params={"host": "not-mine"}).status_code, 400)
        self.assertEqual(self.c.post("/api/remote/kept/forget", json={"host": "not-mine", "name": "acme/m-GGUF"}).status_code, 400)
        r = self.c.post("/api/remote/kept/forget", json={"host": "gpu13", "name": "acme/m-GGUF", "quant": "Q4_K_M"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.c.get("/api/remote/kept", params={"host": "gpu13"}).json()["models"], [])


if __name__ == "__main__":
    unittest.main()
