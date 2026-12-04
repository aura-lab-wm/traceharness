"""catalog.hf_rows under hostile input: a huge line, a gzip bomb, whitespace-only files, a 2 GB stream. Memory stays
bounded, a row too large is skipped and counted, and normal files read as before."""
import gzip
import json
import os
import shutil
import sys
import tempfile
import tracemalloc
import unittest
import zipfile
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.catalog import hf_load as L            # noqa: E402
from traceharness.catalog import hf_rows as R            # noqa: E402

MB = 1024 * 1024


def peak(fn):
    """(result, peak bytes Python allocated while running fn)."""
    tracemalloc.start()
    try:
        out = fn()
        return out, tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="th-rows-")
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def path(self, name, data: bytes):
        p = os.path.join(self.tmp, name)
        with open(p, "wb") as f:
            f.write(data)
        return p


class Jsonl(Case):
    def test_a_gzip_bomb_of_one_huge_line_is_skipped_in_bounded_memory_and_reading_resyncs(self):
        line = b'{"x": "' + b"a" * (40 * MB) + b'"}\n'
        p = self.path("bomb.jsonl.gz", gzip.compress(line + b'{"ok": 1}\n', 9))
        self.assertLess(os.path.getsize(p), MB)
        with mock.patch.object(R, "MAX_VALUE", MB):
            got, top = peak(lambda: [r for r, _ in R.rows(p)])
        self.assertIsInstance(got[0], R.RowTooLarge)
        self.assertEqual(got[1:], [{"ok": 1}])
        self.assertLess(top, 8 * MB)

    def test_the_decompressed_bytes_of_a_file_are_capped(self):
        p = self.path("many.jsonl.gz", gzip.compress(b'{"a": 1}\n' * 400_000, 9))
        with mock.patch.object(R, "MAX_DECOMPRESSED", MB), mock.patch.object(R, "RATIO", 2):
            with self.assertRaisesRegex(ValueError, "decompressed"):
                list(R.rows(p))

    def test_a_file_of_whitespace_has_no_rows(self):
        p = self.path("blank.jsonl", b" \n\t\n" * 1000)
        self.assertEqual(list(R.rows(p)), [])

    def test_normal_lines_read_as_before(self):
        rows = [{"i": i, "t": "x" * i} for i in range(50)]
        p = self.path("ok.jsonl", b"".join(json.dumps(r).encode() + b"\n" for r in rows) + b"[1]\nnot json\n")
        got = [r for r, _ in R.rows(p)]
        self.assertEqual(got, rows + [None, None])


class JsonArray(Case):
    def test_only_whitespace_is_no_rows_and_too_much_before_the_first_token_is_an_error(self):
        self.assertEqual(list(R.rows(self.path("a.json", b"   \n" * 100))), [])
        p = self.path("b.json", b" " * (2 * MB) + b"[]")
        with self.assertRaisesRegex(ValueError, "whitespace before the first"):
            list(R.rows(p))

    def test_whitespace_between_rows_is_not_accumulated(self):
        p = self.path("c.json", b"[" + b" " * (3 * MB) + b'{"a": 1}]')
        with self.assertRaisesRegex(ValueError, "whitespace"):
            list(R.rows(p))

    def test_a_2gb_stream_of_one_value_is_skipped_in_bounded_memory(self):
        chunk = b"a" * MB

        def stream():
            yield b'[{"big": "'
            for _ in range(2048):                       # 2 GB of one string, never held whole
                yield chunk
            yield b'"}, {"small": 2}]'
        with mock.patch.object(R, "MAX_VALUE", 4 * MB):
            got, top = peak(lambda: list(R.array_values(stream())))
        self.assertIsInstance(got[0], R.RowTooLarge)
        self.assertGreater(got[0].size, 2048 * MB)
        self.assertEqual(got[1:], [{"small": 2}])
        self.assertLess(top, 16 * MB)                   # the row limit plus a chunk, never the stream

    def test_a_large_value_is_scanned_once_not_reparsed_per_chunk(self):
        value = {"t": "q" * (8 * MB), "n": [1, {"x": "]}\\\""}]}
        data = json.dumps([value, {"b": 1}]).encode()
        calls = []
        real = json.loads
        with mock.patch.object(R.json, "loads", side_effect=lambda s, *a, **k: calls.append(len(s)) or real(s, *a, **k)), \
                mock.patch.object(R, "CHUNK", 64 * 1024):
            got = [r for r, _ in R.rows(self.path("d.json", data))]
        self.assertEqual(got, [value, {"b": 1}])
        self.assertEqual(len(calls), 2)                 # one parse per row, never one per chunk

    def test_strings_with_brackets_escapes_and_scalars_read_exactly(self):
        rows = [{"a": "x]y}z\\\"[{"}, 3, "s,]", None, {"nested": [[1, 2], {"k": "]"}]}, True]
        p = self.path("e.json", json.dumps(rows).encode())
        with mock.patch.object(R, "CHUNK", 3):
            got = [r for r, _ in R.rows(p)]
        self.assertEqual(got, [rows[0], None, None, None, rows[4], None])

    def test_an_object_file_is_one_row_or_its_list(self):
        self.assertEqual([r for r, _ in R.rows(self.path("f.json", b'{"rows": [{"a": 1}, {"a": 2}]}'))], [{"a": 1}, {"a": 2}])
        self.assertEqual([r for r, _ in R.rows(self.path("g.json", b' {"a": 1} '))], [{"a": 1}])

    def test_a_gzipped_list_is_capped_too(self):
        p = self.path("h.json.gz", gzip.compress(b"[" + b'{"a": 1},' * 300_000 + b'{"a": 2}]', 9))
        with mock.patch.object(R, "MAX_DECOMPRESSED", MB), mock.patch.object(R, "RATIO", 2):
            with self.assertRaisesRegex(ValueError, "decompressed"):
                list(R.rows(p))


class Zips(Case):
    def test_a_zip_member_larger_than_the_cap_is_not_unpacked(self):
        copy = os.path.join(self.tmp, "copy")
        os.makedirs(os.path.join(copy, "files"))
        with zipfile.ZipFile(os.path.join(copy, "files", "a.zip"), "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("big.jsonl", b'{"a": 1}\n' * 300_000)
            z.writestr("small.jsonl", b'{"a": 1}\n')
        with mock.patch.object(R, "MAX_DECOMPRESSED", MB), mock.patch.object(R, "RATIO", 2):
            notes = L.expand_zips(copy)
        out = os.path.join(copy, "extracted", "a")
        self.assertFalse(os.path.exists(os.path.join(out, "big.jsonl")))
        self.assertTrue(os.path.exists(os.path.join(out, "small.jsonl")))
        self.assertTrue(any("big.jsonl" in n and "unpacked" in n for n in notes))


    def test_a_member_declaring_too_large_a_size_is_never_opened(self):
        copy = os.path.join(self.tmp, "copy2")
        os.makedirs(os.path.join(copy, "files"))
        with zipfile.ZipFile(os.path.join(copy, "files", "a.zip"), "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("big.jsonl", b'{"a": 1}\n' * 300_000)
            z.writestr("small.jsonl", b'{"a": 1}\n')
        opened = []
        real = L._copy_capped

        def spy(z, info, out, cap):
            opened.append(info.filename)
            return real(z, info, out, cap)
        with mock.patch.object(R, "MAX_DECOMPRESSED", MB), mock.patch.object(R, "RATIO", 2), \
                mock.patch.object(L, "_copy_capped", spy):
            L.expand_zips(copy)
        self.assertEqual(opened, ["small.jsonl"])

    def test_a_member_that_unpacks_past_its_cap_is_removed(self):
        import io

        class Z:
            def open(self, info):
                return io.BytesIO(b"x" * (3 * MB))
        out = os.path.join(self.tmp, "member.jsonl")
        self.assertFalse(L._copy_capped(Z(), None, out, MB))
        self.assertFalse(os.path.exists(out))
        self.assertTrue(L._copy_capped(Z(), None, out, 4 * MB))
        self.assertEqual(os.path.getsize(out), 3 * MB)


class LoaderCounts(Case):
    def test_the_load_reports_rows_too_large(self):
        from tests_agentlab.hf_fake import msg_row
        base = os.path.join(self.tmp, "downloads", "acme__big")
        os.makedirs(os.path.join(base, "files"))
        with open(os.path.join(base, "files", "a.jsonl"), "w") as f:
            f.write(json.dumps(msg_row(1, as_string=False)) + "\n")
            f.write('{"messages": "' + "z" * 5000 + '"}\n')
            f.write(json.dumps(msg_row(2, as_string=False)) + "\n")
        with open(os.path.join(base, "provenance.json"), "w") as f:
            json.dump({"source": "huggingface", "dataset": "acme/big", "revision": "r" * 40, "license": "mit",
                       "redistributable": True, "complete": True}, f)
        with mock.patch.object(R, "MAX_VALUE", 1000):
            res = L.load("acme/big", root=os.path.join(self.tmp, "downloads"), runs_root=os.path.join(self.tmp, "runs"))
        self.assertEqual((res["imported"], res["skipped"], res["too_large"]), (2, 1, 1))
        self.assertIn("1 rows too large, skipped", res["warnings"])


if __name__ == "__main__":
    unittest.main()
