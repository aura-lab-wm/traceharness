"""The wheel copied to another machine (docs/REMOTE.md): the TraceHarness that is running here, built once per
version and content, from a checkout or from the installed files."""
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.remote import package   # noqa: E402


def write(path: Path, text: str = "") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


class InstalledTest(unittest.TestCase):
    """An installed TraceHarness has no pyproject beside it: its RECORD says which files it is."""

    def setUp(self):
        self.site = Path(tempfile.mkdtemp())
        write(self.site / "traceharness" / "__init__.py", "")
        write(self.site / "traceharness" / "x.py", "X = 1\n")
        di = self.site / "traceharness-0.6.0.dist-info"
        write(di / "METADATA", "Metadata-Version: 2.1\nName: traceharness\nVersion: 0.6.0\n")
        write(di / "WHEEL", "Wheel-Version: 1.0\nGenerator: x\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
        write(di / "INSTALLER", "pip\n")
        write(di / "RECORD", "\n".join([
            "traceharness/__init__.py,sha256=a,0", "traceharness/x.py,sha256=b,6",
            "traceharness-0.6.0.dist-info/METADATA,,", "traceharness-0.6.0.dist-info/WHEEL,,",
            "traceharness-0.6.0.dist-info/INSTALLER,,", "traceharness-0.6.0.dist-info/RECORD,,",
            "../../../bin/traceharness,sha256=c,10", ""]))
        self.cache = Path(tempfile.mkdtemp())

    def no_build(self, *a, **k):
        raise AssertionError("an installed TraceHarness is repacked, not built")

    def test_the_wheel_holds_the_package_and_its_metadata_only(self):
        wheel, tag = package.local_wheel(self.cache, pkg_dir=self.site / "traceharness", build=self.no_build)
        self.assertTrue(tag.startswith("0.6.0-"))
        self.assertEqual(wheel.name, "traceharness-0.6.0-py3-none-any.whl")
        names = sorted(zipfile.ZipFile(wheel).namelist())
        self.assertEqual(names, ["traceharness-0.6.0.dist-info/METADATA", "traceharness-0.6.0.dist-info/RECORD",
                                 "traceharness-0.6.0.dist-info/WHEEL", "traceharness/__init__.py", "traceharness/x.py"])
        self.assertIn("traceharness/x.py,sha256=", zipfile.ZipFile(wheel).read("traceharness-0.6.0.dist-info/RECORD").decode())

    def test_the_second_time_it_is_the_cached_wheel(self):
        first = package.local_wheel(self.cache, pkg_dir=self.site / "traceharness", build=self.no_build)
        self.assertEqual(package.local_wheel(self.cache, pkg_dir=self.site / "traceharness", build=self.no_build), first)

    def test_a_changed_file_is_a_new_build(self):
        _, a = package.local_wheel(self.cache, pkg_dir=self.site / "traceharness", build=self.no_build)
        rec = self.site / "traceharness-0.6.0.dist-info" / "RECORD"
        rec.write_text(rec.read_text().replace("sha256=b,6", "sha256=z,7"))
        _, b = package.local_wheel(self.cache, pkg_dir=self.site / "traceharness", build=self.no_build)
        self.assertNotEqual(a, b)


class CheckoutTest(unittest.TestCase):
    """A checkout has pyproject.toml beside the package: pip builds the wheel, once per content."""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        write(self.root / "pyproject.toml", '[project]\nname = "traceharness"\nversion = "0.6.0"\n')
        write(self.root / "traceharness" / "__init__.py", "")
        write(self.root / "traceharness" / "frontend" / "node_modules" / "big.js", "x" * 10)
        self.cache = Path(tempfile.mkdtemp())
        self.calls = []

    def build(self, args, **kw):
        self.calls.append(args)
        out = Path(args[args.index("-w") + 1])
        write(out / "traceharness-0.6.0-py3-none-any.whl", "wheel")

    def test_pip_builds_it_once_without_dependencies(self):
        wheel, tag = package.local_wheel(self.cache, pkg_dir=self.root / "traceharness", build=self.build)
        self.assertEqual(len(self.calls), 1)
        self.assertIn("--no-deps", self.calls[0])
        self.assertIn(str(self.root), self.calls[0])
        self.assertTrue(wheel.exists())
        self.assertTrue(tag.startswith("0.6.0-"))
        package.local_wheel(self.cache, pkg_dir=self.root / "traceharness", build=self.build)
        self.assertEqual(len(self.calls), 1)

    def test_node_modules_do_not_change_the_build(self):
        _, a = package.local_wheel(self.cache, pkg_dir=self.root / "traceharness", build=self.build)
        write(self.root / "traceharness" / "frontend" / "node_modules" / "other.js", "y")
        _, b = package.local_wheel(self.cache, pkg_dir=self.root / "traceharness", build=self.build)
        self.assertEqual(a, b)
        write(self.root / "traceharness" / "y.py", "Y = 2\n")
        _, c = package.local_wheel(self.cache, pkg_dir=self.root / "traceharness", build=self.build)
        self.assertNotEqual(a, c)


if __name__ == "__main__":
    unittest.main()
