"""Two opt-in tool settings: edit_match "unique" refuses an edit whose `old` text appears more than once, and
read_lines lets read_file read a range of lines. At their defaults a harness behaves, and hashes, as before."""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.core.blocks import compile_blocks, palette      # noqa: E402
from traceharness.core.grader import load_task                     # noqa: E402
from traceharness.core.harness import HarnessConfig, content_hash, run_task   # noqa: E402
from traceharness.core.mock import MockProvider                    # noqa: E402
from traceharness.core.providers import ChatResponse, Provider, ToolCall   # noqa: E402
from traceharness.core.tools import ALL_TOOLS, Sandbox, tool_specs  # noqa: E402

TWICE = "x = 1\ny = 2\nx = 1\n"


def sandbox(text: str) -> tuple[Sandbox, str]:
    task = tempfile.mkdtemp()
    os.makedirs(os.path.join(task, "repo"))
    with open(os.path.join(task, "repo", "a.py"), "w") as f:
        f.write(text)
    sb = Sandbox(task)
    return sb, os.path.join(sb.workdir, "a.py")


def body(path: str) -> str:
    with open(path) as f:
        return f.read()


class UniqueEditTest(unittest.TestCase):
    def test_unique_refuses_two_matches_and_leaves_the_file(self):
        sb, path = sandbox(TWICE)
        result, stats = sb.edit_file("a.py", "x = 1", "x = 3", unique=True)
        self.assertTrue(result.startswith("ERROR"))
        self.assertIn("2 times", result)
        self.assertIsNone(stats)
        self.assertEqual(body(path), TWICE)

    def test_unique_edits_a_single_match(self):
        sb, path = sandbox(TWICE)
        result, stats = sb.edit_file("a.py", "y = 2", "y = 5", unique=True)
        self.assertEqual(result, "edited a.py")
        self.assertIsNotNone(stats)
        self.assertEqual(body(path), "x = 1\ny = 5\nx = 1\n")

    def test_first_still_edits_the_first_of_two(self):
        sb, path = sandbox(TWICE)
        result, _ = sb.edit_file("a.py", "x = 1", "x = 3")
        self.assertEqual(result, "edited a.py")
        self.assertEqual(body(path), "x = 3\ny = 2\nx = 1\n")


class ReadLinesTest(unittest.TestCase):
    def setUp(self):
        self.sb, _ = sandbox("".join(f"line {i}\n" for i in range(1, 11)))

    def test_a_range_keeps_the_file_line_numbers(self):
        self.assertEqual(self.sb.read_file("a.py", start_line=4, end_line=5), "   4| line 4\n   5| line 5")

    def test_an_open_end_reads_to_the_last_line(self):
        self.assertEqual(self.sb.read_file("a.py", start_line=10), "  10| line 10")

    def test_an_end_past_the_file_stops_at_its_last_line(self):
        self.assertEqual(self.sb.read_file("a.py", start_line=9, end_line=50), "   9| line 9\n  10| line 10")

    def test_a_start_past_the_file_says_how_long_it_is(self):
        result = self.sb.read_file("a.py", start_line=11)
        self.assertTrue(result.startswith("ERROR"))
        self.assertIn("10 lines", result)

    def test_bad_ranges_are_errors(self):
        for start, end in ((0, 2), (5, 4), ("3", 4), (True, 2), (2.0, 3)):
            self.assertTrue(self.sb.read_file("a.py", start_line=start, end_line=end).startswith("ERROR"), (start, end))

    def test_no_range_reads_the_whole_file(self):
        self.assertEqual(len(self.sb.read_file("a.py").splitlines()), 10)


class ToolSpecsTest(unittest.TestCase):
    def test_defaults_are_the_tools_as_before(self):
        names = list(ALL_TOOLS)
        self.assertEqual(tool_specs(names), [ALL_TOOLS[n] for n in names])

    def test_read_lines_adds_an_optional_range(self):
        spec = {t["name"]: t for t in tool_specs(["read_file"], read_lines=True)}["read_file"]
        props = spec["parameters"]["properties"]
        self.assertEqual(props["start_line"]["type"], "integer")
        self.assertEqual(props["end_line"]["type"], "integer")
        self.assertEqual(spec["parameters"]["required"], ["path"])

    def test_unique_says_so_in_the_description(self):
        spec = tool_specs(["edit_file"], edit_match="unique")[0]
        self.assertIn("exactly once", spec["description"])
        self.assertNotIn("first", spec["description"])

    def test_specs_never_change_the_shared_table(self):
        before = repr(ALL_TOOLS)
        tool_specs(list(ALL_TOOLS), edit_match="unique", read_lines=True)
        self.assertEqual(repr(ALL_TOOLS), before)


class HashTest(unittest.TestCase):
    def test_a_config_at_the_defaults_hashes_as_one_written_before_the_fields(self):
        # the default harness's hash with the code from before these two fields existed
        self.assertEqual(content_hash(HarnessConfig()), "e2fb4042aa89")

    def test_each_setting_is_its_own_harness(self):
        base = content_hash(HarnessConfig())
        self.assertNotEqual(content_hash(HarnessConfig(edit_match="unique")), base)
        self.assertNotEqual(content_hash(HarnessConfig(read_lines=True)), base)


class BlocksTest(unittest.TestCase):
    STACK = [{"type": "prompt", "text": "Fix it."}, {"type": "stop", "max_steps": 10}]

    def compile(self, tools_block):
        return compile_blocks(self.STACK + [tools_block])

    def test_the_tools_block_carries_both_settings(self):
        out = self.compile({"type": "tools", "names": ["read_file", "edit_file", "submit"], "edit_match": "unique", "read_lines": True})
        self.assertTrue(out["ok"], out.get("errors"))
        self.assertEqual(out["harness"]["edit_match"], "unique")
        self.assertIs(out["harness"]["read_lines"], True)

    def test_left_out_they_are_the_defaults(self):
        out = self.compile({"type": "tools", "names": ["read_file", "edit_file", "submit"]})
        self.assertEqual((out["harness"]["edit_match"], out["harness"]["read_lines"]), ("first", False))

    def test_bad_values_are_refused(self):
        for extra in ({"edit_match": "last"}, {"edit_match": ""}, {"read_lines": "yes"}, {"read_lines": 1}):
            out = self.compile({"type": "tools", "names": ["read_file"], **extra})
            self.assertFalse(out["ok"], extra)

    def test_the_palette_shows_what_each_setting_sends(self):
        variants = palette()["tool_variants"]
        self.assertEqual([i["name"] for i in variants["read_lines"]["read_file"]["inputs"]], ["path", "start_line", "end_line"])
        self.assertIn("exactly once", variants["edit_unique"]["edit_file"]["description"])


class RecordingMock(MockProvider):
    def chat(self, messages, tools, max_tokens=2048):
        self.seen = tools
        return super().chat(messages, tools, max_tokens)


class Scripted(Provider):
    """Makes one tool call, then submits; keeps what the harness answered."""
    name = "scripted"

    def __init__(self, tool, args):
        super().__init__("scripted")
        self.tool, self.args, self.answers, self.turn = tool, args, [], 0

    def chat(self, messages, tools, max_tokens=2048):
        if messages[-1].get("role") == "tool":
            self.answers.append(messages[-1]["content"])
        self.turn += 1
        call = (ToolCall("c1", self.tool, self.args) if self.turn == 1 else ToolCall("c2", "submit", {"summary": "done"}))
        return ChatResponse(text="", tool_calls=[call], input_tokens=10, output_tokens=5)


class RunTest(unittest.TestCase):
    PATH = "textkit/slug.py"

    def answer(self, cfg, tool, args):
        task = load_task(os.path.join(LAB, "tasks", "t01_slugify"))
        out = tempfile.mkdtemp()
        provider = Scripted(tool, args)
        run_task(task, cfg, provider, out, seed=0)
        shutil.rmtree(out, ignore_errors=True)
        return provider.answers[0]

    def test_a_run_honours_the_range_only_when_the_setting_is_on(self):
        args = {"path": self.PATH, "start_line": 2, "end_line": 3}
        ranged = self.answer(HarnessConfig(tools=["read_file", "submit"], read_lines=True), "read_file", args)
        self.assertEqual([line.split("|")[0].strip() for line in ranged.splitlines()], ["2", "3"])
        whole = self.answer(HarnessConfig(tools=["read_file", "submit"]), "read_file", args)
        self.assertGreater(len(whole.splitlines()), 3)

    def test_a_run_refuses_a_repeated_old_only_when_unique(self):
        # a newline appears on every line of the file
        args = {"path": self.PATH, "old": "\n", "new": "\n"}
        tools = ["edit_file", "submit"]
        self.assertIn("times in the file", self.answer(HarnessConfig(tools=tools, edit_match="unique"), "edit_file", args))
        self.assertEqual(self.answer(HarnessConfig(tools=tools), "edit_file", args), f"edited {self.PATH}")

    def test_a_run_sends_the_chosen_definitions_and_the_mock_still_passes(self):
        task = load_task(os.path.join(LAB, "tasks", "t01_slugify"))
        names = ["list_files", "read_file", "edit_file", "run_tests", "submit"]
        cfg = HarnessConfig(tools=names, edit_match="unique", read_lines=True)
        passed = 0
        for seed in range(10):
            out = tempfile.mkdtemp()
            provider = RecordingMock(seed=seed)
            passed += bool(run_task(task, cfg, provider, out, seed=seed).hidden_pass)
            shutil.rmtree(out, ignore_errors=True)
        sent = {t["name"]: t for t in provider.seen}
        self.assertIn("start_line", sent["read_file"]["parameters"]["properties"])
        self.assertIn("exactly once", sent["edit_file"]["description"])
        self.assertGreater(passed, 0)


if __name__ == "__main__":
    unittest.main()
