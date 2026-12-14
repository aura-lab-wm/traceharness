"""A model server's load as it reports it (remote/load.py): Ollama's loaded models, llama.cpp's slots, and a
Prometheus metrics page as vLLM and llama.cpp give it. Every number here is invented."""
from __future__ import annotations

import os
import sys
import unittest

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi import FastAPI                     # noqa: E402
from fastapi.testclient import TestClient       # noqa: E402

from traceharness.remote import api, load       # noqa: E402

BASE = "http://127.0.0.1:41234"

VLLM_1 = """# HELP vllm:num_requests_running Number of requests running.
vllm:num_requests_running{model_name="m"} 3.0
vllm:num_requests_waiting{model_name="m"} 2.0
vllm:kv_cache_usage_perc{model_name="m"} 0.37
vllm:generation_tokens_total{model_name="m"} 1000.0
vllm:prompt_tokens_total{model_name="m"} 5000.0
"""
VLLM_2 = VLLM_1.replace("1000.0", "1800.0").replace("5000.0", "9000.0")


def fetcher(pages):
    def fetch(url):
        for tail, body in pages.items():
            if url == BASE + tail:
                if isinstance(body, Exception):
                    raise body
                return body
        raise OSError("not found")
    return fetch


class ReadTest(unittest.TestCase):
    def setUp(self):
        load.forget()

    def test_ollama_says_what_it_holds_and_how_much_is_on_the_gpu(self):
        ps = '{"models": [{"name": "coder:7b", "size": 5000000000, "size_vram": 5000000000, "context_length": 8192, "expires_at": "2026-12-14T18:00:00Z"}]}'
        got = load.read(BASE, fetch=fetcher({"/api/ps": ps}))
        self.assertEqual(got["engine"], "ollama")
        self.assertEqual(got["loaded"], [{"name": "coder:7b", "gb": 5.0, "on_gpu": 1.0, "context": 8192, "until": "2026-12-14T18:00:00Z"}])
        self.assertIsNone(got["running"])                      # Ollama reports no requests in flight

    def test_vllm_running_waiting_cache_and_speed_from_two_reads(self):
        first = load.read(BASE, fetch=fetcher({"/metrics": VLLM_1}), now=100.0)
        self.assertEqual((first["engine"], first["running"], first["waiting"], first["cache"]), ("vllm", 3, 2, 0.37))
        self.assertIsNone(first["writing"])                    # a speed needs two reads
        second = load.read(BASE, fetch=fetcher({"/metrics": VLLM_2}), now=104.0)
        self.assertEqual((second["writing"], second["reading"]), (200.0, 1000.0))

    def test_llama_cpp_slots_answering_and_its_metrics(self):
        slots = '[{"id": 0, "is_processing": true}, {"id": 1, "is_processing": false}, {"id": 2, "is_processing": true}]'
        metrics = "llamacpp:requests_processing 2\nllamacpp:requests_deferred 1\nllamacpp:kv_cache_usage_ratio 0.5\n"
        got = load.read(BASE, fetch=fetcher({"/slots": slots, "/metrics": metrics}))
        self.assertEqual((got["engine"], got["slots"], got["busy"], got["waiting"], got["cache"]), ("llama.cpp", 3, 2, 1, 0.5))

    def test_a_server_that_reports_nothing_says_so_in_a_sentence(self):
        got = load.read(BASE, fetch=fetcher({}))
        self.assertIsNone(got["engine"])
        self.assertIn("reports no load", got["error"])

    def test_only_this_computer_is_read(self):
        with self.assertRaises(ValueError):
            load.read("http://10.0.0.9:8000", fetch=fetcher({}))


class RouteTest(unittest.TestCase):
    def test_the_route_takes_an_id_never_an_address_and_an_unknown_id_is_404(self):
        app = FastAPI()
        app.include_router(api.router)
        client = TestClient(app)
        r = client.get("/api/remote/load", params={"id": "nothing-here"})
        self.assertEqual(r.status_code, 404, r.text)
        r = client.get("/api/remote/load", params={"url": "http://10.0.0.9:8000"})
        self.assertEqual(r.status_code, 422, r.text)


if __name__ == "__main__":
    unittest.main()
