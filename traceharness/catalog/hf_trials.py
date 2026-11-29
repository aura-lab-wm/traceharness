"""The trials already loaded into this workspace, by content, so a copy of one trial in a second dataset is seen.

One SQLite file next to the results directories (data/runs/.hf_trials.sqlite): content key -> (results dir,
run id, dataset, where in the dataset). The key is hf_adapters.content_key: kinds, texts, tool names and
arguments in order, never ids or timestamps.
"""
from __future__ import annotations

import os
import sqlite3

FILE = ".hf_trials.sqlite"


class Trials:
    def __init__(self, runs_root: str):
        os.makedirs(runs_root, exist_ok=True)
        self.db = sqlite3.connect(os.path.join(runs_root, FILE), timeout=30)
        self.db.execute("CREATE TABLE IF NOT EXISTS trials (key TEXT PRIMARY KEY, results_dir TEXT NOT NULL, "
                        "run_id TEXT NOT NULL, dataset TEXT, ref TEXT)")

    def owner(self, key: str):
        """(results_dir, run_id, dataset, ref) of the run that already holds this trial, or None."""
        return self.db.execute("SELECT results_dir, run_id, dataset, ref FROM trials WHERE key = ?", (key,)).fetchone()

    def add(self, key: str, results_dir: str, run_id: str, dataset: str, ref: str) -> None:
        self.db.execute("INSERT OR IGNORE INTO trials VALUES (?, ?, ?, ?, ?)", (key, results_dir, run_id, dataset, ref))

    def forget(self, results_dir: str) -> None:
        self.db.execute("DELETE FROM trials WHERE results_dir = ?", (results_dir,))

    def commit(self) -> None:
        self.db.commit()

    def close(self) -> None:
        self.db.commit()
        self.db.close()
