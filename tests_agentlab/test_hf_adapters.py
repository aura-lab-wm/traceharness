"""catalog.hf_adapters: one adapter per format cluster, against trimmed public rows and synthetic rows in the same
shapes (fixtures/hf/clusters). Each run keeps every step of its source; what a source does not record is unknown."""
import gzip
import json
import os
import shutil
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.catalog import hf_adapters as A                      # noqa: E402

FIX = os.path.join(LAB, "tests_agentlab", "fixtures", "hf", "clusters")
CC_SESSION = os.path.join(LAB, "tests_agentlab", "fixtures", "importers", "claude_code_session.jsonl")
TINY_EVAL = os.path.join(LAB, "tests_agentlab", "fixtures", "importers", "tiny_swe.eval")


def rows(name):
    with open(os.path.join(FIX, name), encoding="utf-8") as f:
        return json.load(f)["rows"]


def msgs_of(v):
    return json.loads(v) if isinstance(v, str) else v


class Case(unittest.TestCase):
    def setUp(self):
        self.out = tempfile.mkdtemp(prefix="th-hfa-")
        self.addCleanup(shutil.rmtree, self.out, True)

    def write(self, sess, adapter):
        summary, why = A.write_run(sess, adapter, self.out)
        self.assertIsNone(why)
        with open(os.path.join(self.out, summary.run_id, "ledger.jsonl"), encoding="utf-8") as f:
            spans = [json.loads(x) for x in f]
        return summary, spans

    def row_run(self, row, want_adapter, ref="0", dataset="acme/data"):
        adapter = A.choose_rows(list(row), row)
        self.assertIs(adapter, want_adapter)
        sess = adapter.session(row, ref, dataset)
        return sess, self.write(sess, adapter)


def oa_steps(msgs):
    """Steps a faithful import of OpenAI-style messages writes: one per call, one per reply that called no tool and
    is not followed by a call of the next reply."""
    steps, pending = 0, False
    for m in msgs:
        if m["role"] != "assistant":
            if m["role"] == "user" and pending:
                steps, pending = steps + 1, False
            continue
        calls = msgs_of(m.get("tool_calls")) or ([1] if m.get("function_call") else [])
        if calls:
            steps, pending = steps + len(calls), False
        elif (m.get("content") or "").strip() or (m.get("reasoning_content") or "").strip():
            pending = True
    return steps + pending


class Messages(Case):
    def test_open_swe_parallel_calls_one_step_each_results_in_order_model_from_metadata(self):
        row = rows("f1_open_swe.json")[0]
        sess, (summ, spans) = self.row_run(row, A.messages)
        msgs = row["messages"]
        n_calls = sum(len(msgs_of(m["tool_calls"]) or []) for m in msgs if m["role"] == "assistant")
        self.assertGreater(max(len(msgs_of(m["tool_calls"]) or []) for m in msgs if m["role"] == "assistant"), 1)
        self.assertEqual(summ.steps, oa_steps(msgs))
        self.assertEqual(summ.tool_calls, n_calls)
        tools = [s for s in spans if s["span"] == "execute_tool"]
        results = [m["content"] for m in msgs if m["role"] == "tool"]
        self.assertEqual([s["result_preview"] for s in tools], [r[:400] for r in results])
        self.assertEqual(summ.model, row["metadata"]["teacher_model"]["name"])
        self.assertIs(summ.hidden_pass, True)
        self.assertIsNone(summ.input_tokens)
        self.assertIsNone(summ.cost_usd)
        self.assertIn(row["trajectory_id"], sess.session_id)
        self.assertTrue(any(e.kind == "reasoning" for e in sess.events))

    def test_toucan_legacy_function_call_and_function_role(self):
        row = rows("f1_toucan.json")[0]
        sess, (summ, spans) = self.row_run(row, A.messages)
        msgs = json.loads(row["messages"])
        n_fc = sum(1 for m in msgs if m.get("function_call"))
        self.assertEqual(summ.tool_calls, n_fc)
        self.assertEqual(summ.steps, oa_steps(msgs))
        self.assertEqual([s["native_tool"] for s in spans if s["span"] == "execute_tool"],
                         [msgs_of(m["function_call"])["name"] for m in msgs if m.get("function_call")])
        self.assertIn(row["uuid"], sess.session_id)
        self.assertIsNone(summ.hidden_pass)

    def test_parallel_calls_answered_out_of_order_are_matched_by_id(self):
        row = rows("f1_synthetic.json")[0]
        sess, (summ, spans) = self.row_run(row, A.messages)
        tools = [s for s in spans if s["span"] == "execute_tool"]
        self.assertEqual([(s["native_tool"], s["result_preview"]) for s in tools][:3],
                         [("exec", "total 8\nbrief.md\nstyle.md"), ("read", "a homepage with a bio and a list of papers"),
                          ("read", "two columns, serif headings")])
        self.assertEqual(summ.steps, 5)                # 3 parallel calls + 1 call + the final reply

    def test_a_fractional_score_is_kept_and_the_outcome_stays_unknown(self):
        sess, (summ, spans) = self.row_run(rows("f1_synthetic.json")[0], A.messages)
        self.assertIsNone(summ.hidden_pass)
        self.assertEqual(sess.run_extra["score"], 0.8286)
        start = spans[0]
        self.assertEqual(start["import_extra"]["score"], 0.8286)

    def test_try_id_is_the_repeat_index_and_metadata_usage_the_run_total(self):
        sess, (summ, spans) = self.row_run(rows("f1_synthetic.json")[0], A.messages)
        self.assertEqual(summ.repeat_index, 3)
        self.assertEqual((summ.input_tokens, summ.output_tokens, summ.cache_read_tokens), (24, 12471, 338391))
        self.assertIsNone(summ.cost_usd)
        self.assertTrue(all(s["gen_ai.usage.input_tokens"] is None for s in spans if s["span"] == "chat"))
        self.assertEqual(summ.harness_id, "openclaw")
        self.assertEqual(summ.model, "model-a")

    def test_uuid_id_string_tool_calls_and_reasoning_only_turns(self):
        row = rows("f1_synthetic.json")[1]
        sess, (summ, _) = self.row_run(row, A.messages)
        self.assertIn(row["uuid"], sess.session_id)
        self.assertEqual(summ.steps, 3)
        self.assertEqual(summ.tool_calls, 2)
        self.assertEqual(summ.edits, 1)
        self.assertEqual(summ.model, "unknown")       # the row names no model

    def test_session_id_with_model_and_usage_nested_in_metadata(self):
        row = rows("f1_synthetic.json")[2]
        sess, (summ, spans) = self.row_run(row, A.messages)
        self.assertIn(row["session_id"], sess.session_id)
        self.assertEqual(summ.model, "model-b")
        self.assertEqual((summ.input_tokens, summ.output_tokens), (8785, 3077))
        self.assertEqual(spans[0]["import_extra"]["model_provider"], "provider-x")
        self.assertEqual(summ.harness_id, "claude-code")

    def test_a_text_reply_then_a_user_turn_keeps_both_in_order(self):
        msgs = [{"role": "user", "content": "task"}, {"role": "assistant", "content": "thinking"},
                {"role": "user", "content": "carry on"},
                {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "function": {"name": "bash", "arguments": "{}"}},
                                                                    {"id": "c2", "function": {"name": "bash", "arguments": "{}"}}]},
                {"role": "tool", "tool_call_id": "c1", "content": "one"}, {"role": "tool", "tool_call_id": "c2", "content": "two"}]
        sess, (summ, _) = self.row_run({"instance_id": "a__b-1", "messages": msgs}, A.messages)
        self.assertEqual(summ.steps, 3)
        with open(os.path.join(self.out, summ.run_id, "messages.json"), encoding="utf-8") as f:
            roles = [(m["role"], m.get("content")) for m in json.load(f)]
        self.assertEqual(roles[:3], [("user", "task"), ("assistant", "thinking"), ("user", "carry on")])


class Terminus(Case):
    def test_each_reply_is_one_shell_call_and_the_terminal_output_its_result(self):
        row = rows("f2_terminus.json")[0]
        sess, (summ, spans) = self.row_run(row, A.terminus)
        replies = [m for m in row["conversations"] if m["role"] == "assistant"]
        self.assertEqual(summ.steps, len(replies))
        calls = [s for s in spans if s["span"] == "execute_tool"]
        self.assertGreaterEqual(len(calls), 1)
        self.assertTrue(all(s["gen_ai.tool.name"] == "bash" for s in calls))
        self.assertTrue(calls[0]["result_preview"].startswith("New Terminal Output"))
        self.assertEqual(summ.task_id, row["task"].replace("_", "-"))
        self.assertEqual(summ.model, row["model"])
        self.assertEqual(spans[0]["import_extra"]["trial_name"], row["trial_name"])
        self.assertTrue(any(e.kind == "reasoning" for e in sess.events))
        self.assertIsNone(summ.hidden_pass)
        self.assertIsNone(summ.input_tokens)

    def test_a_reply_without_json_is_a_text_turn_and_the_next_user_turn_is_not_an_observation(self):
        conv = [{"role": "user", "content": "task"}, {"role": "assistant", "content": "<think>x</think>no json here"},
                {"role": "user", "content": "Previous response had parsing errors"},
                {"role": "assistant", "content": json.dumps({"analysis": "a", "plan": "p", "commands": [{"keystrokes": "ls\n", "duration": 0.1}]})},
                {"role": "user", "content": "New Terminal Output:\nfile"}]
        sess, (summ, spans) = self.row_run({"conversations": conv, "agent": "terminus-2", "task": "t1"}, A.terminus)
        self.assertEqual(summ.steps, 2)
        kinds = [e.kind for e in sess.events]
        self.assertEqual(kinds, ["user", "reasoning", "assistant", "turn_end", "user", "assistant", "tool_call", "tool_result"])


class ShareGPT(Case):
    def test_hermes_parallel_tool_call_blocks_without_results_are_requests_only(self):
        for row in rows("f4_hermes.json"):
            with self.subTest(id=row["id"]):
                sess, (summ, spans) = self.row_run(row, A.sharegpt)
                n = sum(m["value"].count("<tool_call>") for m in row["conversations"] if m["from"] == "gpt")
                self.assertEqual(summ.steps, n)
                self.assertIsNone(summ.tool_calls)        # never executed: unknown, not "n calls ran"
                self.assertEqual([s["span"] for s in spans].count("execute_tool"), 0)

    def test_one_tool_turn_answering_parallel_calls_is_split_and_matched_by_name(self):
        row = rows("f4_hermes_multiturn.json")[0]
        sess, (summ, spans) = self.row_run(row, A.sharegpt)
        calls = [json.loads(b) for m in row["conversations"] if m["from"] == "gpt"
                 for b in A._base._TOOL_CALL.findall(m["value"])]
        self.assertGreater(len(calls), 1)
        self.assertEqual(summ.steps, len(calls) + 1)             # one step per call, then the answer
        self.assertEqual(summ.tool_calls, len(calls))
        tools = [s for s in spans if s["span"] == "execute_tool"]
        for call, span in zip(calls, tools):
            self.assertEqual(span["native_tool"], call["name"])
            self.assertIn(f'"name": "{call["name"]}"', span["result_preview"])

    def test_responses_out_of_call_order_go_to_the_call_they_name(self):
        conv = [{"from": "human", "value": "two things"},
                {"from": "gpt", "value": '<tool_call>\n{"name": "a", "arguments": {}}\n</tool_call>\n'
                                         '<tool_call>\n{"name": "b", "arguments": {}}\n</tool_call>'},
                {"from": "tool", "value": '<tool_response>\n{"name": "b", "content": "bee"}\n</tool_response>\n'
                                          '<tool_response>\n{"name": "a", "content": "ay"}\n</tool_response>'},
                {"from": "gpt", "value": "done"}]
        sess, (summ, spans) = self.row_run({"id": "x", "conversations": conv}, A.sharegpt)
        got = [(s["native_tool"], "bee" in s["result_preview"]) for s in spans if s["span"] == "execute_tool"]
        self.assertEqual(got, [("a", False), ("b", True)])

    def test_a_call_written_as_a_python_literal_after_an_escaped_newline_is_read(self):
        # seen in hermes func-calling.json: '\\n{"arguments": {"queries": ['...']}, "name": ...}\\n' inside the block
        block = '<tool_call>\\n{"arguments": {"queries": [\'say "hi"\', "two"]}, "name": "Extract"}\\n</tool_call>'
        conv = [{"from": "human", "value": "q"}, {"from": "gpt", "value": block}]
        sess, (summ, spans) = self.row_run({"id": "x", "conversations": conv}, A.sharegpt)
        call = next(e for e in sess.events if e.kind == "tool_call")
        self.assertEqual((call.name, call.args), ("Extract", {"queries": ['say "hi"', "two"]}))

    def test_a_call_naming_its_tool_inside_its_arguments_is_refused_with_that_reason(self):
        block = '<tool_call>\n{"arguments": {"q": 1, "name": "Extract"}}\n</tool_call>'
        with self.assertRaisesRegex(ValueError, "inside its arguments"):
            A.sharegpt.session({"id": "x", "conversations": [{"from": "human", "value": "q"}, {"from": "gpt", "value": block}]}, "0", "a/b")

    def test_litecoder_terminus_replies_inside_sharegpt(self):
        row = rows("f4_litecoder.json")[0]
        sess, (summ, spans) = self.row_run(row, A.sharegpt)
        gpt = [m for m in row["conversations"] if m["from"] == "gpt"]
        self.assertEqual(summ.steps, len(gpt))
        self.assertEqual(summ.tool_calls, len([s for s in spans if s["span"] == "execute_tool"]))
        self.assertGreater(summ.tool_calls, 0)


class SweAgent(Case):
    def test_tokens_and_cost_are_unknown_and_steps_match_the_ai_turns(self):
        row = rows("f5_nebius.json")[0]
        sess, (summ, spans) = self.row_run(row, A.swe_agent)
        self.assertEqual(summ.steps, sum(1 for t in row["trajectory"] if t["role"] == "ai"))
        self.assertIsNone(summ.input_tokens)
        self.assertIsNone(summ.output_tokens)
        self.assertIsNone(summ.cost_usd)
        self.assertEqual(summ.provider, "import:huggingface")
        self.assertIs(summ.hidden_pass, False)
        self.assertEqual(summ.model, row["model_name"])
        self.assertEqual(summ.repeat_index, 0)
        end = spans[-1]
        self.assertIn("input_tokens", end["unmeasured"])
        self.assertIsNone(end["cost_usd"])

    def test_a_run_index_column_is_the_repeat_index(self):
        row = dict(rows("f5_nebius.json")[0], run_index=4)
        sess, (summ, _) = self.row_run(row, A.swe_agent)
        self.assertEqual(summ.repeat_index, 4)


# ------------------------------------------------------------------ file clusters
def step(i, src, **kw):
    return {"step_id": i, "timestamp": f"2026-01-01T00:00:{i:02d}Z", "source": src, **kw}


def atif(steps, final=None):
    return {"schema_version": "ATIF-v1.2", "session_id": "sess-1",
            "agent": {"name": "claude-code", "version": "2.1.0", "model_name": "model-c"},
            "steps": steps, "final_metrics": final or {}}


ATIF_STEPS = [
    step(1, "user", message="Count the documents."),
    step(2, "agent", message="", reasoning_content="List them first.",
         metrics={"prompt_tokens": 100, "completion_tokens": 10, "cached_tokens": 50,
                  "extra": {"cache_read_input_tokens": 50, "cache_creation_input_tokens": 5}}),
    step(3, "agent", message="Listing.", tool_calls=[{"tool_call_id": "t1", "function_name": "Glob", "arguments": {"pattern": "*"}}],
         observation={"results": [{"source_call_id": "t1", "content": "a.txt\nb.txt"}]}),
    step(4, "agent", message="", tool_calls=[{"tool_call_id": "t2", "function_name": "Read", "arguments": {"file_path": "a.txt"}},
                                             {"tool_call_id": "t3", "function_name": "Read", "arguments": {"file_path": "b.txt"}}],
         metrics={"prompt_tokens": 200, "completion_tokens": 20},
         observation={"results": [{"source_call_id": "t3", "content": "bee"}, {"source_call_id": "t2", "content": "ay"}]}),
    step(5, "agent", message="There are 2 documents.", metrics={"prompt_tokens": 300, "completion_tokens": 7}),
]


class Atif(Case):
    def harbor(self, reward=1.0, final=None):
        trial = os.path.join(self.out, "src", "jobs", "job-1", "count-docs__AbC123")
        os.makedirs(os.path.join(trial, "agent"))
        with open(os.path.join(trial, "agent", "trajectory.json"), "w") as f:
            json.dump(atif(ATIF_STEPS, final), f)
        with open(os.path.join(trial, "result.json"), "w") as f:
            json.dump({"task_name": "count-docs", "trial_name": "count-docs__AbC123", "verifier_result": {"rewards": {"reward": reward}},
                       "exception_info": None, "started_at": "2026-01-01T00:00:00Z", "finished_at": "2026-01-01T00:01:40Z",
                       "agent_result": {"n_input_tokens": 600, "n_output_tokens": 37, "cost_usd": None}}, f)
        return os.path.join(trial, "agent", "trajectory.json")

    def test_a_harbor_trial_keeps_steps_tokens_reward_task_and_wall_time(self):
        path = self.harbor()
        rel = [os.path.relpath(os.path.join(d, f), os.path.join(self.out, "src")) for d, _, fs in os.walk(os.path.join(self.out, "src")) for f in fs]
        self.assertIs(A.choose_files(rel), A.atif)
        sess, = A.atif.sessions(path, "acme/harbor", "jobs/job-1/count-docs__AbC123/agent/trajectory.json")
        summ, spans = self.write(sess, A.atif)
        self.assertEqual(summ.steps, 4)                     # 3 calls + the final reply; reasoning and text fold into the next call
        self.assertEqual(summ.tool_calls, 3)
        self.assertEqual((summ.input_tokens, summ.output_tokens), (600, 37))
        self.assertIs(summ.hidden_pass, True)
        self.assertEqual(summ.task_id, "count-docs")
        self.assertEqual(summ.wall_ms, 100_000)
        self.assertIsNone(summ.cost_usd)
        self.assertEqual(summ.started_at, "2026-01-01T00:00:01Z")
        tools = [(s["native_tool"], s["result_preview"]) for s in spans if s["span"] == "execute_tool"]
        self.assertEqual(tools, [("Glob", "a.txt\nb.txt"), ("Read", "ay"), ("Read", "bee")])

    def test_a_fractional_reward_is_kept_and_the_pass_is_unknown(self):
        sess, = A.atif.sessions(self.harbor(reward=0.27), "acme/harbor", "t")
        summ, spans = self.write(sess, A.atif)
        self.assertIsNone(summ.hidden_pass)
        self.assertEqual(spans[0]["import_extra"]["reward"], 0.27)

    def test_a_gzipped_export_with_evaluation_json_and_totals_only(self):
        d = os.path.join(self.out, "src2", "trials", "trial-1")
        os.makedirs(d)
        steps = [{k: v for k, v in s.items() if k != "metrics"} for s in ATIF_STEPS]
        with gzip.open(os.path.join(d, "trajectory.json.gz"), "wt") as f:
            json.dump(atif(steps, {"total_prompt_tokens": 900, "total_completion_tokens": 40, "total_cost_usd": 0.5}), f)
        with open(os.path.join(d, "evaluation.json"), "w") as f:
            json.dump({"reward": {"reward": 0.0}, "score": 0.0}, f)
        sess, = A.atif.sessions(os.path.join(d, "trajectory.json.gz"), "acme/export", "trials/trial-1/trajectory.json.gz")
        summ, spans = self.write(sess, A.atif)
        self.assertEqual((summ.input_tokens, summ.output_tokens, summ.cost_usd), (900, 40, 0.5))
        self.assertIs(summ.hidden_pass, False)
        self.assertTrue(all(s["gen_ai.usage.input_tokens"] is None for s in spans if s["span"] == "chat"))

    def test_a_file_that_is_not_atif_is_refused(self):
        p = os.path.join(self.out, "trajectory.json")
        with open(p, "w") as f:
            json.dump({"steps": []}, f)
        with self.assertRaisesRegex(ValueError, "not an ATIF"):
            list(A.atif.sessions(p, "a/b", "x"))


class ClaudeCodeTrial(Case):
    def test_the_sidecar_gives_the_task_id_and_the_verdict(self):
        d = os.path.join(self.out, "src", "runs", "cc", "task-1")
        os.makedirs(d)
        shutil.copy(CC_SESSION, os.path.join(d, "transcript.jsonl"))
        with open(os.path.join(d, "result.json"), "w") as f:
            json.dump({"task_id": "astropy__astropy-13398", "resolved": False, "cost_usd": 0.0, "steps": 23}, f)
        self.assertIs(A.choose_files(["runs/cc/task-1/transcript.jsonl", "runs/cc/task-1/result.json"]), A.cc_trial)
        sess, = A.cc_trial.sessions(os.path.join(d, "transcript.jsonl"), "acme/cc", "runs/cc/task-1/transcript.jsonl")
        summ, spans = self.write(sess, A.cc_trial)
        self.assertEqual(summ.task_id, "astropy__astropy-13398")
        self.assertIs(summ.hidden_pass, False)
        self.assertIsNone(summ.cost_usd)                    # a sidecar 0.0 is not a price
        self.assertIsNotNone(summ.input_tokens)             # the transcript records usage per message
        self.assertEqual(spans[0]["import_extra"]["steps"], 23)


class ExecEvents(Case):
    def test_commands_results_turn_usage_and_the_overall_verdict(self):
        fx = rows("f7_sweeper.json")[0]
        d = os.path.join(self.out, "src", "run-1")
        os.makedirs(d)
        with open(os.path.join(d, "trajectory.jsonl"), "w") as f:
            f.write("".join(json.dumps(e) + "\n" for e in fx["events"]))
        with open(os.path.join(d, "metadata.json"), "w") as f:
            json.dump(fx["metadata"], f)
        self.assertIs(A.choose_files(["run-1/trajectory.jsonl", "run-1/metadata.json"]), A.exec_events)
        sess, = A.exec_events.sessions(os.path.join(d, "trajectory.jsonl"), "acme/exec", "run-1/trajectory.jsonl")
        summ, spans = self.write(sess, A.exec_events)
        done = [e["item"] for e in fx["events"] if e["type"] == "item.completed" and e["item"]["type"] == "command_execution"]
        self.assertEqual(summ.tool_calls, len(done))
        usage = next(e["usage"] for e in fx["events"] if e["type"] == "turn.completed")
        self.assertEqual((summ.input_tokens, summ.output_tokens), (usage["input_tokens"], usage["output_tokens"]))
        self.assertIs(summ.hidden_pass, fx["metadata"]["overall"] == "pass")
        self.assertEqual(summ.task_id, fx["metadata"]["task_id"])
        failed = [s["status"] for s in spans if s["span"] == "execute_tool"]
        self.assertEqual(failed, ["ok" if i["exit_code"] == 0 else "error" for i in done])


class InspectEval(Case):
    def test_without_inspect_ai_the_refusal_says_what_to_install(self):
        if A.inspect_eval.available():
            self.skipTest("inspect_ai is installed here")
        self.assertIs(A.choose_files(["logs/run.eval"]), A.inspect_eval)
        with self.assertRaisesRegex(RuntimeError, "pip install inspect_ai"):
            list(A.inspect_eval.sessions(TINY_EVAL, "acme/inspect", "run.eval"))


class Registry(Case):
    def test_every_adapter_states_its_cluster_and_what_it_loses(self):
        clusters = sorted(m.CLUSTER for m in A.BY_NAME.values())
        self.assertEqual(clusters, ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8"])
        for m in A.BY_NAME.values():
            self.assertTrue(m.LOST and all(isinstance(x, str) and x for x in m.LOST), m.NAME)

    def test_an_unknown_table_is_no_adapter(self):
        self.assertIsNone(A.choose_rows(["text", "label"], {"text": "a", "label": 1}))
        self.assertIsNone(A.choose_files(["data/train.csv", "README.md"]))

    def test_the_old_column_choices_still_hold(self):
        with open(os.path.join(LAB, "tests_agentlab", "fixtures", "hf", "columns.json"), encoding="utf-8") as f:
            seen = json.load(f)
        want = {"nebius/SWE-agent-trajectories": "swe_agent", "nebius/SWE-rebench-openhands-trajectories": "messages",
                "SWE-bench/SWE-smith-trajectories": "messages"}
        for ds, name in want.items():
            self.assertEqual(A.choose_rows([c for c, _t in seen[ds]["columns"]]).NAME, name)

    def test_content_key_ignores_ids_and_sees_text(self):
        a = A.messages.session({"messages": [{"role": "user", "content": "t"}, {"role": "assistant", "content": "x"}], "id": "1"}, "0", "a/b")
        b = A.messages.session({"messages": [{"role": "user", "content": "t"}, {"role": "assistant", "content": "x"}], "id": "2"}, "9", "c/d")
        c = A.messages.session({"messages": [{"role": "user", "content": "t"}, {"role": "assistant", "content": "y"}], "id": "1"}, "0", "a/b")
        self.assertEqual(A.content_key(a.events), A.content_key(b.events))
        self.assertNotEqual(A.content_key(a.events), A.content_key(c.events))


if __name__ == "__main__":
    unittest.main()
