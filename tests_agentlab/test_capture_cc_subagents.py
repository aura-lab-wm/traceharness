"""A Claude Code subagent transcript is linked to its parent session, not counted as a peer run.

Claude Code writes a Task subagent's conversation to <session>/subagents/agent-<id>.jsonl, every row
marked isSidechain and carrying the parent's sessionId. It used to become a run of its own in
index.jsonl, so one session counted as two runs. Qwen and Cursor child transcripts are kept out of
the index (their globs skip them); a Claude Code child is now kept out the same way, while its run
folder stays and identity.json links it to the parent's runs, both ways.
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.capture import backfill, identity, sniffer   # noqa: E402

CLOSED = identity.parse_ts("2026-09-02T00:00:00Z")
USAGE = {"input_tokens": 10, "output_tokens": 20, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0}


def session(path, sid, turns, prefix="", side=False, agent=""):
    """`turns` user/assistant pairs; a child has every row isSidechain with its agentId."""
    base = {"isSidechain": side, "sessionId": sid, "cwd": "/work/syn", "version": "2.1.3",
            "gitBranch": "main", "entrypoint": "cli"}
    if agent:
        base["agentId"] = agent
    rows, prev = [], None
    for i in range(turns):
        u, a = f"{prefix}u-{i}", f"{prefix}a-{i}"
        rows.append(dict(base, type="user", uuid=u, parentUuid=prev, timestamp=f"2026-09-01T10:0{i}:00.000Z",
                         message={"role": "user", "content": f"step {i}"}))
        rows.append(dict(base, type="assistant", uuid=a, parentUuid=u, requestId=f"{prefix}req-{i}",
                         timestamp=f"2026-09-01T10:0{i}:01.000Z",
                         message={"id": f"{prefix}m-{i}", "role": "assistant", "model": "claude-opus-5",
                                  "stop_reason": "end_turn", "usage": USAGE,
                                  "content": [{"type": "text", "text": f"done {i}"}]}))
        prev = a
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(json.dumps(r) for r in rows) + "\n")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="hl-ccsub-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.runs = os.path.join(self.tmp, "runs")
        self.projects = os.path.join(self.tmp, "projects")
        session(os.path.join(self.projects, "-w", "sess-parent.jsonl"), "sess-parent", 3)
        session(os.path.join(self.projects, "-w", "sess-parent", "subagents", "agent-abc123.jsonl"),
                "sess-parent", 2, prefix="c-", side=True, agent="abc123")

    def rows(self):
        with open(os.path.join(self.runs, "captured", "index.jsonl"), encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def relations(self):
        with open(os.path.join(self.runs, "captured", "identity.json"), encoding="utf-8") as f:
            return json.load(f)["relations"]


class TestTheChildIsNotAPeer(Base):
    def test_one_session_is_one_run_in_the_index_and_the_report(self):
        rep = backfill.run([self.projects], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual(len(self.rows()), 1)
        self.assertEqual((rep["runs"], rep["subagent_runs"], rep["input_tokens"]), (1, 1, 30))

    def test_the_child_is_kept_and_linked_both_ways(self):
        backfill.run([self.projects], self.runs, gap_s=1800, now=CLOSED)
        (parent,) = [r["run_id"] for r in self.rows()]
        rel = self.relations()
        (child,) = [rid for rid, v in rel.items() if v.get("parent_session_id")]
        self.assertTrue(os.path.isdir(os.path.join(self.runs, "captured", child)))
        self.assertEqual(rel[child]["parent_session_id"], "sess-parent")
        self.assertEqual(rel[child]["parent_runs"], [parent])
        self.assertEqual(rel[parent]["subagents"], [child])

    def test_a_child_indexed_by_an_earlier_version_leaves_the_index(self):
        backfill.run([self.projects], self.runs, gap_s=1800, now=CLOSED)
        child = next(rid for rid, v in self.relations().items() if v.get("parent_session_id"))
        with open(os.path.join(self.runs, "captured", "index.jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps({"run_id": child, "steps": 2}) + "\n")
        backfill.run([self.projects], self.runs, gap_s=1800, now=CLOSED)
        self.assertNotIn(child, [r["run_id"] for r in self.rows()])

    def test_the_watcher_totals_count_the_session_once(self):
        backfill.run([self.projects], self.runs, gap_s=1800, now=CLOSED)
        t = sniffer._corpus_totals(self.runs, {})
        self.assertEqual((t["runs_indexed"], t["input_tokens"]), (1, 30))

    def test_seeding_adopts_the_child_source(self):
        for dp, _, fn in os.walk(self.projects):
            for name in fn:
                p = os.path.join(dp, name)
                st = os.stat(p)
                os.utime(p, ns=(st.st_mtime_ns - 3600 * 10 ** 9,) * 2)
        backfill.run([self.projects], self.runs, gap_s=1800, now=CLOSED)
        rep = sniffer.seed([self.projects], self.runs, gap_s=1800, now=CLOSED)
        self.assertEqual((rep["seeded"], rep["unrecorded"]), (2, 0))


if __name__ == "__main__":
    unittest.main()
