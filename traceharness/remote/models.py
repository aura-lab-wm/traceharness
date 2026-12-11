"""Models served on another machine (docs/REMOTE.md): which `<machine>/<model>` ids this console can run right now, and
where. Filled by a served Ollama once its tunnel answers; emptied when it stops.

Also the two ssh commands behind it: the probe (GPUs, Ollama, a models folder, a free port) and the watchdog that runs
`ollama serve` on one GPU there for as long as this console keeps talking to it."""
from __future__ import annotations

import json
import re
import threading

from traceharness.remote.ssh import NAME, _remote, ssh_args

READY_LINE = "traceharness ollama ready"

_LOCK = threading.Lock()
_SERVED: dict[str, dict] = {}
_KNOWN: set[str] = set()      # machines that served a model in this console, so a stopped one is named as stopped


def register(machine: str, base_url: str, names: list[str], api: dict[str, str] | None = None) -> None:
    """`api` maps a shown name to the name the server knows it by, when they differ (llama.cpp lists its file path)."""
    with _LOCK:
        _SERVED[machine] = {"base_url": base_url.rstrip("/"), "models": list(dict.fromkeys(names)),
                            "api": dict(api or {})}
        _KNOWN.add(machine)


def unregister(machine: str) -> None:
    with _LOCK:
        _SERVED.pop(machine, None)


def _lookup(model_id: str) -> dict | None:
    machine, _, name = (model_id or "").partition("/")
    s = _SERVED.get(machine)
    if not s or name not in s["models"]:
        return None
    return {"base_url": s["base_url"], "api_model": s.get("api", {}).get(name, name)}


def served_model(model_id: str) -> dict | None:
    """{base_url, api_model} for a `<machine>/<model>` served now, else None."""
    with _LOCK:
        return _lookup(model_id)


def stopped(model_id: str) -> bool:
    """A model of a machine that served models here earlier, not served now."""
    with _LOCK:
        return (model_id or "").partition("/")[0] in _KNOWN and _lookup(model_id) is None


def served_ids() -> list[str]:
    with _LOCK:
        return [f"{m}/{n}" for m, s in _SERVED.items() for n in s["models"]]


# Who could change the models folder? From / down to it, every folder must be the user's or root's, and none writable by
# others unless it has the sticky bit (as /scratch has). A folder someone else owns, even one named after the user,
# would let them swap the model files Ollama loads. Parts not made yet are fine: they will be the user's.
OURS = r"""
import os, stat
def not_ours_on_the_way(target):
    uid, path = os.getuid(), os.sep
    for name in [""] + [n for n in os.path.realpath(os.path.expanduser(target)).split(os.sep) if n]:
        path = os.path.join(path, name) if name else os.sep
        if not os.path.lexists(path):
            return None
        st = os.lstat(path)
        if st.st_uid not in (uid, 0) or (st.st_mode & 0o022 and not st.st_mode & stat.S_ISVTX):
            return path
    return None

def can_make(target):
    if not_ours_on_the_way(target):
        return False
    probe = os.path.realpath(os.path.expanduser(target))
    while not os.path.exists(probe) and os.path.dirname(probe) != probe:
        probe = os.path.dirname(probe)
    return os.access(probe, os.W_OK)
"""

# One JSON line. argv[1] (tests only) stands in for /scratch.
GPU_PROBE = OURS + r"""
import json, pwd, shutil, socket, subprocess, sys
scratch = sys.argv[1] if len(sys.argv) > 1 else "/scratch"
smi = None
exe = shutil.which("nvidia-smi")
if exe:
    try:
        r = subprocess.run([exe, "--query-gpu=index,name,memory.total,memory.used,utilization.gpu",
                            "--format=csv,noheader,nounits"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           universal_newlines=True, timeout=20)
        smi = r.stdout.strip()
    except (OSError, subprocess.TimeoutExpired) as e:
        smi = "nvidia-smi did not answer: %s" % e
user = pwd.getpwuid(os.getuid()).pw_name
home = os.path.join(os.path.realpath(os.path.expanduser("~")), ".traceharness-remote", "models")
# the big shared disk when a folder of the user's own can be made there, else the home folder
choices = [os.path.join(scratch, user, "traceharness-models"), os.path.join(scratch, "traceharness-" + user)]
models = os.path.realpath(next((c for c in choices if os.path.isdir(scratch) and can_make(c)), home))
s = socket.socket()
s.bind(("127.0.0.1", 0))
port = s.getsockname()[1]
s.close()
print(json.dumps({"smi": smi, "ollama": shutil.which("ollama") or "", "models_dir": models, "port": port}))
"""

# Runs `ollama serve` on one GPU, says READY_LINE once it answers, and stops it (and the runners it started) when this
# console goes quiet: input closed, or nothing on it for 60 s (argv[4] in tests). Ollama's own log stays in the folder.
WATCH = OURS + r"""
import select, shutil, signal, subprocess, sys, time, urllib.request
os.umask(0o077)     # what it makes (folders on the way, the log, the models) stays the user's alone
# resolved once: a link on the way is followed now and never again, so whoever owns it cannot repoint it later
gpu, port, folder = sys.argv[1], int(sys.argv[2]), os.path.realpath(os.path.expanduser(sys.argv[3]))
silence = float(sys.argv[4]) if len(sys.argv) > 4 else 60.0
exe = shutil.which("ollama")
if not exe:
    sys.stderr.write("Ollama is not installed on this machine (no ollama on the PATH).\n")
    sys.exit(1)

def refuse_unless_ours():
    bad = not_ours_on_the_way(folder)
    if bad:
        sys.stderr.write("%s is a folder other users can change, so TraceHarness will not keep models under it. "
                         "Pick a models folder of your own.\n" % bad)
        sys.exit(1)

refuse_unless_ours()
try:
    os.makedirs(folder, mode=0o700, exist_ok=True)
except OSError as e:
    sys.stderr.write("Cannot make the models folder %s: %s.\n" % (folder, e.strerror or e))
    sys.exit(1)
if os.path.realpath(folder) != folder:
    sys.stderr.write("%s turned into a link while it was being made, so TraceHarness will not keep models there. "
                     "Pick a models folder of your own.\n" % folder)
    sys.exit(1)
refuse_unless_ours()
log_path = os.path.join(folder, "ollama.log")
# CUDA counts the fastest card first unless told otherwise; nvidia-smi, and so the GPU picked, counts by PCI bus
# a 32k context and one request at a time: what "fits" was worked out for, and runs on one model queue
env = dict(os.environ, CUDA_VISIBLE_DEVICES=gpu, CUDA_DEVICE_ORDER="PCI_BUS_ID", OLLAMA_HOST="127.0.0.1:%d" % port,
           OLLAMA_MODELS=folder, OLLAMA_CONTEXT_LENGTH="32768", OLLAMA_NUM_PARALLEL="1")

def die_with_watch():
    # Linux: if this watchdog is killed outright, Ollama gets SIGTERM instead of holding the GPU on its own
    try:
        import ctypes
        ctypes.CDLL(None).prctl(1, signal.SIGTERM)   # PR_SET_PDEATHSIG
    except Exception:
        pass

with open(log_path, "w") as log:
    p = subprocess.Popen([exe, "serve"], env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                         start_new_session=True, preexec_fn=die_with_watch if sys.platform.startswith("linux") else None)

def stop():
    for sig, wait in ((signal.SIGTERM, 10), (signal.SIGKILL, None)):
        try:
            os.killpg(p.pid, sig)
        except ProcessLookupError:
            pass
        try:
            p.wait(wait)
            return
        except subprocess.TimeoutExpired:
            pass

def tail():
    try:
        with open(log_path, errors="replace") as f:
            return "".join(f.readlines()[-15:])
    except OSError:
        return ""

def on_signal(*_):
    stop()
    sys.exit(0)

for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
    signal.signal(sig, on_signal)
local = urllib.request.build_opener(urllib.request.ProxyHandler({}))
deadline = time.time() + 120
while True:
    if p.poll() is not None:
        sys.stderr.write("Ollama stopped as it started:\n" + tail())
        sys.exit(1)
    try:
        local.open("http://127.0.0.1:%d/api/version" % port, timeout=2).close()
        break
    except Exception:
        pass
    if time.time() > deadline:
        stop()
        sys.stderr.write("Ollama did not answer within 2 minutes:\n" + tail())
        sys.exit(1)
    time.sleep(0.3)
sys.stdout.write("@READY@\n")
sys.stdout.flush()
fd, last = sys.stdin.fileno(), time.time()
while p.poll() is None:
    ready, _, _ = select.select([fd], [], [], 1)
    if ready:
        if not os.read(fd, 4096):
            break
        last = time.time()
    elif time.time() - last > silence:
        break
died = p.poll() is not None
stop()
if died:
    sys.stderr.write("Ollama stopped:\n" + tail())
    sys.exit(1)
""".replace("@READY@", READY_LINE)

NO_SMI = "This machine has no nvidia-smi, so no GPU could be found there."
NO_GPU = ("No GPU is visible to your login on this machine. A machine that lends GPUs through a queue or a lease is "
          "not supported yet.")


def _int(text: str) -> int | None:
    return int(text) if re.fullmatch(r"\d+", text) else None


def parse_probe(text: str) -> dict:
    """{gpus: [{index, name, total_mib, used_mib, free_mib, util}], ollama, models_dir, port, no_gpu} from the probe's
    answer (a login banner before it is skipped). no_gpu is a sentence when no GPU was found, else None."""
    line = next((x for x in reversed((text or "").splitlines()) if x.startswith("{")), None)
    if line is None:
        raise ValueError("the machine gave no answer TraceHarness could read")
    raw = json.loads(line)
    gpus = []
    for row in (raw.get("smi") or "").splitlines():
        parts = [x.strip() for x in row.split(",")]
        if len(parts) < 5 or _int(parts[0]) is None:
            continue
        total, used, util = (_int(x) for x in parts[-3:])
        gpus.append({"index": int(parts[0]), "name": ",".join(parts[1:-3]), "total_mib": total, "used_mib": used,
                     "free_mib": total - used if total is not None and used is not None else None, "util": util})
    no_gpu = None if gpus else (NO_SMI if raw.get("smi") is None else NO_GPU)
    return {"gpus": gpus, "ollama": bool(raw.get("ollama")), "models_dir": str(raw.get("models_dir") or ""),
            "port": int(raw["port"]), "no_gpu": no_gpu}


def probe_args(host: str, ssh: str = "ssh") -> list[str]:
    return [*ssh_args(host, ssh), _remote("python3", "-c", GPU_PROBE)]


def _port(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 1024 <= value <= 65535


MAX_GPUS = 16


def gpu_list(gpu) -> list[int]:
    """One GPU number or several, as a sorted list without repeats; anything else is a ValueError."""
    many = gpu if isinstance(gpu, (list, tuple)) else [gpu]
    if not 0 < len(many) <= MAX_GPUS or any(isinstance(g, bool) or not isinstance(g, int) or not 0 <= g < 64 for g in many):
        raise ValueError(f"not a GPU number: {gpu!r}")
    return sorted(set(many))


def gpu_words(gpus: list[int]) -> str:
    """"GPU 1", "GPUs 0 and 1", "GPUs 0, 1 and 2"."""
    if len(gpus) == 1:
        return f"GPU {gpus[0]}"
    return "GPUs " + ", ".join(map(str, gpus[:-1])) + f" and {gpus[-1]}"


def serve_args(host: str, gpu, folder: str, remote_port: int, local_port: int, ssh: str = "ssh") -> list[str]:
    """One ssh process: WATCH runs Ollama on GPU `gpu` (one number or several) there, on 127.0.0.1:<remote_port>, with
    its models in `folder`, and 127.0.0.1:<local_port> here reaches it. Several GPUs are one Ollama that sees them all:
    it splits a model across them when one card is too small."""
    if not isinstance(host, str) or not NAME.fullmatch(host):
        raise ValueError(f"not a machine name: {host!r}")
    gpus = gpu_list(gpu)
    if not (_port(remote_port) and _port(local_port)):
        raise ValueError("ports must be numbers from 1024 to 65535")
    if not isinstance(folder, str) or not folder.strip() or len(folder) > 1024 or re.search(r"[\x00-\x1f]", folder):
        raise ValueError("the models folder must be one line of text")
    forward = ("-o", "ExitOnForwardFailure=yes", "-L", f"127.0.0.1:{local_port}:127.0.0.1:{remote_port}")
    return [*ssh_args(host, ssh, forward), _remote("python3", "-c", WATCH, ",".join(map(str, gpus)), str(remote_port), folder)]
