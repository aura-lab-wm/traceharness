"""Models that fit a machine (docs/REMOTE.md), from llmfit (github.com/AlexsJones/llmfit, MIT) run on that machine.

llmfit is pinned to one release. On the machine it is used from the PATH when that is the same version, else downloaded
once into ~/.traceharness-remote/tools/ and checked against the SHA-256 kept here (not the .sha256 file beside it).
Its JSON is read by field name; a missing field is an error, not a guess."""
from __future__ import annotations

import json
import subprocess

from traceharness.remote.machine import HERE, _cmd, _last_json

LLMFIT = {
    "version": "1.1.22",
    "base": "https://github.com/AlexsJones/llmfit/releases/download/v1.1.22",
    "sha256": {
        "aarch64-apple-darwin": "c52127f8373a86549a299dde2c1a48a132c77eb90abfe9ab09ebefaa161b433c",
        "x86_64-unknown-linux-musl": "c92cafcf4edf214642ea141111e16091cf3c160767f16ea6bbb6d3772f709483",
        "aarch64-unknown-linux-musl": "68d8714586a9a48b254630a83e2eb7cbcc6d63b32cb11769f2d54e8917325af5",
    },
}

# browser use and computer use agents read screenshots, so they need a model that sees and calls tools. A coding
# agent needs one that calls tools: llmfit's own "coding" filing leaves out the general models most agents run on,
# so it is not asked for; models filed under Coding are put first instead (_read)
FIELDS = {
    "coding": ["--capability", "tool_use"],
    "browser": ["--capability", "vision,tool_use"],
    "computer": ["--capability", "vision,tool_use"],
}
# both serving engines (Ollama, llama.cpp) load GGUF files; a 32k context with one request at a time. Every model
# that fits is asked for: a maker's own model can rank below hundreds of remixes of it, and a short list cuts it off
COMMON = ["--json", "--codes", "recommend", "-n", "100000", "--max-context", "32768", "--force-runtime", "llamacpp",
          "--no-dashboard"]
# makers who publish their own base models; anything else is a fine-tune or a remix of one, shown folded on the page
ORIGINALS = {"qwen", "google", "meta-llama", "mistralai", "microsoft", "deepseek-ai", "ibm-granite", "nvidia", "openai",
             "zai-org", "moonshotai", "allenai", "huggingfacetb", "bigcode", "codellama", "tiiuae", "01-ai", "baidu",
             "tencent", "internlm", "openbmb", "stepfun-ai", "minimaxai", "xiaomimimo", "ai21labs", "cohereforai"}
FIELDS_READ = ("name", "provider", "parameter_count", "best_quant", "memory_required_gb", "fit_level", "estimated_tps",
               "ollama_name", "gguf_sources", "installed", "category", "capability_ids")

# argv: version, release URL, {target: sha256} as JSON, then llmfit's own arguments. Prints one JSON line.
FIT_SCRIPT = r"""
import hashlib, json, os, platform, shutil, subprocess, sys, tarfile, tempfile, urllib.request
version, base, shas, args = sys.argv[1], sys.argv[2], json.loads(sys.argv[3]), sys.argv[4:]
os.umask(0o077)

def say(error):
    print(json.dumps({"error": error}))
    sys.exit(0)

def same_version(exe):
    try:
        r = subprocess.run([exe, "--version"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           universal_newlines=True, timeout=20)
        return r.stdout.strip() == "llmfit " + version
    except (OSError, subprocess.TimeoutExpired):
        return False

target = {("Linux", "x86_64"): "x86_64-unknown-linux-musl", ("Linux", "aarch64"): "aarch64-unknown-linux-musl",
          ("Darwin", "arm64"): "aarch64-apple-darwin"}.get((platform.system(), platform.machine()))
exe = shutil.which("llmfit")
if not (exe and same_version(exe)):
    folder = os.path.join(os.path.realpath(os.path.expanduser("~")), ".traceharness-remote", "tools", "llmfit-v" + version)
    exe = os.path.join(folder, "llmfit")
    if not (os.path.isfile(exe) and same_version(exe)):
        if target is None:
            say("llmfit has no build for this machine (%s %s)." % (platform.system(), platform.machine()))
        name = "llmfit-v%s-%s.tar.gz" % (version, target)
        try:
            data = urllib.request.urlopen(base + "/" + name, timeout=60).read()
        except Exception as e:
            say("Could not download llmfit: %s" % e)
        if hashlib.sha256(data).hexdigest() != shas.get(target):
            say("The llmfit download did not match its known checksum, so it was not used.")
        os.makedirs(folder, mode=0o700, exist_ok=True)
        os.chmod(folder, 0o700)
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            path = os.path.join(tmp, name)
            with open(path, "wb") as f:
                f.write(data)
            with tarfile.open(path) as t:
                member = next((m for m in t.getmembers() if m.isfile() and os.path.basename(m.name) == "llmfit"), None)
                if member is None:
                    say("The llmfit download has no llmfit in it.")
                part = exe + ".part"
                with t.extractfile(member) as src, open(part, "wb") as dst:
                    shutil.copyfileobj(src, dst)
            os.chmod(part, 0o700)
            os.replace(part, exe)
try:
    r = subprocess.run([exe] + args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True,
                       timeout=180)
except (OSError, subprocess.TimeoutExpired) as e:
    say("llmfit did not run: %s" % e)
if r.returncode != 0:
    say("llmfit failed: %s" % ((r.stderr or "").strip().splitlines() or ["no reason given"])[-1])
try:
    out = json.loads(r.stdout)
except ValueError:
    say("llmfit gave an answer TraceHarness could not read.")
# thousands fit; only a model with an Ollama name or a GGUF file can be served, so only those travel back
if isinstance(out, dict) and isinstance(out.get("models"), list):
    out["models"] = [m for m in out["models"] if not isinstance(m, dict) or m.get("ollama_name") or any(
        isinstance(g, dict) and g.get("repo") for g in m.get("gguf_sources") or [])]
print(json.dumps(out))
"""


def _read(text: str, free_gb: float, field: str | None = None) -> tuple[list[dict] | None, str | None]:
    """(picks, None), or (None, why) in a sentence of our own."""
    try:
        raw = json.loads(text)
    except ValueError:
        try:
            raw = _last_json(text)      # a login banner before the line
        except ValueError:
            return None, "llmfit gave an answer TraceHarness could not read."
    if isinstance(raw.get("error"), str):
        return None, raw["error"][:300]
    if not isinstance(raw.get("models"), list):
        return None, "llmfit's output changed: no models"
    picks = []
    for m in raw["models"]:
        missing = next((key for key in FIELDS_READ if key not in m), None)
        if missing:
            return None, f"llmfit's output changed: no {missing}"
        if not isinstance(m["memory_required_gb"], (int, float)) or not isinstance(m["name"], str):
            return None, "llmfit's output changed: a pick has no name or no memory need"
        gguf = next((g.get("repo") for g in m["gguf_sources"] or [] if isinstance(g, dict) and g.get("repo")), None)
        if not (m["ollama_name"] or gguf):
            continue
        need = float(m["memory_required_gb"])
        picks.append({"name": m["name"], "provider": m["provider"], "params": m["parameter_count"],
                      "quant": m["best_quant"], "need_gb": need, "fit": m["fit_level"], "tps": m["estimated_tps"],
                      "ollama": m["ollama_name"] or None, "gguf": gguf, "installed": bool(m["installed"]),
                      "now": need <= free_gb, "original": m["name"].split("/")[0].lower() in ORIGINALS,
                      "coding": m["category"] == "Coding",
                      "pictures": isinstance(m["capability_ids"], list) and "vision" in m["capability_ids"]})
    # stable: llmfit's order within each group. On the coding tab, models filed under Coding lead their group
    return sorted(picks, key=lambda p: (not p["original"], field == "coding" and not p["coding"])), None


def parse_picks(text: str, free_gb: float, field: str | None = None) -> list[dict]:
    """The picks that can be served (an Ollama name or a GGUF file), models from their makers first, then in llmfit's
    order. `now`: fits the free memory without stopping anything."""
    picks, why = _read(text, free_gb, field)
    if why:
        raise ValueError(why)
    return picks


def picks(host: str, field: str, *, free_gb: float, mine_gb: float = 0, ssh: str = "ssh") -> dict:
    """{picks, free_gb} for one GPU's free memory, counting the memory your own jobs there would give back, or
    {error: sentence}."""
    room = free_gb + mine_gb
    if room < 1:
        return {"picks": [], "free_gb": free_gb}
    args = [*COMMON, *FIELDS[field], "--memory", f"{int(room * 1024)}M"]
    script_args = [LLMFIT["version"], LLMFIT["base"], json.dumps(LLMFIT["sha256"]), *args]
    try:
        r = subprocess.run(_cmd(host, ssh, FIT_SCRIPT, *script_args), capture_output=True, text=True, timeout=300,
                           stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"error": f"{host} did not finish finding models within 5 minutes."}
    if r.returncode != 0:
        from traceharness.remote.connect import _said
        return {"error": _said(host, r.stderr, r.returncode)}
    found, why = _read(r.stdout, free_gb, field)
    if why:
        return {"error": f"{host if host != HERE else 'This computer'}: {why}"}
    return {"picks": found, "free_gb": free_gb}
