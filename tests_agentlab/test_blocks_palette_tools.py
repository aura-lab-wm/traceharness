"""Build a harness shows each tool as a real model receives it: its name, what it does, and its inputs."""
from __future__ import annotations

import os
import sys
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.core.blocks import palette          # noqa: E402
from traceharness.core.tools import ALL_TOOLS         # noqa: E402


class PaletteToolsTest(unittest.TestCase):
    def test_every_tool_comes_with_its_description_and_inputs(self):
        defs = palette()["tool_defs"]
        self.assertEqual([d["name"] for d in defs], list(palette()["tools"]))
        edit = next(d for d in defs if d["name"] == "edit_file")
        self.assertEqual(edit["description"], ALL_TOOLS["edit_file"]["description"])
        self.assertEqual([(i["name"], i["type"], i["required"]) for i in edit["inputs"]],
                         [("path", "string", True), ("old", "string", True), ("new", "string", True)])
        self.assertEqual(next(d for d in defs if d["name"] == "list_files")["inputs"], [])
        summary = next(d for d in defs if d["name"] == "submit")["inputs"][0]
        self.assertEqual(summary["description"], "One-paragraph summary of what you changed and why.")

    def test_the_default_stack_still_has_no_write_file(self):
        tools = next(b for b in palette()["blank"] if b["type"] == "tools")["names"]
        self.assertNotIn("write_file", tools)


if __name__ == "__main__":
    unittest.main()
