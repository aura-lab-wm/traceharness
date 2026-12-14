"""Models that fit a machine (docs/REMOTE.md): llmfit, pinned, found or installed in TraceHarness's folder there, and
its picks read by field name. The install runs here against a file:// stand-in for the release."""
import hashlib
import io
import json
import os
import platform
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.remote import fit  # noqa: E402

SAMPLE = os.path.join(LAB, "tests_agentlab", "fixtures", "llmfit_recommend.json")
TARGET = {("Linux", "x86_64"): "x86_64-unknown-linux-musl", ("Linux", "aarch64"): "aarch64-unknown-linux-musl",
          ("Darwin", "arm64"): "aarch64-apple-darwin"}.get((platform.system(), platform.machine()))


def sample() -> str:
    with open(SAMPLE) as f:
        return f.read()


def stand_in() -> str:
    """A shell llmfit that knows its version and answers recommend with the sample."""
    return f'#!/bin/sh\ncase "$1" in --version) echo "llmfit {fit.LLMFIT["version"]}";; *) cat "{SAMPLE}";; esac\n'


class ParseTest(unittest.TestCase):
    def test_only_servable_picks_are_kept(self):
        picks = fit.parse_picks(sample(), free_gb=20)
        self.assertEqual([p["name"] for p in picks], ["acme/coder-7b-instruct", "acme/coder-14b-instruct"])
        a, b = picks
        self.assertEqual((a["ollama"], a["gguf"], a["quant"], a["need_gb"], a["params"], a["tps"]),
                         ("acme-coder:7b", "acme/coder-7b-instruct-GGUF", "Q8_0", 10.25, "7.6B", 112.3))
        self.assertEqual((b["ollama"], b["gguf"], b["installed"]), (None, "acme/coder-14b-instruct-GGUF", True))

    def test_a_pick_that_needs_your_job_stopped_is_marked_not_now(self):
        a, b = fit.parse_picks(sample(), free_gb=12)
        self.assertEqual((a["now"], b["now"]), (True, False))

    def test_models_from_their_makers_come_before_remixes(self):
        data = json.loads(sample())
        data["models"][0]["name"] = "someone/coder-7b-remix"
        data["models"][2]["name"] = "Qwen/coder-14b-instruct"
        picks = fit.parse_picks(json.dumps(data), free_gb=20)
        self.assertEqual([(p["name"], p["original"]) for p in picks],
                         [("Qwen/coder-14b-instruct", True), ("someone/coder-7b-remix", False)])

    def test_on_the_coding_tab_coding_models_lead_and_general_ones_follow(self):
        data = json.loads(sample())
        general = dict(data["models"][0], name="Qwen/all-round-27b", category="Multimodal")
        remix = dict(data["models"][0], name="someone/all-round-27b-remix", category="Coding")
        data["models"] = [general, remix, dict(data["models"][2], name="Qwen/coder-14b-instruct")]
        text = json.dumps(data)
        self.assertEqual([(p["name"], p["coding"]) for p in fit.parse_picks(text, free_gb=20, field="coding")],
                         [("Qwen/coder-14b-instruct", True), ("Qwen/all-round-27b", False),
                          ("someone/all-round-27b-remix", True)])
        # on the other tabs llmfit's own order stands
        self.assertEqual([p["name"] for p in fit.parse_picks(text, free_gb=20, field="browser")],
                         ["Qwen/all-round-27b", "Qwen/coder-14b-instruct", "someone/all-round-27b-remix"])

    def test_a_pick_says_whether_it_reads_pictures(self):
        data = json.loads(sample())
        data["models"][0]["capability_ids"] = ["vision", "tool_use"]
        a, b = fit.parse_picks(json.dumps(data), free_gb=20)
        self.assertEqual((a["pictures"], b["pictures"]), (True, False))

    def test_a_missing_field_is_a_plain_error(self):
        data = json.loads(sample())
        del data["models"][0]["memory_required_gb"]
        with self.assertRaisesRegex(ValueError, "llmfit's output changed: no memory_required_gb"):
            fit.parse_picks(json.dumps(data), free_gb=20)

    def test_a_pick_with_no_memory_need_is_a_plain_error(self):
        data = json.loads(sample())
        data["models"][0]["memory_required_gb"] = None
        with self.assertRaisesRegex(ValueError, "no name or no memory need"):
            fit.parse_picks(json.dumps(data), free_gb=20)

    def test_an_answer_that_is_not_json_is_a_sentence_not_a_parser_message(self):
        with self.assertRaisesRegex(ValueError, "^llmfit gave an answer TraceHarness could not read.$"):
            fit.parse_picks("Segmentation fault", free_gb=20)

    def test_an_error_from_the_machine_is_kept(self):
        with self.assertRaisesRegex(ValueError, "Could not download llmfit"):
            fit.parse_picks(json.dumps({"error": "Could not download llmfit: no route"}), free_gb=20)


@unittest.skipIf(TARGET is None, "no llmfit build for this computer")
class InstallTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.release = tempfile.mkdtemp()
        self.bin = tempfile.mkdtemp()
        name = f"llmfit-v{fit.LLMFIT['version']}-{TARGET}.tar.gz"
        body = stand_in().encode()
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as t:
            info = tarfile.TarInfo(f"llmfit-v{fit.LLMFIT['version']}-{TARGET}/llmfit")
            info.size, info.mode = len(body), 0o700
            t.addfile(info, io.BytesIO(body))
        self.tar = buf.getvalue()
        with open(os.path.join(self.release, name), "wb") as f:
            f.write(self.tar)

    def run_script(self, shas: dict) -> dict:
        env = {**os.environ, "HOME": self.home, "PATH": self.bin + os.pathsep + "/usr/bin:/bin"}
        out = subprocess.run([sys.executable, "-c", fit.FIT_SCRIPT, fit.LLMFIT["version"], "file://" + self.release,
                              json.dumps(shas), "--json", "recommend"], env=env, capture_output=True, text=True,
                             timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout.strip().splitlines()[-1])

    def tool(self) -> str:
        return os.path.join(os.path.realpath(self.home), ".traceharness-remote", "tools",
                            f"llmfit-v{fit.LLMFIT['version']}", "llmfit")

    def test_it_installs_the_checked_release_and_runs_it(self):
        out = self.run_script({TARGET: hashlib.sha256(self.tar).hexdigest()})
        # llmfit lists thousands; only the ones with an Ollama name or a GGUF file travel back
        self.assertEqual([m["name"] for m in out["models"]], ["acme/coder-7b-instruct", "acme/coder-14b-instruct"])
        self.assertTrue(os.access(self.tool(), os.X_OK))
        self.assertEqual(os.stat(os.path.dirname(self.tool())).st_mode & 0o777, 0o700)

    def test_a_wrong_hash_is_refused_and_nothing_is_kept(self):
        out = self.run_script({TARGET: "0" * 64})
        self.assertIn("did not match its known checksum", out["error"])
        self.assertFalse(os.path.exists(self.tool()))

    def test_the_same_version_on_path_is_used(self):
        with open(os.path.join(self.bin, "llmfit"), "w") as f:
            f.write(stand_in())
        os.chmod(os.path.join(self.bin, "llmfit"), 0o700)
        out = self.run_script({TARGET: "0" * 64})       # a download would fail the hash
        self.assertEqual(len(out["models"]), 2)
        self.assertFalse(os.path.exists(self.tool()))


class PicksTest(unittest.TestCase):
    def test_llmfit_gets_the_field_filter_and_the_memory_of_gpu_plus_your_jobs(self):
        seen = {}

        def fake_run(cmd, **kw):
            seen["cmd"] = cmd
            return subprocess.CompletedProcess(cmd, 0, json.dumps(json.loads(sample())), "")
        with mock.patch.object(fit.subprocess, "run", fake_run):
            r = fit.picks("here", "coding", free_gb=12, mine_gb=8)
        self.assertEqual([p["now"] for p in r["picks"]], [True, False])
        args = seen["cmd"][seen["cmd"].index("recommend"):]
        for flag in ("--capability", "tool_use", "--force-runtime", "llamacpp",
                     "--max-context", "32768", "--memory", "20480M"):
            self.assertIn(flag, args)

    def test_llmfit_is_asked_for_every_model_that_fits_not_its_first_few_hundred(self):
        # the makers' own models can rank below hundreds of remixes of them: a short list cuts them off
        n = fit.COMMON[fit.COMMON.index("-n") + 1]
        self.assertGreaterEqual(int(n), 100000)

    def test_coding_takes_any_model_that_calls_tools_not_only_the_ones_filed_under_coding(self):
        self.assertEqual(fit.FIELDS["coding"], ["--capability", "tool_use"])
        self.assertNotIn("--use-case", fit.FIELDS["coding"])

    def test_browser_use_asks_for_vision_and_tools(self):
        self.assertEqual(fit.FIELDS["browser"], ["--capability", "vision,tool_use"])
        self.assertEqual(fit.FIELDS["computer"], fit.FIELDS["browser"])

    def test_no_room_at_all_does_not_run_llmfit(self):
        with mock.patch.object(fit.subprocess, "run") as run:
            r = fit.picks("here", "coding", free_gb=0.2, mine_gb=0)
        run.assert_not_called()
        self.assertEqual(r["picks"], [])


class RouteTest(unittest.TestCase):
    def setUp(self):
        from fastapi.testclient import TestClient
        from traceharness.backend import app as A
        from traceharness.remote import api
        self.client = TestClient(A.app)
        p = mock.patch.object(api, "_hosts", return_value={"aliases": ["rocco"], "patterns": []})
        p.start()
        self.addCleanup(p.stop)

    def test_an_unknown_field_is_refused(self):
        r = self.client.post("/api/remote/machine/picks", json={"host": "rocco", "field": "gaming", "free_gb": 10},
                             headers={"Origin": "http://testserver"})
        self.assertEqual(r.status_code, 400)

    def test_the_route_passes_the_field_and_memory(self):
        with mock.patch.object(fit, "picks", return_value={"picks": [], "free_gb": 10}) as p:
            r = self.client.post("/api/remote/machine/picks", json={"host": "rocco", "field": "coding", "free_gb": 10,
                                                                    "mine_gb": 2}, headers={"Origin": "http://testserver"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(p.call_args.args[:2], ("rocco", "coding"))
        self.assertEqual((p.call_args.kwargs["free_gb"], p.call_args.kwargs["mine_gb"]), (10, 2))


if __name__ == "__main__":
    unittest.main()
