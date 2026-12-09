"""Import a harness from a link (the machine page): https only, from Hugging Face or GitHub, 256 KB at most, and the
file must be harness blocks. The network is stubbed; no request leaves this computer."""
import json
import os
import sys
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi import HTTPException  # noqa: E402

from traceharness.backend import blocks_api as B  # noqa: E402

BLOCKS = [{"type": "prompt", "text": "Fix the issue."}, {"type": "tools", "names": ["read_file", "submit"]}]


class FetchTest(unittest.TestCase):
    def fetch(self, url, body=json.dumps({"blocks": BLOCKS}).encode()):
        seen = {}

        def fake(u):
            seen["url"] = u
            return body
        with mock.patch.object(B, "_open", fake):
            return B.fetch_url(url), seen.get("url")

    def test_a_hugging_face_file_gives_its_blocks(self):
        out, url = self.fetch("https://huggingface.co/datasets/acme/harnesses/blob/main/swe.json")
        self.assertEqual(out["blocks"], BLOCKS)
        self.assertEqual(out["name"], "swe")
        self.assertEqual(url, "https://huggingface.co/datasets/acme/harnesses/resolve/main/swe.json")

    def test_a_github_page_link_is_read_as_the_raw_file(self):
        _, url = self.fetch("https://github.com/acme/harnesses/blob/main/agents/swe.json")
        self.assertEqual(url, "https://raw.githubusercontent.com/acme/harnesses/main/agents/swe.json")

    def test_a_bare_list_of_blocks_is_accepted(self):
        out, _ = self.fetch("https://raw.githubusercontent.com/acme/h/main/a.json", json.dumps(BLOCKS).encode())
        self.assertEqual(out["blocks"], BLOCKS)

    def test_other_hosts_and_plain_http_are_refused(self):
        for url in ("http://huggingface.co/x/y.json", "https://example.com/a.json", "https://huggingface.co.evil.io/a",
                    "https://user@github.com/a/b/blob/c/d.json", "file:///etc/passwd"):
            with self.assertRaises(HTTPException, msg=url):
                self.fetch(url)

    def test_a_file_over_256_kb_is_refused(self):
        with self.assertRaises(HTTPException) as e:
            self.fetch("https://raw.githubusercontent.com/a/b/c/d.json", b"[" + b" " * (256 * 1024) + b"]")
        self.assertIn("256 KB", e.exception.detail)

    def test_a_file_that_is_not_blocks_is_refused(self):
        with self.assertRaises(HTTPException) as e:
            self.fetch("https://raw.githubusercontent.com/a/b/c/d.json", b'{"model": "x"}')
        self.assertIn("harness blocks", e.exception.detail)


if __name__ == "__main__":
    unittest.main()
