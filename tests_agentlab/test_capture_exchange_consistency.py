"""Import cross-checks an archive's summaries, ledgers, index rows and run list.

The SHA-256 in the manifest catches damage, not an edit: whoever changes a summary can recompute its
hash. A capture summary is derived from its ledger (steps are its chat spans, tokens and cost their
sums), and an index row copies the summary, so an archive whose three disagree has been edited and is
refused before anything is written. A run rebuilt consistently in all three cannot be told from a
real one by these checks.
"""
import hashlib
import json
import os
import sys
import unittest
import zipfile

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)
sys.path.insert(0, os.path.join(LAB, "tests_agentlab"))

from test_capture_exchange import Base                # noqa: E402
from traceharness.capture import exchange               # noqa: E402


class Consistency(Base):
    def setUp(self):
        super().setUp()
        self.export()
        self.cc = next(r for r in self.run_ids if r.startswith("imp-claude-code"))

    def edited(self, edit):
        """Let `edit(members, manifest)` change the archive, then re-sign every member."""
        with zipfile.ZipFile(self.out) as z:
            members = {i.filename: z.read(i.filename) for i in z.infolist()}
        manifest = json.loads(members.pop("manifest.json"))
        edit(members, manifest)
        manifest["files"] = [{"path": p, "sha256": hashlib.sha256(d).hexdigest(), "size": len(d)}
                             for p, d in sorted(members.items())]
        path = os.path.join(self.tmp, "edited.zip")
        with zipfile.ZipFile(path, "w") as z:
            z.writestr("manifest.json", json.dumps(manifest))
            for p, d in sorted(members.items()):
                z.writestr(p, d)
        return path

    def summary_edit(self, **fields):
        def edit(m, _):
            key = f"runs/{self.cc}/summary.json"
            m[key] = json.dumps(dict(json.loads(m[key]), **fields)).encode()
        return self.edited(edit)

    def test_an_honest_archive_of_every_source_imports(self):
        rep = exchange.import_archive(self.dst_runs, self.out)
        self.assertEqual(sorted(rep["imported"]), self.run_ids)

    def test_summary_steps_edited(self):
        self.assertRefused(self.summary_edit(steps=999), "steps")

    def test_summary_tokens_edited(self):
        self.assertRefused(self.summary_edit(input_tokens=1), "input_tokens")
        self.assertRefused(self.summary_edit(output_tokens=1), "output_tokens")

    def test_summary_cost_edited(self):
        self.assertRefused(self.summary_edit(cost_usd=0.0), "cost_usd")

    def test_index_row_edited(self):
        def edit(m, _):
            rows = [json.loads(x) for x in m["index.jsonl"].splitlines() if x.strip()]
            rows = [dict(r, steps=999) if r["run_id"] == self.cc else r for r in rows]
            m["index.jsonl"] = ("\n".join(json.dumps(r) for r in rows) + "\n").encode()
        self.assertRefused(self.edited(edit), "index.jsonl")

    def test_a_chat_span_removed_from_the_ledger(self):
        def edit(m, _):
            key = f"runs/{self.cc}/ledger.jsonl"
            lines = m[key].splitlines(keepends=True)
            i = next(i for i, x in enumerate(lines) if json.loads(x).get("span") == "chat")
            m[key] = b"".join(lines[:i] + lines[i + 1:])
        self.assertRefused(self.edited(edit), "steps")

    def test_a_run_the_manifest_does_not_list(self):
        def edit(_, manifest):
            manifest["runs"] = [r for r in manifest["runs"] if r["run_id"] != self.cc]
        self.assertRefused(self.edited(edit), "manifest")

    def test_a_listed_run_the_archive_lacks(self):
        def edit(_, manifest):
            manifest["runs"].append({"run_id": "imp-claude-code-000000000000", "source": "claude_code"})
        self.assertRefused(self.edited(edit), "manifest")


if __name__ == "__main__":
    unittest.main()
