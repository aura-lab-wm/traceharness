"""Redaction must not rewrite ordinary ids that happen to contain "sk-", and must still catch every key.

"task-", "flask-", "disk-", "risk-" and "ask-" all end in "sk-". Matched blindly, the OpenAI pattern
turned a task id derived from "Fix the Flask app ..." into "syn-fix-the-fla[redacted:openai]", and two
different tasks into the same id once imported. A boundary before "sk-" is no fix: transcripts are
stored as JSON text, where a key after a newline reads "\\nsk-...", and the "n" is a letter. So a match
is kept only when it is preceded by a letter AND what follows "sk-" reads like a slug -- lowercase
words joined by hyphens -- which no mixed-case OpenAI or Anthropic key does.
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from traceharness.capture.redact import redact, redact_text  # noqa: E402

KEY_BODY = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_q-Rs"      # base62-ish, mixed case, as real keys are
SLUGS = ("syn-fix-the-flask-app-the-login--6f6e0aca",
         "task-fix-the-flask-app-the-login",
         "task-0123456789abcdefghij-xyz",
         "disk-usage-report-for-the-cluster-nodes",
         "risk-assessment-for-the-q3-release-train",
         "ask-the-user-before-deleting-anything-here",
         "task-anthropic-integration-plan-and-rollout",
         "ask-ant-colony-simulation-for-the-class")


class TestIdsSurvive(unittest.TestCase):
    def test_words_ending_in_sk_are_not_keys(self):
        for text in SLUGS:
            with self.subTest(text=text):
                self.assertEqual(redact_text(text), text)

    def test_a_task_id_in_a_summary_is_unchanged(self):
        row = {"task_id": "syn-fix-the-flask-app-the-login--6f6e0aca", "run_id": "imp-cc-1"}
        self.assertEqual(redact(row), row)

    def test_a_slug_inside_a_json_line_is_unchanged(self):
        line = json.dumps({"task_id": SLUGS[0], "text": "see task-fix-the-flask-app-the-login"})
        self.assertEqual(redact_text(line), line)


class TestKeysAreStillCaught(unittest.TestCase):
    def assertRedacted(self, text, kind="openai"):
        out = redact_text(text)
        self.assertNotIn(KEY_BODY, out, text)
        self.assertIn(f"[redacted:{kind}]", out, text)

    def test_plain_keys(self):
        for text in (f"sk-{KEY_BODY}", f"sk-proj-{KEY_BODY}", f"export KEY=sk-{KEY_BODY}",
                     f"Authorization: Bearer sk-{KEY_BODY}", f"(sk-{KEY_BODY})", f"line one\nsk-{KEY_BODY}"):
            with self.subTest(text=text):
                self.assertRedacted(text)

    def test_a_key_after_an_escaped_newline_tab_or_return(self):
        # two characters each, as they sit in a transcript stored as JSON text
        for esc in ("\\n", "\\t", "\\r"):
            for body in (f"sk-proj-{KEY_BODY}", f"sk-{KEY_BODY}"):
                with self.subTest(esc=esc, body=body[:8]):
                    self.assertRedacted(f"export done{esc}{body}")

    def test_a_key_in_a_json_encoded_line(self):
        for sep in ("\n", "\t", "\r"):
            line = json.dumps({"content": f"line one{sep}sk-proj-{KEY_BODY}"})
            self.assertIn("\\" + json.dumps(sep)[2] + "sk-proj-", line)    # the key follows a letter
            self.assertRedacted(line)

    def test_a_key_inside_a_quoted_json_value(self):
        self.assertRedacted(f'{{"key": "sk-{KEY_BODY}"}}')
        self.assertRedacted(f'{{"cmd": "curl -H \\"x: sk-proj-{KEY_BODY}\\""}}')

    def test_a_percent_encoded_prefix(self):
        self.assertRedacted(f"https://example.test/?key%3Dsk-{KEY_BODY}")
        self.assertRedacted(f"key%3dsk-proj-{KEY_BODY}")

    def test_keys_joined_by_an_underscore_or_a_hyphen(self):
        self.assertRedacted(f"api_key_sk-{KEY_BODY}")
        self.assertRedacted(f"x-sk-{KEY_BODY}")
        self.assertRedacted(f"OPENAI-sk-proj-{KEY_BODY}")

    def test_a_key_after_a_letter_that_is_not_a_slug(self):
        self.assertRedacted(f"mysk-{KEY_BODY}")

    def test_anthropic_keys(self):
        self.assertRedacted(f"use sk-ant-api03-{KEY_BODY}", "anthropic")
        self.assertRedacted(f"done\\nsk-ant-api03-{KEY_BODY}", "anthropic")

    def test_openrouter_keys_are_lowercase_hex_and_never_exempt(self):
        key = "0a1b" * 16
        for text in (f"use sk-or-v1-{key}", f"done\\nsk-or-v1-{key}", f"task-or-v1-{key}"):
            with self.subTest(text=text):
                out = redact_text(text)
                self.assertNotIn(key, out)
                self.assertIn("[redacted:openrouter]", out)


class TestLowercaseKeysAfterALetter(unittest.TestCase):
    """A lowercase key glued to a letter reads like a slug; its long run of letters and digits does not."""

    LOWER = "abcdefghij0123456789" * 2

    def test_a_lowercase_key_after_an_escape_or_a_letter(self):
        for text in (f"x\\nsk-proj-{self.LOWER}", f"done\\tsk-{self.LOWER}-x", f"a%3Dsk-proj-{self.LOWER}",
                     f"mysk-proj-{self.LOWER}", json.dumps(json.dumps({"t": f"q\nsk-proj-{self.LOWER}"}))):
            with self.subTest(text=text):
                out = redact_text(text)
                self.assertNotIn(self.LOWER[:20], out)
                self.assertIn("[redacted:openai]", out)

    def test_slugs_with_short_words_still_survive(self):
        for text in SLUGS + ("flask-the-quick-brown-fox-jumps", "ask-me-anything-about-the-new-feature"):
            with self.subTest(text=text):
                self.assertEqual(redact_text(text), text)


class TestTaskIdsAreBuiltFromRedactedPrompts(unittest.TestCase):
    """The slug is cut at 28 characters, too short for a key pattern to see what it keeps of a key."""

    def session(self, prompt):
        from traceharness.backend.importers.common import Event, Session
        return Session(source="claude_code", path="/x/s.jsonl", session_id="s1", cwd="/work/syn",
                       events=[Event(kind="user", text=prompt)])

    def test_a_key_cut_mid_prompt_leaves_nothing_in_the_task_id(self):
        from traceharness.backend.importers.common import derive_task_id
        body = "AbCdEfGhIjKlMnOpQrStUvWx0123456789"
        for prompt in (f"task a\\nsk-proj-{body}", f"task a sk-{body}", f"ab ghp_{'Ab1' * 14}"):
            with self.subTest(prompt=prompt):
                tid = derive_task_id(self.session(prompt))
                self.assertNotIn("abcdefgh", tid)
                self.assertNotIn("ab1ab1ab1", tid)
                self.assertEqual(redact_text(tid), tid)

    def test_an_ordinary_prompt_keeps_its_id(self):
        from traceharness.backend.importers.common import derive_task_id
        tid = derive_task_id(self.session("Fix the Flask app: the login page returns 500 after the upgrade"))
        self.assertTrue(tid.startswith("syn-fix-the-flask-app-the-login-"), tid)


class TestExportRoundTrip(unittest.TestCase):
    """The id must come back from export + import unchanged."""

    def test_task_id_survives_export_and_import(self):
        from traceharness.capture import backfill, exchange, identity
        tmp = tempfile.mkdtemp(prefix="hl-redact-ids-")
        self.addCleanup(shutil.rmtree, tmp, True)
        src = os.path.join(tmp, "src")
        os.makedirs(src)
        fix = os.path.join(LAB, "tests_agentlab", "fixtures", "capture", "cc_session.jsonl")
        with open(fix, encoding="utf-8") as f:
            text = f.read()
        prompt = "Fix the Flask app: the login page returns 500 after the upgrade"
        first = json.loads(text.splitlines()[0])
        lines = text.splitlines()
        for i, line in enumerate(lines):
            row = json.loads(line)
            if row.get("type") == "user" and isinstance((row.get("message") or {}).get("content"), str):
                row["message"]["content"] = prompt
                lines[i] = json.dumps(row)
                break
        self.assertTrue(first)
        with open(os.path.join(src, "s.jsonl"), "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        a, b = os.path.join(tmp, "a", "runs"), os.path.join(tmp, "b", "runs")
        backfill.run([src], a, gap_s=1800, now=identity.parse_ts("2026-09-11T00:00:00Z"))
        zpath = os.path.join(tmp, "x.zip")
        exchange.export_archive(a, zpath)
        exchange.import_archive(b, zpath)

        def task_ids(runs):
            with open(os.path.join(runs, "captured", "index.jsonl"), encoding="utf-8") as f:
                return [json.loads(x)["task_id"] for x in f if x.strip()]

        self.assertIn("flask", task_ids(a)[0])
        self.assertEqual(task_ids(b), task_ids(a))


if __name__ == "__main__":
    unittest.main()
