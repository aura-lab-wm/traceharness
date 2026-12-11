"""Serving a model on another machine (docs/REMOTE.md).

probe() asks the machine for its GPUs and Ollama in one ssh call. A Served then starts Ollama on one GPU there through
one ssh process that also forwards its port here, lists and downloads models through Ollama's own API, and offers
them to runs as `<machine>/<model>` until it stops. One Ollama per machine, so a model name says where it runs.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import threading
import time
import urllib.error
import urllib.request

from traceharness.backend.confine import log_error
from . import models
from .connect import Tunnel, _free_port, _said

FIRST_PORT = 11500
STEPS = (("check", "Checking the machine's GPUs"), ("start", "Starting Ollama on the GPU"),
         ("tunnel", "Opening the private tunnel"))
TIMEOUT = {"check": 40, "start": 150, "tunnel": 15}
# library names (qwen2.5-coder:7b), a namespace (someone/tool), or a hub path (hf.co/someone/model:Q4_K_M)
MODEL_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*){0,2}(:[A-Za-z0-9][A-Za-z0-9._-]*)?")
FITS_FACTOR = 1.2      # weights plus room for the context, a rough estimate the page labels as one
_LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))   # the tunnel is on this computer: no proxy
_LOCK = threading.Lock()
_ALL: dict[str, "Served"] = {}


def model_name_ok(name) -> bool:
    # length first, so the pattern never runs on a long string
    return isinstance(name, str) and len(name) <= 200 and MODEL_NAME.fullmatch(name) is not None


def probe(host: str, *, ssh: str = "ssh") -> dict:
    """The machine's GPUs, whether it has Ollama, a models folder and a free port there, or {"error": sentence}."""
    try:
        r = subprocess.run(models.probe_args(host, ssh), capture_output=True, text=True, timeout=TIMEOUT["check"],
                           stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"host": host, "error": f"{host} did not answer within {TIMEOUT['check']} seconds."}
    except OSError as e:
        return {"host": host, "error": f"Could not run ssh on this computer (error id {log_error('remote gpus', e)})."}
    if r.returncode != 0:
        return {"host": host, "error": _said(host, r.stderr, r.returncode)}
    try:
        return {**models.parse_probe(r.stdout), "host": host}
    except (ValueError, KeyError, TypeError):
        return {"host": host, "error": f"{host} answered something unexpected; is python3 installed there?"}


NOOP_TOOL = {"type": "function", "function": {"name": "noop", "description": "Does nothing.",
                                             "parameters": {"type": "object", "properties": {}}}}


def tool_check(base_url: str, model: str, timeout: float = 300) -> str | None:
    """None when `model` answers a call that sends a tool (every run's call does), else why not. The first call loads
    the model, hence the long wait."""
    body = {"model": model, "max_tokens": 32, "tools": [NOOP_TOOL],
            "messages": [{"role": "user", "content": "Call the noop tool."}]}
    req = urllib.request.Request(base_url.rstrip("/") + "/chat/completions", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        with _LOCAL.open(req, timeout=timeout) as r:
            json.load(r)
        return None
    except urllib.error.HTTPError as e:
        try:
            said = json.loads(e.read().decode()).get("error")
            said = said.get("message") if isinstance(said, dict) else said
        except (ValueError, AttributeError):
            said = None
        return f"{model} cannot call tools here: {said or f'HTTP {e.code}'}"
    except (OSError, ValueError) as e:
        return f"{model} did not answer a test call (error id {log_error('tool check', e)})."


def _get_json(url: str, timeout: float = 5) -> dict:
    with _LOCAL.open(url, timeout=timeout) as r:
        return json.loads(r.read().decode())


class Served(Tunnel):
    def __init__(self, host: str, gpu, folder: str | None = None, *, ssh: str = "ssh"):
        super().__init__(host, STEPS, ssh)
        self.gpus, self.folder = models.gpu_list(gpu), folder
        self.gpu = self.gpus[0]
        self.cards: list[dict] = []            # the GPUs as the probe saw them
        self.models: list[dict] = []
        self.pulls: dict[str, dict] = {}
        self.tools: dict[str, str] = {}      # name -> "checking", "ok" or why it cannot be used for runs
        self._mine = threading.Lock()

    def as_dict(self) -> dict:
        with self._mine:
            cards = [dict(c) for c in self.cards] or [{"index": g} for g in self.gpus]
            return {"id": self.id, "host": self.host, "gpu": cards[0], "gpus": cards,
                    "folder": self.folder, "url": self.url, "error": self.error, "state": self.state,
                    "steps": [dict(s) for s in self.steps], "models": [dict(m) for m in self.models],
                    "pulls": {k: dict(v) for k, v in self.pulls.items()}}

    def _run(self) -> None:
        sid = "check"
        try:
            self._step(sid, "doing")
            info = probe(self.host, ssh=self._ssh)
            if info.get("error"):
                return self._fail(sid, info["error"])
            if info["no_gpu"]:
                return self._fail(sid, info["no_gpu"])
            if not info["ollama"]:
                return self._fail(sid, f"Ollama is not installed on {self.host}, so it cannot serve models there.")
            cards = [g for g in info["gpus"] if g["index"] in self.gpus]
            missing = [g for g in self.gpus if g not in {c["index"] for c in cards}]
            if missing:
                return self._fail(sid, f"{self.host} has no GPU {missing[0]}.")
            self.cards, self.folder = cards, self.folder or info["models_dir"]
            if self._cancelled():
                return
            self._step(sid, "done", f"{models.gpu_words(self.gpus)}: {', '.join(c['name'] for c in cards)}")

            sid = "start"
            self._step(sid, "doing")
            port = _free_port(FIRST_PORT)
            if not self._launch(models.serve_args(self.host, self.gpus, self.folder, info["port"], port, self._ssh),
                                models.READY_LINE, TIMEOUT["start"]):
                return self._fail(sid, self._why(f"Ollama did not start on {self.host}."))
            self._step(sid, "done")

            sid = "tunnel"
            self._step(sid, "doing")
            url = f"http://127.0.0.1:{port}"
            deadline = time.time() + TIMEOUT["tunnel"]
            while True:
                try:
                    tags = _get_json(url + "/api/tags", timeout=3)
                    break
                except (OSError, ValueError):
                    if time.time() > deadline:
                        return self._fail(sid, f"The tunnel to Ollama on {self.host} did not answer.")
                    time.sleep(0.2)
            if self._cancelled():
                return
            self.url = url
            self._take(tags)
            self.state = "ready"
            self._step(sid, "done", url)
            threading.Thread(target=self._watch, daemon=True).start()
        except Exception as e:   # nothing is left running; the details go to the server log
            self._fail(sid, f"Serving on {self.host} failed (error id {log_error('remote serve', e)}).")

    def _take(self, tags: dict) -> None:
        """Ollama's list of pulled models becomes this machine's models for runs here."""
        found = [{"name": m["name"], "size": m.get("size")} for m in tags.get("models") or [] if m.get("name")]
        with self._mine:
            self.models = found
        self._register()

    def _register(self) -> None:
        """Only models that answered a tool call are offered for runs. A model is tested when you ask for it (a
        download, even of one already there), never just for being in the folder: the test loads it onto the GPU."""
        with self._mine:
            for m in self.models:
                m["tools"] = self.tools.get(m["name"], "not checked")
            ok = [m["name"] for m in self.models if m["tools"] == "ok"]
        models.register(self.host, self.url + "/v1", ok)

    def _check(self, name: str) -> None:
        with self._mine:
            if self.tools.get(name) in ("ok", "checking"):     # a check that failed is tried again
                return
            self.tools[name] = "checking"
        said = tool_check(self.url + "/v1", name)
        with self._mine:
            self.tools[name] = "ok" if said is None else said
        if not self._stopped.is_set():
            self._register()


    def refresh(self) -> None:
        try:
            self._take(_get_json(self.url + "/api/tags"))
        except (OSError, ValueError, TypeError) as e:
            log_error("remote served models", e)

    def _watch(self) -> None:
        """The ssh process ending by itself (the network, the machine) takes the models away from runs here."""
        p = self.proc
        if p:
            p.wait()
        if not self._stopped.is_set():
            models.unregister(self.host)
            self.error = f"The connection to {self.host} dropped, so Ollama there stopped."
            self.state = "dropped"
            self._kill()

    def pull(self, name: str) -> dict:
        """Start downloading `name` there (a second ask while it downloads is the same download)."""
        if not model_name_ok(name):
            raise ValueError("That is not an Ollama model name (for example qwen2.5-coder:7b).")
        if self.state != "ready":
            raise ValueError(f"Ollama on {self.host} is not running.")
        with self._mine:
            if self.pulls.get(name, {}).get("state") == "pulling":
                return dict(self.pulls[name])
            self.pulls[name] = {"name": name, "state": "pulling", "status": "starting", "completed": 0, "total": None,
                                "error": None}
            first = dict(self.pulls[name])
        threading.Thread(target=self._pull, args=(name,), daemon=True).start()
        return first

    def _pull_set(self, name: str, **kw) -> None:
        with self._mine:
            self.pulls[name] = {**self.pulls[name], **kw}

    def _pull(self, name: str) -> None:
        body = json.dumps({"model": name, "name": name, "stream": True}).encode()
        req = urllib.request.Request(self.url + "/api/pull", data=body, headers={"Content-Type": "application/json"})
        totals: dict[str, int] = {}
        done: dict[str, int] = {}
        try:
            with _LOCAL.open(req, timeout=300) as r:
                for raw in r:
                    if self._stopped.is_set():
                        return self._pull_set(name, state="failed", error="Stopped before the download finished.")
                    line = json.loads(raw)
                    if line.get("error"):
                        said = f"Ollama: {line['error']}"
                        if name.startswith("hf.co/") and "file does not exist" in str(line["error"]):
                            # seen with unsloth/Qwen3.8-27B-GGUF:Q4_K_M (2026-12): its listing names a file the Hub
                            # answers 404 for, while other sizes of the same repository download
                            said += (". Hugging Face's listing for this size can name a file it does not serve;"
                                     " another size of the same model may download.")
                        return self._pull_set(name, state="failed", error=said)
                    key = line.get("digest") or line.get("status") or ""
                    if line.get("total"):
                        totals[key], done[key] = int(line["total"]), int(line.get("completed") or 0)
                    state = "done" if line.get("status") == "success" else "pulling"
                    if state == "done":
                        self._pull_set(name, status="checking that it can call tools")
                        self._check(name)
                        self.refresh()      # listed first, so a page that sees "done" also sees the model
                    self._pull_set(name, state=state, status=line.get("status") or "", total=sum(totals.values()) or None,
                                   completed=sum(done.values()))
                    if state == "done":
                        return
            self._pull_set(name, state="failed", error="The download ended before it finished.")
        except urllib.error.HTTPError as e:
            try:
                said = json.loads(e.read().decode()).get("error") or f"HTTP {e.code}"
            except ValueError:
                said = f"HTTP {e.code}"
            self._pull_set(name, state="failed", error=f"Ollama: {said}")
        except (OSError, ValueError) as e:
            self._pull_set(name, state="failed", error=f"The download stopped (error id {log_error('remote pull', e)}).")

    def stop(self) -> None:
        self._stopped.set()
        self._kill()
        models.unregister(self.host)
        self.state = "stopped"
        with _LOCK:
            _ALL.pop(self.id, None)


def serve(host: str, gpu, folder: str | None = None, *, ssh: str = "ssh") -> Served:
    """The Ollama serving on `host`, if it runs on `gpu` (one number or several), or a new one, started. Other GPUs of
    a machine already serving are a ValueError with the sentence to show."""
    gpus = models.gpu_list(gpu)
    with _LOCK:
        for s in _ALL.values():
            if s.host == host and s.alive():
                if s.gpus == gpus:
                    return s
                raise ValueError(f"{host} is already serving models on {models.gpu_words(s.gpus)}. Stop that first: one Ollama per "
                                 f"machine keeps each model's name pointing at one place.")
        _refuse_if_used(host)
        _forget_ended(host)
        s = Served(host, gpu, folder, ssh=ssh)
        _ALL[s.id] = s
    s.start()
    return s


GGUF_REPO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")
QUANT = re.compile(r"^[A-Za-z0-9_]{1,20}$")
TIMEOUT_HERE = 1800       # llama-server downloads the file before it answers


class LocalServed:
    """llama.cpp's llama-server on this computer, serving one GGUF pick: it downloads the file, then answers. Same
    as_dict() as Served, so the page and stop treat both alike. It ends when this console ends."""

    def __init__(self, gguf: str, quant: str, exe: str):
        self.id = secrets.token_hex(6)
        self.host, self.gpu, self.gguf, self.quant, self.exe = "here", 0, gguf, quant, exe
        base = gguf.rsplit("/", 1)[1]
        self.alias = f"{base[:-5] if base.lower().endswith('-gguf') else base}:{quant}"
        self.url: str | None = None
        self.error: str | None = None
        self.state = "connecting"
        self.tools = "checking"
        self.proc: subprocess.Popen | None = None
        self._tail: list[str] = []
        self._stopped = threading.Event()

    def alive(self) -> bool:
        return self.state in ("connecting", "ready") and (self.proc is None or self.proc.poll() is None)

    def as_dict(self) -> dict:
        step = {"id": "start", "label": f"Starting llama.cpp with {self.gguf}:{self.quant}",
                "state": {"connecting": "doing", "ready": "done"}.get(self.state, "failed"),
                "detail": self._tail[-1] if self._tail and self.state == "connecting" else ""}
        return {"id": self.id, "host": "here", "gpu": {"index": 0, "name": "This computer"}, "folder": None,
                "url": self.url, "error": self.error, "state": self.state, "steps": [step],
                "models": [{"name": self.alias, "size": None, "tools": self.tools}], "pulls": {}}

    def start(self) -> None:
        port = _free_port(FIRST_PORT)
        self.url = f"http://127.0.0.1:{port}"
        self.proc = subprocess.Popen([self.exe, "-hf", f"{self.gguf}:{self.quant}", "--alias", self.alias, "--jinja",
                                      "-c", "32768", "--parallel", "1", "--host", "127.0.0.1", "--port", str(port)],
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                     text=True, start_new_session=True)
        threading.Thread(target=self._drain, daemon=True).start()
        threading.Thread(target=self._run, daemon=True).start()

    def _drain(self) -> None:
        for line in self.proc.stderr:
            if line.strip():
                self._tail = (self._tail + [line.strip()[:200]])[-20:]

    def _fail(self, why: str) -> None:
        if not self._stopped.is_set():
            self.error, self.state = why, "failed"
        self._kill()

    def _run(self) -> None:
        deadline = time.time() + TIMEOUT_HERE
        while not self._stopped.is_set():
            if self.proc.poll() is not None:
                return self._fail("llama.cpp stopped: " + (self._tail[-1] if self._tail else "no reason given"))
            try:
                _get_json(self.url + "/v1/models", timeout=3)
                break
            except (OSError, ValueError):
                if time.time() > deadline:
                    return self._fail("llama.cpp did not answer within 30 minutes.")
                time.sleep(1)
        if self._stopped.is_set():
            return
        said = tool_check(self.url + "/v1", self.alias)
        self.tools = "ok" if said is None else said
        if said:
            return self._fail(said)
        models.register("here", self.url + "/v1", [self.alias])
        self.state = "ready"
        threading.Thread(target=self._watch, daemon=True).start()

    def _watch(self) -> None:
        self.proc.wait()
        if not self._stopped.is_set():
            models.unregister("here")
            self.error, self.state = "llama.cpp stopped on its own.", "dropped"

    def _kill(self) -> None:
        p = self.proc
        if p and p.poll() is None:
            try:
                os.killpg(p.pid, signal.SIGTERM)
                p.wait(timeout=10)
            except (OSError, subprocess.TimeoutExpired):
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except OSError:
                    pass
                p.wait(timeout=5)

    def stop(self) -> None:
        self._stopped.set()
        self._kill()
        if self.state == "ready":
            models.unregister("here")
        self.state = "stopped"
        with _LOCK:
            _ALL.pop(self.id, None)


def serve_here(gguf: str, quant: str, *, exe: str | None = None) -> LocalServed:
    """A GGUF pick served on this computer with llama.cpp. One served model here at a time."""
    if not GGUF_REPO.match(gguf or "") or ".." in gguf or not QUANT.match(quant or ""):
        raise ValueError("That is not a Hugging Face GGUF repository and quantization (for example "
                         "unsloth/Qwen2.5-Coder-7B-Instruct-GGUF and Q4_K_M).")
    exe = exe or shutil.which("llama-server")
    if not exe:
        raise ValueError("Install llama.cpp (brew install llama.cpp) to serve a model on this computer.")
    with _LOCK:
        if any(s.host == "here" and s.alive() for s in _ALL.values()):
            raise ValueError("Stop the model served on this computer first.")
        _refuse_if_used("here")
        _forget_ended("here")
        s = LocalServed(gguf, quant, exe)
        _ALL[s.id] = s
    s.start()
    return s


# One served model per machine, whichever way it is served: machine.py adds its own check (a model a job serves).
USED_CHECKS: list = []


def _refuse_if_used(host: str) -> None:
    if any(check(host) for check in USED_CHECKS):
        where = "this computer" if host == "here" else host
        raise ValueError(f"Stop using the model a job of yours serves on {where} first.")


def _forget_ended(host: str) -> None:
    """A new start replaces what failed or dropped there before (the caller holds _LOCK)."""
    for sid in [sid for sid, s in _ALL.items() if s.host == host and not s.alive()]:
        _ALL.pop(sid)


def serving(host: str) -> bool:
    return any(s.host == host and s.alive() for s in list(_ALL.values()))


def live() -> list[dict]:
    return [s.as_dict() for s in list(_ALL.values()) if s.alive()]


def shown() -> list[dict]:
    """What the page shows: everything serving or starting, and what failed or dropped since, with its reason, until
    it is served again or dismissed (Stop)."""
    return [s.as_dict() for s in list(_ALL.values()) if s.state in ("connecting", "ready", "failed", "dropped")]


def get(sid: str) -> Served | None:
    return _ALL.get(sid)


def stop_all() -> None:
    for s in list(_ALL.values()):
        s.stop()


def _fetch_manifest(url: str) -> dict:
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.docker.distribution.manifest.v2+json"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())


def registry_size(name: str, fetch=_fetch_manifest) -> int | None:
    """Bytes to download for `name`: the sum of its layers in the Ollama registry. None when the registry does not
    say (an unknown name, a model from elsewhere, no network)."""
    if not model_name_ok(name):
        return None
    base, _, tag = name.partition(":")
    if base.count("/") > 1:
        return None
    path = base if "/" in base else f"library/{base}"
    try:
        layers = fetch(f"https://registry.ollama.ai/v2/{path}/manifests/{tag or 'latest'}").get("layers")
        return sum(int(x["size"]) for x in layers) if isinstance(layers, list) and layers else None
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None
