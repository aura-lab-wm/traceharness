"""Regression tests for the console's write boundaries, job lifecycle and live store."""
import json
import os
import unittest
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import Mock

try:
    import pytest
except ImportError:
    raise unittest.SkipTest("Run these tests with python -m pytest")
from fastapi.testclient import TestClient

from traceharness.backend import app as server, field, guard, live_sessions_api as live, pause_api
from traceharness.backend import export, json_safety
from traceharness.backend.confine import attachment, safe_segment
from traceharness.backend.live_sessions import Store
from traceharness.core import providers

JOB = dict(out="study", models=["mock"], tasks=["t01_slugify"], harnesses=["baseline"], repeats=1)
JSON = {"content-type": "application/json"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "JOBS", {})
    monkeypatch.setattr(server, "SETTINGS", {"base_url": "https://openrouter.ai/api/v1", "openrouter_key": ""})
    monkeypatch.setattr(server, "_MODEL_CACHE", {"ts": 0, "data": None})
    monkeypatch.setattr(server, "_SHUTDOWN", threading.Event())
    monkeypatch.setattr(server, "BUS", server.Bus())
    monkeypatch.setattr(server.M, "RUNS_ROOT", str(tmp_path))
    monkeypatch.setattr(guard, "_BOUND_HOST", {"value": "localhost"})
    for key in ("TRACEHARNESS_LIVE_TOKEN", "TRACEHARNESS_PAUSE_TOKEN", "TRACEHARNESS_ALLOWED_HOSTS", "CODESPACES"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("TRACEHARNESS_LIVE_ROOT", str(tmp_path))
    live.reset_store()
    with TestClient(server.app, raise_server_exceptions=True) as c:
        yield c
    live.reset_store()


@pytest.fixture
def session(client):
    return client.post("/api/live-sessions", json={"source": "codex"}).json()["id"]


def raw_post(client, path, body):
    return client.post(path, headers=JSON, content=json.dumps(body))


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), -float("inf"), "NaN", "Infinity", "-Infinity"])
def test_nonfinite_jobs(client, tmp_path, bad):
    for override in [dict(temperature=bad), dict(price=[bad, 1]), dict(price=[1, bad]),
                     dict(max_cost_usd=bad), dict(repeats=bad)]:
        r = raw_post(client, "/api/jobs", {**JOB, **override})
        assert r.status_code in (400, 422), r.text
    if isinstance(bad, float):
        assert raw_post(client, "/api/jobs", dict(JOB, sentinel={"nested": [bad]})).status_code == 400
    assert client.get("/api/jobs").json() == []
    assert client.get("/api/status").json()["jobs"] == []
    assert not (tmp_path / JOB["out"]).exists()


def test_nonfinite_overflow_and_legacy_job(client):
    assert client.post("/api/jobs", headers=JSON, content='{"price":[1e999,2]}').status_code == 400
    server.JOBS["old"] = {"temperature": float("nan"), "results": [{"cost": float("inf")}]}
    for path in ("/api/status", "/api/jobs", "/api/overview"):
        body = client.get(path).json()
        job = (body if isinstance(body, list) else body["jobs"])[0]
        assert job["spent"] is None and job["temperature"] is None and job["results"][0]["cost"] is None
    assert json_safety.SafeJSONResponse({"old": [float("nan")]}).body == b'{"old":[null]}'


@pytest.mark.parametrize("key", ["input_tokens", "output_tokens", "cost_usd"])
def test_live_bad_batch_is_atomic(client, session, tmp_path, key):
    folder = tmp_path / session
    before = (folder / "meta.json").read_bytes()
    path = f"/api/live-sessions/{session}"
    for value in (float("nan"), float("inf"), -float("inf"), "NaN", "Infinity", -1, True, [], {}):
        batch = [{"kind": "shell"}, {"kind": "usage", "detail": {key: value}}]
        assert raw_post(client, path + "/events", {"events": batch}).status_code == 400
    for bad in [None, {"detail": 9}, {"detail": {"other": {"nested": float("inf")}}}]:
        with pytest.raises(ValueError):
            live.get_store().append(session, [{}, bad])
    assert (folder / "meta.json").read_bytes() == before
    assert not (folder / "events.jsonl").exists()
    assert client.get(path).json()["events"] == []
    live.reset_store()
    posted = client.post(path + "/events", json={"events": [{"kind": "usage", "detail": {key: 2}}]})
    assert posted.json()["session"][key] == 2


def test_legacy_usage_can_be_read_and_extended(client, session, tmp_path):
    folder = tmp_path / session
    meta = json.loads((folder / "meta.json").read_text())
    meta.update(input_tokens=float("nan"), cost_usd=float("inf"), started_at=float("nan"))
    (folder / "meta.json").write_text(json.dumps(meta))
    rows = [{"seq": 1, "agent_seq": 4, "kind": "usage", "detail": {"input_tokens": float("nan"),
             "cost_usd": float("inf"), "client_secret": "legacy-value", "output_tokens": 2}}]
    (folder / "events.jsonl").write_text(json.dumps(rows[0]) + "\n")
    live.reset_store()
    path = f"/api/live-sessions/{session}"
    result = client.get(path)
    assert "legacy-value" not in result.text
    assert result.json()["events"][0]["detail"]["input_tokens"] is None
    assert client.get("/api/live-sessions").json()["sessions"][0]["event_count"] == 1
    assert live.get_store().append(session, [{"agent_seq": 4}])["accepted"] == 0
    body = live.get_store().append(session, [{"kind": "usage", "detail": {"input_tokens": 5}}])
    assert body["session"]["input_tokens"] == 5 and body["session"]["output_tokens"] == 2


def test_redaction_persists_and_streams(client, tmp_path):
    secret = "fixture" + "A" * 33
    cmd = f"mysql -p'private phrase' --password=short {secret} db_password=abc123"
    keys = ["db_password", "auth_token", "client_secret", "private_key", "credentials",
            "AWS_SECRET_ACCESS_KEY", "MY-ApiKey", "nested.PassWD", "AuthorizationHeader"]
    detail = {k: "sensitive" for k in keys}
    detail.update(command=cmd, input_tokens=20, output_tokens=1)
    sid = client.post("/api/live-sessions", json={"title": cmd}).json()["id"]
    path = f"/api/live-sessions/{sid}"
    result = client.post(path + "/events", json={"events": [{"kind": "usage", "summary": cmd, "detail": detail}]})
    assert result.json()["session"]["input_tokens"] == 20
    client.post(path + "/close", json={"status": "errored", "error": cmd})
    live.reset_store()
    event = client.get(path).json()["events"][0]
    assert all(event["detail"][key] == "[redacted]" for key in keys)
    for text in (client.get(path).text, client.get(path + "/stream").text,
                 (tmp_path / sid / "events.jsonl").read_text(), (tmp_path / sid / "meta.json").read_text()):
        for value in ["sensitive", "private phrase", "short", secret, "abc123"]:
            assert value not in text


def test_serialized_batches_and_rollback(session, tmp_path, monkeypatch):
    store = live.get_store()
    with monkeypatch.context() as m:
        m.setattr(store, "_write_meta", Mock(side_effect=OSError("fixture")))
        with pytest.raises(OSError):
            store.append(session, [{"kind": "shell"}])
    assert not store.get(session)["events"]
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda _: store.append(session, [{"kind": "usage", "detail": {"input_tokens": 1}}] * 2),
                      range(20)))
    fresh = Store(str(tmp_path)).get(session)
    assert fresh["input_tokens"] == 40 and fresh["tool_calls"] == 0
    assert [e["seq"] for e in fresh["events"]] == list(range(1, 41))


def test_close_is_final_and_stream_resumes(client, session):
    path = f"/api/live-sessions/{session}"
    live.get_store().append(session, [{"summary": str(i)} for i in range(4)])
    before = client.post(path + "/close", json={}).json()
    assert client.post(path + "/close", json={"status": "errored", "error": "late"}).json() == before
    live.reset_store()
    for last, seq in [("0", [1, 2, 3, 4]), ("2", [3, 4]), ("4", [])]:
        text = client.get(path + "/stream", headers={"Last-Event-ID": last}).text
        assert list(map(int, re.findall(r"^id: (\d+)", text, re.M))) == seq
        assert text.count("event: end") == 1 and "completed" in text


@pytest.mark.parametrize("url", ["file:///etc/passwd", "http://169.254.169.254/", "http://[fd00:ec2::254]",
                                 "https://openrouter.ai.example.org", "https://openrouter.ai@host.invalid",
                                 "https://example.org/openrouter.ai", "http://openrouter.ai", "https://api.openai.com:80",
                                 "http://localhost.invalid", "http://localhost:99999", "https://[bad", "https://api.openai.com?x=1"])
def test_settings_rejects_untrusted_urls(client, url):
    server.SETTINGS["openrouter_key"] = "existing"
    previous = server.SETTINGS.copy()
    assert client.post("/api/settings/key", json={"key": "", "base_url": url}).status_code == 400
    assert server.SETTINGS == previous


def test_settings_auth_and_key_scope(client, monkeypatch):
    monkeypatch.setenv("TRACEHARNESS_LIVE_TOKEN", "live-fixture")
    endpoint = "/api/settings/key"
    body = {"key": "fixture", "base_url": "https://api.openai.com/v1"}
    assert client.post(endpoint, json=body).status_code == 401
    assert client.post(endpoint, json=body, headers={"Authorization": "Bearer wrong"}).status_code == 401
    headers = {"Authorization": "Bearer live-fixture"}
    assert client.post(endpoint, json=body, headers=headers).json() == {"key_present": True}
    assert "fixture" not in client.get("/api/settings").text
    fetch = Mock()
    fetch.return_value.raise_for_status.return_value.json.return_value = {"data": []}
    monkeypatch.setattr(server.httpx, "get", fetch)
    monkeypatch.setattr(server, "observed_costs", lambda: {})
    client.get("/api/models")
    assert fetch.call_args.args[0] == "https://api.openai.com/v1/models"
    assert fetch.call_args.kwargs["follow_redirects"] is False
    for url in ("http://localhost:8080", "http://127.0.0.1:8080/v1", "http://[::1]:8000"):
        assert client.post(endpoint, json={"base_url": url}, headers=headers).status_code == 422
        assert client.post(endpoint, json={"key": "", "base_url": url}, headers=headers).json() == {"key_present": False}
        client.get("/api/models?refresh=true")
    assert fetch.call_count == 1
    monkeypatch.delenv("TRACEHARNESS_LIVE_TOKEN")
    monkeypatch.setenv("TRACEHARNESS_ALLOWED_HOSTS", "lab.example")
    assert client.post(endpoint, json=body).status_code == 403
    assert client.post(endpoint, json=body, headers={"X-Pause-Token": pause_api.PAUSE_TOKEN}).status_code == 200
    assert pause_api.PAUSE_TOKEN not in pause_api.startup_notice()


@pytest.mark.parametrize("change", [dict(tasks=[]), dict(harnesses=[]), dict(models=[]), dict(models=[" "]),
    dict(repeats=0), dict(repeats=-1), dict(parallel=0), dict(tasks=["unknown"]), dict(harnesses=["unknown"]),
    dict(tasks=["../tasks/t01_slugify"]), dict(harnesses=[".."]), dict(tasks=["/absolute"]), dict(harnesses=["C:\\bad"]),
    dict(temperature=-0.1), dict(temperature=2.1), dict(price=[1]), dict(price=[1, -1]), dict(max_cost_usd=-1),
    dict(out="bad\\name"), dict(out="name\r\nX"), dict(out="<script>"), dict(out="á"*130), dict(out=".."),
    dict(repeats=server.MAX_JOB_RUNS + 1), dict(repeats=server.MAX_JOB_RUNS, sentinel_ab=True)])
def test_rejected_job_never_enqueued(client, change):
    result = client.post("/api/jobs", json={**JOB, **change})
    assert result.status_code == 400 and result.json()["detail"]
    assert not server.JOBS


def test_atomic_job_limit_and_bounded_history(client, monkeypatch, tmp_path):
    monkeypatch.setattr(server, "MAX_ACTIVE_JOBS", 2)
    monkeypatch.setattr(server, "JOB_HISTORY", 2)
    monkeypatch.setattr(server, "_run_job", lambda job: None)
    for i in range(3):
        server.JOBS[str(i)] = {"id": str(i), "status": "finished", "finished_at": i}
    artifact = tmp_path / "index.jsonl"
    artifact.write_text("preserve")
    with ThreadPoolExecutor(6) as pool:
        responses = list(pool.map(lambda _: client.post("/api/jobs", json=JOB), range(6)))
    assert sorted(r.status_code for r in responses) == [200, 200, 429, 429, 429, 429]
    assert len(server.JOBS) == 4 and "0" not in server.JOBS
    assert artifact.read_text() == "preserve"


def test_job_keeps_key_and_endpoint_together(client, monkeypatch):
    monkeypatch.setattr(server, "_run_job", lambda job: None)
    server.SETTINGS["openrouter_key"] = "first"
    result = client.post("/api/jobs", json=dict(JOB, models=["paid"], temperature=None))
    job = server.JOBS[result.json()["id"]]
    assert job["_configs"][0].temperature is None
    assert "first" not in result.text
    client.post("/api/settings/key", json={"base_url": "http://localhost:5678", "key": ""})
    provider = server._provider_for(job, {"model": "paid"}, None, 1)
    assert provider.api_key == "first" and provider.base_url == "https://openrouter.ai/api/v1"


@pytest.fixture
def upstream(client):
    """A local provider that can stall before headers and observe a real disconnect."""
    received, disconnected = threading.Event(), threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            self.server.payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            received.set()
            if self.server.status is None:
                self.connection.settimeout(10)
                if not self.rfile.read(1):
                    disconnected.set()
                return
            self.send_response(self.server.status)
            self.end_headers()
            self.wfile.write(self.server.reply)

        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as http:
        http.received, http.disconnected = received, disconnected
        server.SETTINGS.update(base_url=f"http://127.0.0.1:{http.server_port}/v1", openrouter_key="test-value")
        worker = threading.Thread(target=http.serve_forever, args=(0.02,), daemon=True)
        worker.start()
        try:
            yield http
        finally:
            http.shutdown()
            worker.join()


def wait_job(client, jid, timeout=5):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        job = next(j for j in client.get("/api/jobs").json() if j["id"] == jid)
        if job["status"] not in ("queued", "running"):
            return job
        time.sleep(0.03)
    pytest.fail("job failed to terminate")


@pytest.mark.parametrize("code,reply,reason", [(401, b"test-value", "401"), (429, b"busy", "429"),
    (500, b"failure", "500"), (200, b"not-json", "non-JSON"), (200, b'{"choices":[]}', "choices"),
    (200, b'{"choices":[{"error":"bad"}]}', "invalid choice")])
def test_provider_failure_reaches_job(client, upstream, tmp_path, code, reply, reason):
    upstream.status, upstream.reply = code, reply
    jid = client.post("/api/jobs", json=dict(JOB, models=["paid"], temperature=None)).json()["id"]
    job = wait_job(client, jid)
    assert job["status"] == "failed" and job["done"] == 1
    assert reason in job["errors"][0]
    assert "test-value" not in str(job)
    assert "temperature" not in upstream.payload
    assert "_api_key" not in server.JOBS[jid]
    index = (tmp_path / "study/index.jsonl").read_text()
    assert reason in index and "test-value" not in index


def test_cancel_closes_socket_and_skips_queued_runs(client, upstream):
    upstream.status = None
    jid = client.post("/api/jobs", json=dict(JOB, models=["paid"], parallel=1, repeats=5)).json()["id"]
    assert upstream.received.wait(5)
    assert client.post(f"/api/jobs/{jid}/cancel", json={}).status_code == 200
    assert upstream.disconnected.wait(2)
    job = wait_job(client, jid)
    assert job["status"] == "cancelled"
    assert job["done"] == 1 and not job["errors"] and not job["running"]


def test_temperature_and_prices(monkeypatch):
    assert providers.price_for("anthropic/claude-haiku-5-5") == (0.10, 0.50)
    assert providers.cost_usd("claude-haiku-5-5", 1_000_000, 1_000_000) == pytest.approx(0.60)
    send = Mock(return_value={"choices": [{"message": {"content": "text"}}],
                              "content": [{"type": "text", "text": "text"}]})
    monkeypatch.setattr(providers, "_post_json", send)
    for kind, model, kwargs in [("openai", "plain", {}), ("anthropic", "plain", {"temperature": None}),
                                ("anthropic", "claude-haiku-5-5", {"temperature": 0}),
                                ("openrouter", "anthropic/claude-haiku-5-5", {"temperature": 0}),
                                ("openai", "gpt-5-mini", {"temperature": 0.1})]:
        response = providers.make_provider(kind, model, api_key="fixture", **kwargs).chat([], [])
        assert response.sent_temperature is None
        assert "temperature" not in send.call_args.args[2]
    for kind in ("openai", "anthropic"):
        response = providers.make_provider(kind, "plain", temperature=0.3, api_key="fixture").chat([], [])
        assert send.call_args.args[2]["temperature"] == response.sent_temperature == 0.3


def test_anthropic_replays_signed_blocks_across_tool_turns(monkeypatch):
    turns = [[{"type": "thinking", "thinking": "internal", "signature": str(i)},
              {"type": "text", "text": f"step {i}"}, {"type": "redacted_thinking", "data": "opaque"},
              {"type": "tool_use", "id": str(i), "name": "list_files", "input": {}}] for i in range(2)]
    send = Mock(side_effect=[{"content": blocks} for blocks in turns + [[{"type": "text", "text": "done"}]]])
    monkeypatch.setattr(providers, "_post_json", send)
    provider = providers.AnthropicProvider("claude-haiku-5-5", api_key="fixture")
    messages = [{"role": "user", "content": "start"}]
    for i in range(2):
        reply = provider.chat(messages, [])
        assert reply.text == f"step {i}"
        messages.extend([{"role": "assistant", "content": reply.text, "tool_calls": [vars(reply.tool_calls[0])]},
                         {"role": "tool", "tool_call_id": str(i), "content": "result"}])
    assert provider.chat(messages, []).text == "done"
    sent = send.call_args.args[2]["messages"]
    assert [m["content"] for m in sent if m["role"] == "assistant"] == turns
    assert "internal" not in str(messages)


def test_body_limit_with_and_without_length(client, monkeypatch):
    monkeypatch.setattr(json_safety, "MAX_BODY_BYTES", 200)
    path = "/api/live-sessions"
    assert client.post(path, json={"title": "x"*201}).status_code == 413
    assert client.post(path, headers=JSON, content=iter([b" " * 101, b" " * 101])).status_code == 413
    assert client.post(path, headers={**JSON, "Content-Length": "1"}, content=b" "*201).status_code == 413
    assert client.get(path).json()["sessions"] == []


def test_api_and_static_routes(client):
    for limit in (0, -1):
        r = client.get(f"/api/export/prerecorded_mock/bundle.zip?limit={limit}")
        assert r.status_code == 400 and "limit" in r.json()["detail"]
    result = client.get("/api/no-such-route")
    assert result.status_code == 404 and result.json()["detail"]
    assert client.post("/api/no-such-route", json={}).status_code == 404
    assert client.post("/api/tasks", json={}).status_code == 405
    assert client.get("/console/path").headers["content-type"].startswith("text/html")
    asset = next((Path(server.DIST) / "assets").glob("index-*.js"))
    response = client.get("/assets/" + asset.name, headers={"Accept-Encoding": "gzip"})
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert response.headers["content-encoding"] == "gzip"
    assert response.content == asset.read_bytes()
    assert client.get("/index.html").headers["cache-control"] == "no-cache"


def test_detect_only_allowed_paths(client, tmp_path, monkeypatch):
    from traceharness.capture import allowlist
    allowed = tmp_path / "traces"
    allowed.mkdir()
    outside = tmp_path / "outside"
    outside.write_text("example")
    (allowed / "alias").symlink_to(outside)
    monkeypatch.setattr(allowlist, "load_paths", lambda: [str(allowed)])
    for path in [outside, allowed / "alias", allowed / "../outside", "/etc/passwd", "/proc/self/environ"]:
        assert client.get("/api/import/detect", params={"path": str(path)}).status_code == 403
    assert client.get("/api/import/detect", params={"path": str(allowed)}).json()["exists"]
    assert client.get("/api/import/detect", params={"path": "\x00"}).status_code == 400


def test_paths_report_html_and_download(client, tmp_path, monkeypatch):
    bad = '</script><img src=x onerror="bad()">'
    for name in ["..", "/abs", "bad\\x", "<img>", 'a"b', "C:abc", "x\x00y"]:
        with pytest.raises(ValueError):
            safe_segment(name)
    (tmp_path / "link").symlink_to(tmp_path.parent)
    assert client.post("/api/jobs", json=dict(JOB, out="link")).status_code == 400
    from traceharness.core.analysis import load_index
    rows = load_index(str(Path(server.LAB_ROOT) / "data/runs/prerecorded_mock"))
    (tmp_path / "study").mkdir()
    (tmp_path / "study/index.jsonl").write_text("")
    monkeypatch.setattr(server.M, "rows_for", lambda *a: [dict(rows[0], model=bad, harness_id="baseline")])
    markdown = client.get("/api/results/study/report.md").text
    assert bad not in markdown and "&lt;img" in markdown
    monkeypatch.setattr(field, "_bundle", lambda *a: {"runs": [{"id": bad, "n": float("inf")}]})
    html = client.get("/api/field/html").json()["html"]
    assert bad not in html and r"\u003cimg" in html and "Infinity" not in html
    assert "${esc(f)} +" in html
    monkeypatch.setattr(export, "_bundle_bytes", lambda *a: b"zip")
    response = client.get("/api/export/a%22%3B%3Ctag%3E/bundle.zip")
    assert response.headers["content-disposition"] == 'attachment; filename="traceharness-a___tag_.zip"'
    assert attachment('a"\r\nInjected: é') == 'attachment; filename="a___Injected___"'


def test_validation_does_not_echo_secrets(client, session):
    for invalid in (dict(temperature=True), dict(seed=False), dict(repeats=True), dict(price=[True, 1])):
        response = client.post("/api/jobs", json={**JOB, "api_key": "not-for-display", **invalid})
        assert response.status_code == 422 and "not-for-display" not in response.text
    for recent in ("NaN", "Infinity", "-1"):
        assert client.get("/api/live", params={"recent": recent}).status_code == 400
    path = f"/api/live-sessions/{session}"
    for bad in ["1", -1, True]:
        assert client.post(path + "/events", json={"events": [{"agent_seq": bad}]}).status_code == 400
    for bad in ({"status": ""}, {"error": []}):
        assert client.post(path + "/close", json=bad).status_code == 400
    assert client.get(path).json()["status"] == "active"


def test_symlink_and_storage_failures_do_not_publish(client, session, tmp_path, monkeypatch):
    store = live.get_store()
    outside = tmp_path / "untouched"
    outside.write_text("keep")
    (tmp_path / session / "events.jsonl").symlink_to(outside)
    path = f"/api/live-sessions/{session}"
    assert client.post(path + "/events", json={"events": [{}]}).status_code == 400
    assert outside.read_text() == "keep"
    monkeypatch.setattr(store, "_write_meta", Mock(side_effect=OSError("fixture")))
    assert client.post(path + "/close", json={}).status_code == 503
    assert store.get(session)["status"] == "active"


def test_null_sampling_block_and_bad_provider_usage(monkeypatch):
    from traceharness.core.blocks import compile_blocks, palette
    stack = palette()["blank"]
    next(b for b in stack if b["type"] == "sampling")["temperature"] = None
    assert compile_blocks(stack)["harness"]["temperature"] is None
    with pytest.raises(RuntimeError):
        providers._decode(b'{"usage":{"cost":1e999}}')
    provider = providers.OpenAIProvider("generic", api_key="fixture")
    for usage in ({"cost": "NaN"}, {"prompt_tokens": -1}, {"completion_tokens": float("inf")}):
        monkeypatch.setattr(providers, "_post_json", Mock(return_value={
            "choices": [{"message": {"content": "okay"}}], "usage": usage}))
        with pytest.raises(RuntimeError):
            provider.chat([], [])

@pytest.mark.skipif(os.name != "posix", reason="requires POSIX directory locking")
def test_second_console_cannot_claim_live_store(client, tmp_path):
    owner = Store(str(tmp_path), exclusive=True)
    assert client.get("/api/live-sessions").status_code == 409
    assert client.get("/api/live-sessions/missing/stream").status_code == 409
    assert owner.list() == []
    del owner
    assert client.get("/api/live-sessions").status_code == 200
