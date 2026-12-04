"""SQLite storage: projects, scenes, audit log, permission projection.

The Core Host WAL is the authority for scene state and permissions; the
permission_projection table is a queryable projection rebuilt from host
snapshots (WAL wins on divergence, R22-1).
"""
import json
import sqlite3
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS scenes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts REAL NOT NULL,
  actor TEXT NOT NULL,
  scene_id TEXT,
  event TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS permission_projection (
  scene_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  capability TEXT NOT NULL,
  granted INTEGER NOT NULL,
  epoch INTEGER NOT NULL,
  PRIMARY KEY (scene_id, actor, capability)
);
"""


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA)
        self.conn.commit()

    # projects / scenes -------------------------------------------------
    def create_project(self, project_id: str, name: str) -> None:
        self.conn.execute("INSERT INTO projects(id, name, created_at) VALUES (?, ?, ?)", (project_id, name, time.time()))
        self.conn.commit()

    def list_projects(self) -> list[dict]:
        rows = self.conn.execute("SELECT * FROM projects ORDER BY created_at").fetchall()
        return [dict(r) for r in rows]

    def get_project(self, project_id: str) -> dict | None:
        row = self.conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        return dict(row) if row else None

    def create_scene(self, scene_id: str, project_id: str, name: str) -> None:
        self.conn.execute(
            "INSERT INTO scenes(id, project_id, name, created_at) VALUES (?, ?, ?, ?)",
            (scene_id, project_id, name, time.time()),
        )
        self.conn.commit()

    def list_scenes(self, project_id: str) -> list[dict]:
        rows = self.conn.execute("SELECT * FROM scenes WHERE project_id = ? ORDER BY created_at", (project_id,)).fetchall()
        return [dict(r) for r in rows]

    def get_scene(self, scene_id: str) -> dict | None:
        row = self.conn.execute("SELECT * FROM scenes WHERE id = ?", (scene_id,)).fetchone()
        return dict(row) if row else None

    # audit --------------------------------------------------------------
    def audit(self, actor: str, scene_id: str | None, event: str, detail: dict) -> None:
        self.conn.execute(
            "INSERT INTO audit_log(ts, actor, scene_id, event, detail) VALUES (?, ?, ?, ?, ?)",
            (time.time(), actor, scene_id, event, json.dumps(detail)),
        )
        self.conn.commit()

    def list_audit(self, scene_id: str | None = None, limit: int = 100) -> list[dict]:
        if scene_id:
            rows = self.conn.execute(
                "SELECT * FROM audit_log WHERE scene_id = ? ORDER BY id DESC LIMIT ?", (scene_id, limit)
            ).fetchall()
        else:
            rows = self.conn.execute("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["detail"] = json.loads(d["detail"])
            out.append(d)
        return out

    # permission projection ----------------------------------------------
    def rebuild_projection(self, scene_id: str, snapshot: dict) -> None:
        epoch = int(snapshot.get("epoch", 0))
        grants: dict = snapshot.get("grants", {})
        self.conn.execute("DELETE FROM permission_projection WHERE scene_id = ?", (scene_id,))
        for actor, caps in grants.items():
            for cap in caps:
                self.conn.execute(
                    "INSERT INTO permission_projection(scene_id, actor, capability, granted, epoch) VALUES (?, ?, ?, 1, ?)",
                    (scene_id, actor, cap, epoch),
                )
        self.conn.commit()

    def set_projection(self, scene_id: str, actor: str, capability: str, granted: bool, epoch: int) -> None:
        self.conn.execute(
            "INSERT INTO permission_projection(scene_id, actor, capability, granted, epoch) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(scene_id, actor, capability) DO UPDATE SET granted = excluded.granted, epoch = excluded.epoch",
            (scene_id, actor, capability, 1 if granted else 0, epoch),
        )
        self.conn.commit()

    def list_projection(self, scene_id: str) -> list[dict]:
        rows = self.conn.execute(
            "SELECT actor, capability, granted, epoch FROM permission_projection WHERE scene_id = ? ORDER BY actor, capability",
            (scene_id,),
        ).fetchall()
        return [dict(r) for r in rows]
