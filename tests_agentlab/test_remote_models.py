"""A model served on another machine (docs/REMOTE.md): jobs that name `<machine>/<model>` run against it at $0, with no
key, and record the full name."""
import os
import sys
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi.testclient import TestClient                  # noqa: E402

from traceharness.backend import app as A                   # noqa: E402
from traceharness.core import providers as P                # noqa: E402
from traceharness.remote import models                      # noqa: E402


class ApiModelTest(unittest.TestCase):
    def test_the_request_names_the_served_model_and_the_run_records_the_full_name(self):
        sent = {}

        def post(url, headers, payload):
            sent.update(url=url, headers=headers, payload=payload)
            return {"choices": [{"message": {"content": "done"}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 12, "completion_tokens": 3}}
        p = P.OpenAIProvider("gpu13/qwen2.5-coder:7b", api_model="qwen2.5-coder:7b", base_url="http://127.0.0.1:9/v1",
                             price=(0, 0), api_key="served")
        with mock.patch.object(P, "_post_json", post):
            r = p.chat([{"role": "user", "content": "hi"}], [])
        self.assertEqual(sent["payload"]["model"], "qwen2.5-coder:7b")
        self.assertEqual(sent["url"], "http://127.0.0.1:9/v1/chat/completions")
        self.assertEqual(p.model, "gpu13/qwen2.5-coder:7b")
        self.assertEqual(p.cost(r.input_tokens, r.output_tokens), 0.0)


class JobsTest(unittest.TestCase):
    def setUp(self):
        models.register("gpu13", "http://127.0.0.1:8899/v1", ["qwen2.5-coder:7b"])
        self.c = TestClient(A.app)
        self._key = A.SETTINGS["openrouter_key"]
        A.SETTINGS["openrouter_key"] = ""

    def tearDown(self):
        models.unregister("gpu13")
        A.SETTINGS["openrouter_key"] = self._key

    def test_a_served_model_is_known_by_its_full_name(self):
        self.assertEqual(models.served_model("gpu13/qwen2.5-coder:7b"),
                         {"base_url": "http://127.0.0.1:8899/v1", "api_model": "qwen2.5-coder:7b"})
        self.assertIsNone(models.served_model("gpu13/llama3:8b"))
        self.assertIsNone(models.served_model("openai/gpt-5.6-luna"))

    def test_a_job_on_served_models_needs_no_key(self):
        with mock.patch.object(A, "_run_job", lambda job: None):
            r = self.c.post("/api/jobs", json={"out": "served_t", "models": ["gpu13/qwen2.5-coder:7b"], "harnesses": ["baseline"],
                                               "tasks": ["t01_slugify"], "repeats": 1})
        self.assertEqual(r.status_code, 200, r.text)

    def test_a_model_no_longer_served_is_refused_with_a_sentence(self):
        models.register("gpu14", "http://127.0.0.1:8898/v1", ["qwen2.5-coder:7b"])
        models.unregister("gpu14")       # served earlier in this console, stopped since
        with mock.patch.object(A, "_run_job", lambda job: None):
            r = self.c.post("/api/jobs", json={"out": "served_t", "models": ["gpu14/qwen2.5-coder:7b"], "harnesses": ["baseline"],
                                               "tasks": ["t01_slugify"], "repeats": 1})
        self.assertEqual(r.status_code, 400)
        self.assertIn("gpu14/qwen2.5-coder:7b is not being served", r.json()["detail"])

    def test_the_run_uses_the_served_endpoint_at_no_cost_and_never_the_lab_key(self):
        A.SETTINGS["openrouter_key"] = "sk-or-lab-key"
        made = {}

        def provider(kind, model, **kw):
            made.update(kind=kind, model=model, **kw)
            raise RuntimeError("stop here")
        job = {"id": "j1", "out": "served_t", "seed": 0, "results": [], "running": [], "errors": [], "price": None}
        cell = {"model": "gpu13/qwen2.5-coder:7b"}
        with mock.patch.object(A, "make_provider", provider):
            with self.assertRaises(RuntimeError):
                A._served_provider(job, cell, temperature=0.0)
        self.assertEqual(made["base_url"], "http://127.0.0.1:8899/v1")
        self.assertEqual(made["api_model"], "qwen2.5-coder:7b")
        self.assertEqual(made["price"], (0.0, 0.0))
        self.assertNotEqual(made["api_key"], "sk-or-lab-key")

    def test_the_model_list_offers_served_models(self):
        ids = {m["id"]: m for m in self.c.get("/api/models").json()["models"]}
        self.assertIn("gpu13/qwen2.5-coder:7b", ids)
        self.assertTrue(ids["gpu13/qwen2.5-coder:7b"]["available"])
        self.assertEqual((ids["gpu13/qwen2.5-coder:7b"]["price_in"], ids["gpu13/qwen2.5-coder:7b"]["price_out"]), (0.0, 0.0))


if __name__ == "__main__":
    unittest.main()
