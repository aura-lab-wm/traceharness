#!/usr/bin/env python3
"""A stand-in for llama.cpp's llama-server in the serve tests: writes its arguments to FAKE_LLAMA_ARGS, then answers
/health, /v1/models (its --alias) and /v1/chat/completions on --port. An alias with "notools" refuses tools."""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

args = sys.argv[1:]
port = int(args[args.index("--port") + 1])
alias = args[args.index("--alias") + 1]
with open(os.environ["FAKE_LLAMA_ARGS"], "w") as f:
    json.dump({"pid": os.getpid(), "args": args}, f)


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            return self.send(200, {"status": "ok"})
        if self.path == "/v1/models":
            return self.send(200, {"object": "list", "data": [{"id": alias}]})
        self.send(404, {"error": "not found"})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if self.path == "/v1/chat/completions":
            if body.get("tools") and "notools" in alias:
                return self.send(400, {"error": {"message": "tools param requires --jinja flag"}})
            return self.send(200, {"choices": [{"message": {"role": "assistant", "content": "done"}}],
                                   "usage": {"prompt_tokens": 9, "completion_tokens": 1}})
        self.send(404, {"error": "not found"})


sys.stderr.write("main: server is listening on http://127.0.0.1:%d\n" % port)
sys.stderr.flush()
ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
