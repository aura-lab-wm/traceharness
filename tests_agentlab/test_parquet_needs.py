"""Every place that meets a parquet file without pyarrow says what to install and what still works without it:
inspect, a load of a copy, and the public SWE-agent sample (whose shards are parquet). pyarrow is made absent with
a patch, so these hold whether or not it is installed here. No network."""
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

LAB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, LAB)

from fastapi.testclient import TestClient                          # noqa: E402
from tests_agentlab.hf_fake import msg_row                         # noqa: E402
from tests_agentlab.test_hf_workspace_api import DS, Case          # noqa: E402
from traceharness.backend import app as APP                        # noqa: E402
from traceharness.catalog import hf_fetch as F                     # noqa: E402
from traceharness.catalog import hf_load as L                      # noqa: E402
from traceharness.catalog import hf_rows as R                      # noqa: E402

NO_PYARROW = mock.patch.object(R, "pyarrow_available", lambda: False)


def jsonl(rows):
    return "".join(json.dumps(r) + "\n" for r in rows).encode()


class Inspect(Case):
    def setUp(self):
        super().setUp()
        NO_PYARROW.start()
        self.addCleanup(NO_PYARROW.stop)

    def needs(self):
        return " ".join(self.client.get(f"/api/hf/inspect?dataset={DS}").json()["needs"])


class ParquetOnly(Inspect):
    files = {"data/train.parquet": b"PAR1", "README.md": b"#"}

    def test_parquet_only_says_what_still_works(self):
        need = self.needs()
        self.assertIn("pip install pyarrow", need)
        self.assertIn("Download still saves", need)
        self.assertIn("A random sample", need)


class ParquetAndRows(Inspect):
    files = {"data/train.parquet": b"PAR1", "data/more.jsonl": jsonl([msg_row(1, as_string=False)]), "README.md": b"#"}

    def test_parquet_beside_other_files_says_those_still_load(self):
        need = self.needs()
        self.assertIn("pip install pyarrow", need)
        self.assertIn("the other files still load", need)


class Load(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="th-pq-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        NO_PYARROW.start()
        self.addCleanup(NO_PYARROW.stop)

    def copy(self, files):
        base = os.path.join(self.tmp, "downloads", "acme__traj")
        for rel, data in files.items():
            p = os.path.join(base, "files", rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(data)
        with open(os.path.join(base, "provenance.json"), "w") as f:
            json.dump({"source": "huggingface", "dataset": "acme/traj", "revision": "e" * 40, "license": "mit",
                       "redistributable": True, "complete": True, "files": []}, f)

    def test_a_parquet_only_copy_is_kept_and_the_refusal_says_to_install_and_load_again(self):
        self.copy({"data/train.parquet": b"PAR1...."})
        with self.assertRaises(F.HFError) as e:
            L.load("acme/traj", root=os.path.join(self.tmp, "downloads"), runs_root=os.path.join(self.tmp, "runs"))
        self.assertIn("pip install pyarrow", str(e.exception))
        self.assertIn("The copy stays on this computer", str(e.exception))


class SweAgentSample(unittest.TestCase):
    def setUp(self):
        NO_PYARROW.start()
        self.addCleanup(NO_PYARROW.stop)
        # a lab of its own: a download that started anyway would write here, not into the checkout
        self.tmp = tempfile.mkdtemp(prefix="th-pq-real-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        os.makedirs(os.path.join(self.tmp, "real_swe_agent_500"))
        p = mock.patch.object(APP.M, "RUNS_ROOT", self.tmp)
        p.start()
        self.addCleanup(p.stop)
        self.client = TestClient(APP.app)

    def test_status_says_what_to_install_and_what_works_without_it(self):
        st = self.client.get("/api/real/status").json()
        need = " ".join(st.get("needs") or [])
        self.assertIn("pip install pyarrow", need)
        self.assertIn("real_swe_agent_500", need)
        self.assertIn("A random sample", need)

    def test_a_download_is_refused_before_it_starts(self):
        r = self.client.post("/api/real/import", json={"n": 10})
        self.assertEqual(r.status_code, 400, r.text)
        self.assertIn("pip install pyarrow", r.json()["detail"])
        self.assertEqual(self.client.get("/api/real/status").json()["status"], "idle")


class Extra(unittest.TestCase):
    def test_pyarrow_is_the_hf_extra_and_the_words_name_it(self):
        try:
            import tomllib
        except ImportError:                     # Python 3.10
            self.skipTest("tomllib needs Python 3.11")
        with open(os.path.join(LAB, "pyproject.toml"), "rb") as f:
            extras = tomllib.load(f)["project"]["optional-dependencies"]
        self.assertTrue(any(x.startswith("pyarrow") for x in extras["hf"]), extras.get("hf"))
        self.assertIn("pip install pyarrow", R.PARQUET_NEEDS)
        self.assertIn("pip install -e '.[hf]'", R.PARQUET_NEEDS)


if __name__ == "__main__":
    unittest.main()
