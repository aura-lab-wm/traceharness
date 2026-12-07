"""Step screenshots of computer-use runs: image sizes, click points, what the importers write, and the route
that serves the pictures.

Everything here is built in a temp folder: an OSWorld task with tiny 1920x1080 PNG headers (Claude agent, so its
1280x720 clicks are scaled up), a pyautogui task (absolute pixels, not scaled), and Holo4-style webp files.
"""
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest
import zlib

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi.testclient import TestClient                           # noqa: E402

from traceharness.backend import importers as I                     # noqa: E402
from traceharness.backend import metrics as M                       # noqa: E402
from traceharness.backend.app import app                            # noqa: E402
from traceharness.backend.importers import screens                  # noqa: E402

TASK = "00000000-0000-4000-8000-0000000051de"


def png(path, w, h):
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IEND", b""))


def webp_vp8x(path, w, h):
    body = b"VP8X" + struct.pack("<I", 10) + b"\x00\x00\x00\x00" + (w - 1).to_bytes(3, "little") + (h - 1).to_bytes(3, "little")
    with open(path, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", 4 + len(body)) + b"WEBP" + body)


def webp_vp8l(path, w, h):
    bits = (w - 1) | ((h - 1) << 14)
    body = b"VP8L" + struct.pack("<I", 5) + b"\x2f" + struct.pack("<I", bits)
    with open(path, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", 4 + len(body)) + b"WEBP" + body)


def jpeg(path, w, h):
    sof = b"\xff\xc0" + struct.pack(">HBHH", 11, 8, h, w) + b"\x01\x01\x11\x00"
    with open(path, "wb") as f:
        f.write(b"\xff\xd8" + b"\xff\xe0" + struct.pack(">H", 4) + b"JF" + sof + b"\xff\xd9")


def line(n, action, shot):
    return json.dumps({"step_num": n, "action_timestamp": f"20260101@1000{n:02d}000000", "action": action,
                       "response": f"step {n}", "reward": 0, "done": False, "info": {}, "screenshot_file": shot})


class TestImageSize(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def test_each_format(self):
        cases = [(png, "a.png", (1920, 1080)), (webp_vp8x, "b.webp", (1280, 720)), (webp_vp8l, "c.webp", (1000, 600)),
                 (jpeg, "d.jpg", (800, 450))]
        for make, name, size in cases:
            with self.subTest(name=name):
                p = os.path.join(self.d, name)
                make(p, *size)
                self.assertEqual(tuple(screens.image_size(p)), size)

    def test_unreadable(self):
        p = os.path.join(self.d, "x.png")
        with open(p, "wb") as f:
            f.write(b"not an image")
        self.assertIsNone(screens.image_size(p))
        self.assertIsNone(screens.image_size(os.path.join(self.d, "missing.png")))


class TestPoints(unittest.TestCase):
    def test_pyautogui(self):
        self.assertEqual(screens.pyautogui_point("import pyautogui\npyautogui.click(1890, 139.5)"), {"x": 1890.0, "y": 139.5})
        self.assertEqual(screens.pyautogui_point("pyautogui.moveTo(x=10, y=20); pyautogui.click()"), {"x": 10.0, "y": 20.0})
        self.assertIsNone(screens.pyautogui_point("pyautogui.typewrite('hi')"))
        self.assertIsNone(screens.pyautogui_point(None))

    def test_scaled(self):
        self.assertEqual(screens.scaled({"x": 640, "y": 360}, 1.5, 1.5), {"x": 960.0, "y": 540.0})
        self.assertIsNone(screens.scaled(None, 2, 2))

    def test_screen_needs_a_picture(self):
        self.assertIsNone(screens.screen(None, None, (10, 10), {"x": 1, "y": 1}))
        s = screens.screen(None, "b.png", (1920, 1080), {"x": 1, "y": 2}, target="OK button")
        self.assertEqual(s, {"before": None, "after": "b.png", "click": {"x": 1, "y": 2}, "drag_from": None,
                             "image": [1920, 1080], "target": "OK button", "recorded": None, "action": None,
                             "after_later_steps": 0, "step_calls": 1, "before_step": None})

    def test_grid(self):
        self.assertEqual(screens.grid_of("Pointer tools take integer coordinates on a 0-1000 grid over the screenshot."), 1000)
        self.assertEqual(screens.grid_of("coordinates on a 0 to 999 grid"), 999)
        self.assertIsNone(screens.grid_of("Click at pixel coordinates."))
        self.assertIsNone(screens.grid_of(None))

    def test_pointer_action(self):
        cases = {("computer.left_click", None): "click", ("computer.scroll", None): "scroll",
                 ("computer.triple_click", None): "triple-click", ("computer.right_click", None): "right-click",
                 ("computer.left_click_drag", None): "drag", ("computer.mouse_move", None): "move",
                 ("click_desktop", "left"): "click", ("click_desktop", "right"): "right-click",
                 ("double_click_desktop", None): "double-click", ("write_at_desktop", None): "type",
                 ("move_to_desktop", None): "move", ("zoom_desktop", None): "zoom", ("drag_to_desktop", None): "drag",
                 ("doubleClick", None): "double-click", ("moveTo", None): "move", ("dragTo", None): "drag",
                 ("mouseDown", None): "press", ("mouseUp", None): "release", ("click", None): "click",
                 ("frobnicate", None): "point", (None, None): "point"}
        for (name, button), want in cases.items():
            with self.subTest(name=name, button=button):
                self.assertEqual(screens.pointer_action(name, button), want)
        self.assertEqual(screens.pyautogui_call("pyautogui.moveTo(1, 2)\npyautogui.click()"), "moveTo")
        self.assertIsNone(screens.pyautogui_call("pyautogui.press('a')"))

    def test_point_of(self):
        self.assertEqual(screens.point_of([3, 4.5]), {"x": 3.0, "y": 4.5})
        for bad in (None, [1], [1, 2, 3], ["a", 2], [True, 2], "1,2"):
            self.assertIsNone(screens.point_of(bad), bad)

    def test_name_rule(self):
        for ok in ("step0001.png", "a_b-c.webp", "x.jpeg"):
            self.assertTrue(screens.NAME_RE.match(ok), ok)
        for bad in ("../x.png", ".hidden.png", "a/b.png", "x.svg", "x.png.html", ""):
            self.assertFalse(screens.NAME_RE.match(bad), bad)


class OSWorldTree:
    """results/<space>/screenshot/<model>/chrome/<task>/ with traj.jsonl, result.txt and PNGs."""

    def __init__(self, root, space, rows, shots):
        self.dir = os.path.join(root, "results", space, "screenshot", "toy-model", "chrome", TASK)
        os.makedirs(self.dir)
        with open(os.path.join(self.dir, "traj.jsonl"), "w") as f:
            f.write("\n".join(rows) + "\n")
        with open(os.path.join(self.dir, "result.txt"), "w") as f:
            f.write("1.0\n")
        for s in shots:
            png(os.path.join(self.dir, s), 1920, 1080)


def _import(src, runs):
    r = I.import_path(src, "shots", runs_root=runs)
    out = os.path.join(runs, "shots")
    with open(os.path.join(out, "index.jsonl")) as f:
        run_ids = [json.loads(x)["run_id"] for x in f if x.strip()]
    return r, out, run_ids


def _tool_screens(run_dir):
    with open(os.path.join(run_dir, "ledger.jsonl")) as f:
        spans = [json.loads(x) for x in f if x.strip()]
    return [s.get("screen") for s in spans if s.get("span") == "execute_tool"]


class TestOSWorldImport(unittest.TestCase):
    def setUp(self):
        self.src = tempfile.mkdtemp()
        self.runs = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.src, ignore_errors=True)
        shutil.rmtree(self.runs, ignore_errors=True)

    def test_claude_clicks_are_scaled_to_the_picture(self):
        act = lambda inp: repr({"name": "computer", "input": inp, "id": "t", "action_type": "tool_use", "command": "pyautogui.click(1, 2)\n"})
        rows = [line(1, act({"action": "left_click", "coordinate": [640, 360]}), "step_1.png"),
                line(2, act({"action": "type", "text": "dark"}), "step_2.png"),
                line(3, act({"action": "left_click_drag", "start_coordinate": [0, 0], "coordinate": [1280, 720]}), "step_3.png")]
        OSWorldTree(self.src, "claude_computer_use", rows, ["step_1.png", "step_2.png", "step_3.png"])
        _r, out, ids = _import(self.src, self.runs)
        run = os.path.join(out, ids[0])
        sc = _tool_screens(run)
        self.assertEqual(len(sc), 3)
        self.assertIsNone(sc[0]["before"])                      # the first screen the model saw was never saved
        self.assertEqual(sc[0]["after"], "step0001.png")
        self.assertEqual(sc[0]["click"], {"x": 960.0, "y": 540.0})
        self.assertEqual(sc[0]["recorded"], {"x": 640.0, "y": 360.0, "space": "1280 x 720, the agent's copy of the screen"})
        self.assertEqual(sc[0]["image"], [1920, 1080])
        self.assertEqual((sc[1]["before"], sc[1]["after"], sc[1]["click"]), ("step0001.png", "step0002.png", None))
        self.assertEqual((sc[0]["action"], sc[1]["action"], sc[2]["action"]), ("click", None, "drag"))
        self.assertEqual(sc[2]["click"], {"x": 1920.0, "y": 1080.0})
        self.assertEqual(sc[2]["drag_from"], {"x": 0.0, "y": 0.0})
        self.assertEqual(sorted(os.listdir(os.path.join(run, "screens"))), ["step0001.png", "step0002.png", "step0003.png"])

    def test_pyautogui_clicks_stay_in_screen_pixels(self):
        rows = [line(1, "import pyautogui\npyautogui.click(1890, 139.5)", "step_1.png"),
                line(2, "pyautogui.typewrite('x')", "missing.png"),
                line(3, "pyautogui.press('enter')", "step_3.png")]
        OSWorldTree(self.src, "pyautogui", rows, ["step_1.png", "step_3.png"])
        _r, out, ids = _import(self.src, self.runs)
        run = os.path.join(out, ids[0])
        sc = _tool_screens(run)
        self.assertEqual(sc[0]["click"], {"x": 1890.0, "y": 139.5})
        self.assertIsNone(sc[0]["recorded"])                    # already screen pixels: nothing converted
        self.assertEqual(sc[0]["action"], "click")
        self.assertEqual(sc[1]["before"], "step0001.png")
        self.assertIsNone(sc[1]["after"])                       # its file is not there: no name that 404s
        self.assertIsNone(sc[2]["before"])                      # step 2 changed the screen and left no picture
        self.assertEqual(sc[2]["after"], "step0003.png")
        self.assertEqual(sorted(os.listdir(os.path.join(run, "screens"))), ["step0001.png", "step0003.png"])

    def test_no_pictures_no_screens_folder(self):
        rows = [line(1, "pyautogui.click(5, 5)", "step_1.png")]
        OSWorldTree(self.src, "pyautogui", rows, [])
        _r, out, ids = _import(self.src, self.runs)
        run = os.path.join(out, ids[0])
        self.assertEqual(_tool_screens(run), [None])
        self.assertFalse(os.path.exists(os.path.join(run, "screens")))


class TestLocalImage(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.out = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)
        shutil.rmtree(self.out, ignore_errors=True)

    def test_inside_and_a_picture(self):
        os.makedirs(os.path.join(self.d, "img", "r"))
        png(os.path.join(self.d, "img", "r", "a.png"), 4, 4)
        self.assertEqual(screens.local_image(self.d, "img/r/a.png"), os.path.realpath(os.path.join(self.d, "img", "r", "a.png")))

    def test_refused(self):
        png(os.path.join(self.out, "secret.png"), 4, 4)
        with open(os.path.join(self.d, "text.png"), "w") as f:
            f.write("not a picture")
        os.symlink(os.path.join(self.out, "secret.png"), os.path.join(self.d, "link.png"))
        for rel in ("../" + os.path.basename(self.out) + "/secret.png", "link.png", "text.png", "missing.png", "",
                    os.path.join(self.out, "secret.png")):
            with self.subTest(rel=rel):
                self.assertIsNone(screens.local_image(self.d, rel))


class TestHolo4Import(unittest.TestCase):
    """Bundle layout: data/t/<id>.json and img/<id>/image_NNN.webp; step i's image is the screen it acted on."""

    def setUp(self):
        self.src = tempfile.mkdtemp()
        self.runs = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.src, "data", "t"))
        os.makedirs(os.path.join(self.src, "img", "r1"))
        for i in range(2):
            webp_vp8x(os.path.join(self.src, "img", "r1", f"image_{i:03d}.webp"), 1280, 720)
        step = lambda img, call: {"image": img, "observation": "", "thought": "t", "note": "", "calls": [call], "results": [],
                                  "usage": {"prompt_tokens": 10, "completion_tokens": 2, "reasoning_tokens": 0, "cached_tokens": 0}}
        d = {"id": "chrome-1-r1", "model": "Toy", "benchmark": "OSWorld", "run": 1, "runs": 1, "task": "chrome_1",
             "instruction": "Do it.", "success": True, "score": 1.0, "duration_s": 3.0,
             "usage": {"prompt_tokens": 30, "completion_tokens": 6, "reasoning_tokens": 0, "cached_tokens": 0},
             "verifier": {"exception": None}, "system": "Pointer tools take integer coordinates on a 0-1000 grid over the screenshot.",
             "steps": [step("img/r1/image_000.webp", {"name": "click_desktop", "args": {"element": "OK button", "x": 100, "y": 50}}),
                       step("img/r1/image_001.webp", {"name": "shell", "args": {"command": "ls"}}),
                       step("img/r1/image_001.webp", {"name": "write", "args": {"text": "hi"}}),
                       step("img/r1/../../../etc/x.webp", {"name": "answer", "args": {"text": "done"}})]}
        with open(os.path.join(self.src, "data", "t", "chrome-1-r1.json"), "w") as f:
            json.dump(d, f)

    def tearDown(self):
        shutil.rmtree(self.src, ignore_errors=True)
        shutil.rmtree(self.runs, ignore_errors=True)

    def test_before_after_click_and_target(self):
        _r, out, ids = _import(self.src, self.runs)
        run = os.path.join(out, ids[0])
        sc = _tool_screens(run)
        self.assertEqual(sc[0]["before"], "step0001.webp")
        self.assertEqual(sc[0]["after"], "step0002.webp")
        self.assertEqual(sc[0]["click"], {"x": 128.0, "y": 36.0})            # 100/1000 x 1280, 50/1000 x 720
        self.assertEqual(sc[0]["recorded"], {"x": 100.0, "y": 50.0, "space": "0-1000 grid"})
        self.assertEqual(sc[0]["image"], [1280, 720])
        self.assertEqual(sc[0]["target"], "OK button")
        self.assertEqual(sc[0]["action"], "click")
        # a shell step takes no new screenshot: the next step names the same file, which is copied once and is not
        # shown as the shell step's "after"
        self.assertEqual((sc[1]["before"], sc[1]["after"], sc[1]["click"]), ("step0002.webp", None, None))
        self.assertEqual((sc[2]["before"], sc[2]["after"]), ("step0002.webp", None))
        self.assertTrue(sc[3] is None or (sc[3]["before"] is None and sc[3]["after"] is None))
        self.assertEqual(sorted(os.listdir(os.path.join(run, "screens"))), ["step0001.webp", "step0002.webp"])


class TestHolo4Pictures(unittest.TestCase):
    """Not every Holo4 image is a screen: redacted.png is a withheld one and a picture of another size is a file the
    agent opened. After is the next NEW screenshot, and says how many later steps ran before it was taken."""

    def setUp(self):
        self.src = tempfile.mkdtemp()
        self.runs = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.src, "data", "t"))
        img = os.path.join(self.src, "img", "r2")
        os.makedirs(img)
        for i in range(4):
            webp_vp8x(os.path.join(img, f"image_{i:03d}.webp"), 1280, 720)
        webp_vp8x(os.path.join(img, "photo.webp"), 1280, 769)
        png(os.path.join(img, "redacted.png"), 1280, 720)
        click = lambda x, y, el="thing": {"name": "click_desktop", "args": {"element": el, "x": x, "y": y, "button": "left"}}
        step = lambda image, *calls: {"image": f"img/r2/{image}", "observation": "", "thought": "", "note": "",
                                      "calls": list(calls), "results": [], "usage": {}}
        d = {"id": "gimp-1-r2", "model": "Toy", "benchmark": "OSWorld", "run": 1, "runs": 1, "task": "gimp_1",
             "instruction": "Do it.", "success": False, "score": 0.0, "duration_s": 3.0, "usage": {}, "verifier": {},
             "system": "Pointer tools take integer coordinates on a 0-1000 grid over the screenshot.",
             "steps": [step("image_000.webp", click(100, 50), click(200, 50)),
                       step("image_001.webp", click(300, 300)),
                       step("image_001.webp", {"name": "shell", "args": {"command": "ls"}}),
                       step("photo.webp", click(20, 500, "icon in the dock")),
                       step("image_002.webp", {"name": "drag_and_drop", "args": {"description": "move it", "x1": 100, "y1": 100, "x2": 500, "y2": 500}}),
                       step("redacted.png", click(10, 10)),
                       step("image_003.webp", click(900, 900))]}
        with open(os.path.join(self.src, "data", "t", "gimp-1-r2.json"), "w") as f:
            json.dump(d, f)

    def tearDown(self):
        shutil.rmtree(self.src, ignore_errors=True)
        shutil.rmtree(self.runs, ignore_errors=True)

    def test_pictures(self):
        _r, out, ids = _import(self.src, self.runs)
        run = os.path.join(out, ids[0])
        sc = _tool_screens(run)
        brief = [(x["before"], x["after"], x["after_later_steps"], x["step_calls"]) if x else None for x in sc]
        self.assertEqual(brief, [
            ("step0001.webp", "step0002.webp", 0, 2),      # two clicks of one step share one After
            ("step0001.webp", "step0002.webp", 0, 2),
            ("step0002.webp", "step0005.webp", 2, 1),      # no new screenshot until two more steps ran
            ("step0002.webp", "step0005.webp", 1, 1),      # the shell step
            ("step0002.webp", "step0005.webp", 0, 1),      # the opened photo is not a screen: the last screen stands
            ("step0005.webp", None, 0, 1),                 # the next picture is withheld: no After, not a later one
            (None, "step0007.webp", 0, 1),                 # chosen on a withheld screen: only an After
            ("step0007.webp", None, 0, 1)])
        # Before names the step whose screenshot it is when this step took none
        self.assertEqual([x["before_step"] if x else None for x in sc], [None, None, None, 2, 2, None, None, None])
        self.assertEqual(sc[4]["target"], "icon in the dock")
        self.assertEqual(sc[4]["image"], [1280, 720])
        self.assertEqual((sc[5]["action"], sc[5]["click"], sc[5]["drag_from"], sc[5]["target"]),
                         ("drag", {"x": 640.0, "y": 360.0}, {"x": 128.0, "y": 72.0}, "move it"))
        self.assertEqual(sorted(os.listdir(os.path.join(run, "screens"))), ["step0001.webp", "step0002.webp", "step0005.webp", "step0007.webp"])


class TestHolo4ScreenSize(TestHolo4Pictures):
    """One screen and one opened photo, two steps each: the screen is the size of the run's first picture."""

    def setUp(self):
        super().setUp()
        p = os.path.join(self.src, "data", "t", "gimp-1-r2.json")
        with open(p) as f:
            d = json.load(f)
        click = d["steps"][1]["calls"][0]
        d["steps"] = [dict(d["steps"][1], image="img/r2/image_001.webp"), dict(d["steps"][1], image="img/r2/image_001.webp"),
                      dict(d["steps"][1], image="img/r2/photo.webp", calls=[click]), dict(d["steps"][1], image="img/r2/photo.webp", calls=[click])]
        with open(p, "w") as f:
            json.dump(d, f)

    def test_pictures(self):
        for _ in range(3):
            runs = tempfile.mkdtemp()
            try:
                _r, out, ids = _import(self.src, runs)
                run = os.path.join(out, ids[0])
                self.assertEqual(os.listdir(os.path.join(run, "screens")), ["step0001.webp"])
                self.assertEqual({x["image"][1] for x in _tool_screens(run)}, {720})
            finally:
                shutil.rmtree(runs, ignore_errors=True)


class TestHolo4WithoutGrid(TestHolo4Import):
    """No grid sentence in the prompt: the numbers are taken as the picture's own pixels."""

    def setUp(self):
        super().setUp()
        p = os.path.join(self.src, "data", "t", "chrome-1-r1.json")
        with open(p) as f:
            d = json.load(f)
        d["system"] = "Click with pixel coordinates."
        with open(p, "w") as f:
            json.dump(d, f)

    def test_before_after_click_and_target(self):
        _r, out, ids = _import(self.src, self.runs)
        sc = _tool_screens(os.path.join(out, ids[0]))
        self.assertEqual((sc[0]["click"], sc[0]["recorded"]), ({"x": 100.0, "y": 50.0}, None))


class TestAgentS3Import(unittest.TestCase):
    """Agent S3 (bBoN) lines: no screenshot_file (pictures are step_<n>_<time>.png), a step_0.png first screen,
    "plan" instead of "response", times without microseconds, and code-agent hand-offs in code_agent_output."""

    def setUp(self):
        self.src = tempfile.mkdtemp()
        self.runs = tempfile.mkdtemp()
        d = os.path.join(self.src, "results_bbon", "libreoffice_calc", TASK)
        os.makedirs(d)
        line = lambda n, ts, action, **kw: json.dumps({"plan": f"plan {n}", "plan_code": "", "exec_code": action, "reflection": "",
                                                        "code_agent_output": kw.get("code"), "step_num": n, "action_timestamp": ts,
                                                        "action": action, "reward": 0, "done": False, "info": {}})
        rows = [line(1, "20251128@044301", "import time; time.sleep(2.222)",
                     code={"task_instruction": "Add a Total row", "completion_reason": "DONE", "summary": "Loaded the file with openpyxl and wrote the row."}),
                line(2, "20251128@044341", "import pyautogui; pyautogui.click(454, 245)"),
                line(3, "20251128@044420", "DONE")]
        with open(os.path.join(d, "traj.jsonl"), "w") as f:
            f.write("\n".join(rows) + "\n")
        with open(os.path.join(d, "result.txt"), "w") as f:
            f.write("1\n")
        for name in ("step_0.png", "step_1_20251128@044301.png", "step_2_20251128@044341.png"):
            png(os.path.join(d, name), 1920, 1080)

    def tearDown(self):
        shutil.rmtree(self.src, ignore_errors=True)
        shutil.rmtree(self.runs, ignore_errors=True)

    def test_import(self):
        _r, out, ids = _import(self.src, self.runs)
        run = os.path.join(out, ids[0])
        with open(os.path.join(run, "ledger.jsonl")) as f:
            spans = [json.loads(x) for x in f if x.strip()]
        tools = [x for x in spans if x.get("span") == "execute_tool"]
        self.assertEqual([t.get("native_tool") for t in tools][:2], ["code_agent", "pyautogui.click"])
        self.assertEqual(tools[0]["args"], {"command": 'code_agent: {"task": "Add a Total row"}'})
        self.assertIn("openpyxl", str(tools[0].get("result_preview")))
        sc = [t.get("screen") for t in tools]
        self.assertEqual((sc[0]["before"], sc[0]["after"], sc[0]["click"]), ("step0000.png", "step0001.png", None))
        self.assertEqual((sc[1]["before"], sc[1]["after"], sc[1]["click"]), ("step0001.png", "step0002.png", {"x": 454.0, "y": 245.0}))
        self.assertEqual(sorted(os.listdir(os.path.join(run, "screens"))), ["step0000.png", "step0001.png", "step0002.png"])
        chats = [x for x in spans if x.get("span") == "chat"]
        self.assertTrue(any("plan 2" in str(x.get("text")) for x in chats))
        with open(os.path.join(run, "summary.json")) as f:
            summary = json.load(f)
        self.assertAlmostEqual(summary.get("wall_ms") or 0, 79000, delta=1)


class TestCopyScreens(unittest.TestCase):
    """A run's pictures are hard links to the dataset's files when both sit on one disk, copies otherwise."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="th-copy-screens-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.src = os.path.join(self.tmp, "shot.png")
        png(self.src, 4, 3)
        self.run = os.path.join(self.tmp, "run")

    def test_same_disk_links_instead_of_copying(self):
        from traceharness.backend.importers.common import _copy_screens
        self.assertEqual(_copy_screens({"step0001.png": self.src}, self.run), 1)
        self.assertEqual(os.stat(os.path.join(self.run, "screens", "step0001.png")).st_ino, os.stat(self.src).st_ino)

    def test_copies_when_a_link_is_refused(self):
        from unittest import mock
        from traceharness.backend.importers.common import _copy_screens
        with mock.patch("os.link", side_effect=OSError("cross-device link")):
            self.assertEqual(_copy_screens({"step0001.png": self.src}, self.run), 1)
        out = os.path.join(self.run, "screens", "step0001.png")
        self.assertNotEqual(os.stat(out).st_ino, os.stat(self.src).st_ino)
        with open(out, "rb") as a, open(self.src, "rb") as b:
            self.assertEqual(a.read(), b.read())

    def test_a_second_import_replaces_the_picture(self):
        from traceharness.backend.importers.common import _copy_screens
        _copy_screens({"step0001.png": self.src}, self.run)
        other = os.path.join(self.tmp, "other.png")
        png(other, 9, 9)
        self.assertEqual(_copy_screens({"step0001.png": other}, self.run), 1)
        self.assertEqual(screens.image_size(os.path.join(self.run, "screens", "step0001.png")), (9, 9))
        self.assertEqual(screens.image_size(self.src), (4, 3))


class TestScreenRoute(unittest.TestCase):
    def setUp(self):
        self.src = tempfile.mkdtemp()
        self.runs = tempfile.mkdtemp()
        self.old = M.RUNS_ROOT
        rows = [line(1, "pyautogui.click(5, 5)", "step_1.png")]
        OSWorldTree(self.src, "pyautogui", rows, ["step_1.png"])
        _r, _out, ids = _import(self.src, self.runs)
        self.run_id = ids[0]
        M.RUNS_ROOT = self.runs
        self.client = TestClient(app)

    def tearDown(self):
        M.RUNS_ROOT = self.old
        shutil.rmtree(self.src, ignore_errors=True)
        shutil.rmtree(self.runs, ignore_errors=True)

    def url(self, f, run=None, ds="shots"):
        return f"/api/results/{ds}/runs/{run or self.run_id}/screens/{f}"

    def test_serves_the_picture(self):
        r = self.client.get(self.url("step0001.png"))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.headers["content-type"], "image/png")
        self.assertEqual(r.headers["x-content-type-options"], "nosniff")
        self.assertTrue(r.content.startswith(b"\x89PNG"))

    def test_refuses_what_is_not_a_step_picture(self):
        with open(os.path.join(self.runs, "shots", self.run_id, "screens", "note.txt"), "w") as f:
            f.write("x")
        for f in ("step0009.png", "note.txt", ".x.png", "a.svg", "step0001.png.html"):
            with self.subTest(f=f):
                self.assertEqual(self.client.get(self.url(f)).status_code, 404)

    def test_never_serves_a_file_outside_screens(self):
        # these never reach the route (the client folds "..", an encoded slash matches no route): whatever
        # answers, it is not the picture and not the run's files
        with open(os.path.join(self.runs, "shots", self.run_id, "summary.json"), "rb") as f:
            summary = f.read()
        for u in (self.url("..%2Fsummary.json"), self.url("%2e%2e%2Fsummary.json"), self.url("step0001.png", run=".."),
                  f"/api/results/shots/runs/{self.run_id}/screens/../summary.json"):
            with self.subTest(u=u):
                r = self.client.get(u)
                self.assertFalse(r.headers.get("content-type", "").startswith("image/"), r.headers)
                self.assertNotIn(summary[:40], r.content)

    def test_links_inside_the_folder_are_not_served(self):
        run = os.path.join(self.runs, "shots", self.run_id)
        shots = os.path.join(run, "screens")
        os.symlink(os.path.join(run, "ledger.jsonl"), os.path.join(shots, "led.png"))
        os.makedirs(os.path.join(self.runs, "shots", "other", "screens"))
        png(os.path.join(self.runs, "shots", "other", "screens", "x.png"), 4, 4)
        os.symlink(os.path.join(self.runs, "shots", "other", "screens", "x.png"), os.path.join(shots, "x.png"))
        with open(os.path.join(shots, "fake.png"), "w") as f:
            f.write("not a picture")
        for f in ("led.png", "x.png", "fake.png"):
            with self.subTest(f=f):
                self.assertEqual(self.client.get(self.url(f)).status_code, 404)

    def test_a_linked_screens_folder_is_not_served(self):
        run = os.path.join(self.runs, "shots", self.run_id)
        os.rename(os.path.join(run, "screens"), os.path.join(run, "real"))
        os.symlink(os.path.join(run, "real"), os.path.join(run, "screens"))
        self.assertEqual(self.client.get(self.url("step0001.png")).status_code, 404)

    def test_refuses_bad_runs_and_datasets(self):
        self.assertEqual(self.client.get(self.url("step0001.png", run="nope")).status_code, 404)
        self.assertIn(self.client.get(self.url("step0001.png", ds="missing")).status_code, (400, 404))


if __name__ == "__main__":
    unittest.main()
