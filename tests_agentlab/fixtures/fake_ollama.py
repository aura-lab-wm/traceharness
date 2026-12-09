#!/usr/bin/env python3
"""A stand-in for `ollama serve` in the remote-model tests: answers on OLLAMA_HOST with /api/version, /api/tags,
/api/pull (streamed progress; a name containing "missing" fails as Ollama does) and /v1/chat/completions (one plain
answer; a model named with "notools" refuses a call that sends tools, as Ollama does for models without tool use). Pulled models are remembered in OLLAMA_MODELS/pulled.txt; what it was started with goes to
OLLAMA_MODELS/started.json, so a test can see the GPU and port it was given."""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST, _, PORT = os.environ.get("OLLAMA_HOST", "127.0.0.1:11434").rpartition(":")
STORE = os.path.join(os.environ.get("OLLAMA_MODELS", "."), "pulled.txt")


def pulled():
    try:
        with open(STORE) as f:
            return [x for x in f.read().split() if x]
    except OSError:
        return []


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/api/version":
            return self.send(200, {"version": "0.0-fake"})
        if self.path == "/api/tags":
            return self.send(200, {"models": [{"name": n, "size": 4_700_000_000} for n in pulled()]})
        if self.path == "/api/ps":       # the models loaded now: only when a test says which (loaded.txt)
            try:
                with open(os.path.join(os.path.dirname(STORE), "loaded.txt")) as f:
                    return self.send(200, {"models": [{"name": n} for n in f.read().split() if n]})
            except OSError:
                return self.send(404, {"error": "not found"})
        if self.path == "/v1/models":
            return self.send(200, {"object": "list", "data": [{"id": n, "object": "model"} for n in pulled()]})
        self.send(404, {"error": "not found"})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if self.path == "/api/pull":
            name = body.get("model") or body.get("name") or ""
            if "missing" in name:
                lines = [{"error": "pull model manifest: file does not exist"}]
            else:
                lines = [{"status": "pulling manifest"}, {"status": "downloading", "total": 100, "completed": 50},
                         {"status": "downloading", "total": 100, "completed": 100}, {"status": "success"}]
                with open(STORE, "a") as f:
                    f.write(name + "\n")
            return self.send(200, ("\n".join(json.dumps(x) for x in lines) + "\n").encode(), "application/x-ndjson")
        if self.path == "/v1/chat/completions":
            with open(os.path.join(os.path.dirname(STORE), "chats.txt"), "a") as f:
                f.write(str(body.get("model")) + "\n")
            if body.get("model") not in pulled():
                return self.send(404, {"error": {"message": f"model {body.get('model')!r} not found"}})
            if body.get("tools") and "notools" in body["model"]:
                return self.send(400, {"error": {"message": f"registry.ollama.ai/library/{body['model']} does not support tools"}})
            return self.send(200, {"choices": [{"message": {"role": "assistant", "content": "done"}, "finish_reason": "stop"}],
                                   "usage": {"prompt_tokens": 20, "completion_tokens": 2}})
        self.send(404, {"error": "not found"})


if __name__ == "__main__":
    if sys.argv[1:2] != ["serve"]:
        sys.exit("fake ollama: only `serve`")
    with open(os.path.join(os.environ.get("OLLAMA_MODELS", "."), "started.json"), "w") as f:
        json.dump({"pid": os.getpid(), **{k: os.environ.get(k) for k in ("CUDA_VISIBLE_DEVICES", "CUDA_DEVICE_ORDER", "OLLAMA_HOST", "OLLAMA_MODELS",
                                                       "OLLAMA_CONTEXT_LENGTH", "OLLAMA_NUM_PARALLEL")}}, f)
    ThreadingHTTPServer((HOST, int(PORT)), H).serve_forever()
