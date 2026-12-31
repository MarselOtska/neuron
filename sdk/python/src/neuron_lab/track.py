"""Experiment tracking in one SQLite file."""
import json
import platform
import sqlite3
import subprocess
import sys
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

from .io import sha256


def environment():
    """Versions and hardware type. No user name, host name or path."""
    packages = {}
    for name in ("torch", "transformers", "trl", "peft", "torchao", "datasets"):
        try:
            packages[name] = version(name)
        except PackageNotFoundError:
            pass
    git = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True)
    return {"python": sys.version.split()[0], "platform": f"{platform.system()} {platform.release()} {platform.machine()}",
            "packages": packages, "git_commit": git.stdout.strip() if git.returncode == 0 else None}


class Tracker:
    def __init__(self, path=".neuron-lab/runs.db"):
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL,
              ended_at TEXT, params TEXT NOT NULL, inputs TEXT NOT NULL, environment TEXT NOT NULL, error TEXT) STRICT;
            CREATE TABLE IF NOT EXISTS metrics (run_id TEXT NOT NULL REFERENCES runs, name TEXT NOT NULL, step INTEGER NOT NULL,
              value REAL NOT NULL, PRIMARY KEY (run_id, name, step)) STRICT;
            CREATE TABLE IF NOT EXISTS artifacts (run_id TEXT NOT NULL REFERENCES runs, name TEXT NOT NULL, sha256 TEXT NOT NULL,
              PRIMARY KEY (run_id, name)) STRICT;""")

    @contextmanager
    def run(self, kind, params, inputs=()):
        """`inputs` are files or directories; their hashes are stored so that a run names its exact data."""
        id = uuid.uuid4().hex[:12]
        now = lambda: datetime.now(timezone.utc).isoformat(timespec="seconds")
        with self.db:
            self.db.execute("INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?)", (
                id, kind, "running", now(), None, json.dumps(params, sort_keys=True),
                json.dumps({Path(p).name: sha256(p) for p in inputs}), json.dumps(environment()), None))
        status, error = "failed", None
        try:
            yield Run(self, id)
            status = "completed"
        except BaseException as e:
            error = f"{type(e).__name__}: {e}"
            raise
        finally:
            with self.db:
                self.db.execute("UPDATE runs SET status=?, ended_at=?, error=? WHERE id=?", (status, now(), error, id))

    def list(self):
        return [dict(r) for r in self.db.execute("SELECT id, kind, status, started_at FROM runs ORDER BY started_at DESC, rowid DESC")]

    def get(self, id):
        rows = self.db.execute("SELECT * FROM runs WHERE substr(id, 1, ?) = ?", (len(id), id)).fetchall()
        if len(rows) != 1:
            raise ValueError(f"{len(rows)} runs match {id!r}.")
        run = dict(rows[0])
        for k in ("params", "inputs", "environment"):
            run[k] = json.loads(run[k])
        run["metrics"] = {}
        for m in self.db.execute("SELECT name, step, value FROM metrics WHERE run_id=? ORDER BY name, step", (run["id"],)):
            run["metrics"].setdefault(m["name"], []).append([m["step"], m["value"]])
        run["artifacts"] = {r["name"]: r["sha256"] for r in self.db.execute("SELECT * FROM artifacts WHERE run_id=?", (run["id"],))}
        return run


class Run:
    def __init__(self, tracker, id):
        self.tracker, self.id = tracker, id

    def log(self, metrics, step=0):
        """Keeps numbers and ignores the rest."""
        with self.tracker.db as db:
            db.executemany("INSERT OR REPLACE INTO metrics VALUES (?,?,?,?)",
                           [(self.id, k, step, float(v)) for k, v in metrics.items() if isinstance(v, (int, float))])

    def artifact(self, path):
        with self.tracker.db as db:
            db.execute("INSERT OR REPLACE INTO artifacts VALUES (?,?,?)", (self.id, Path(path).name, sha256(path)))
