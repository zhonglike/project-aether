"""SQLite storage: projects, scenes, audit log, permission projection.

The Core Host WAL is the authority for scene state and permissions; the
permission_projection table is a queryable projection rebuilt from host
snapshots (WAL wins on divergence, R22-1).

Schema versioning (M18): the DB schema is a versioned resource format
(aether.backend-db). Migrations are ordered, recorded in
schema_migrations with a content checksum, applied inside a transaction
(failure rolls back, DB untouched, retryable), and idempotent (applied
migrations are skipped). A database newer than this build understands
is refused, never guessed at. Pre-M18 databases (tables present, no
schema_migrations) are adopted as the v1 baseline without data loss.
"""
import hashlib
import json
import sqlite3
import time
from pathlib import Path

# Highest schema version this build can open. Keep in sync with
# @aether/versioning BACKEND_DB_SCHEMA_VERSION.
SUPPORTED_SCHEMA_VERSION = 3

SCHEMA_V1 = """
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

SCHEMA_MIGRATIONS_TABLE = """
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at REAL NOT NULL
);
"""

# (version, name, statements). Statements run in one transaction each.
MIGRATIONS: list[tuple[int, str, list[str]]] = [
    (1, "baseline-projects-scenes-audit-permissions", [SCHEMA_V1]),
    (2, "scenes-format-version", [
        "ALTER TABLE scenes ADD COLUMN format_version INTEGER NOT NULL DEFAULT 2",
        "CREATE INDEX IF NOT EXISTS idx_scenes_project ON scenes(project_id)",
    ]),
    (3, "scenes-created-by", [
        "ALTER TABLE scenes ADD COLUMN created_by TEXT NOT NULL DEFAULT 'owner'",
    ]),
]


class SchemaVersionError(RuntimeError):
    pass


def _migration_checksum(statements: list[str]) -> str:
    return hashlib.sha256("\n".join(statements).encode("utf-8")).hexdigest()


def _table_exists(conn: sqlite3.Connection, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone()
    return row is not None


def run_schema_migrations(conn: sqlite3.Connection) -> int:
    """Apply pending migrations; returns the resulting schema version.

    Idempotent: already-recorded migrations are skipped (checksum
    verified). Failure inside a migration rolls its transaction back and
    raises SchemaVersionError with the DB left at the previous version.
    """
    conn.execute(SCHEMA_MIGRATIONS_TABLE)
    conn.commit()
    applied = {
        int(r[0]): r[1]
        for r in conn.execute("SELECT version, checksum FROM schema_migrations").fetchall()
    }
    current = max(applied, default=0)
    if current > SUPPORTED_SCHEMA_VERSION:
        raise SchemaVersionError(
            f"database schema version {current} is newer than supported "
            f"{SUPPORTED_SCHEMA_VERSION}; refusing to open (written by a newer engine)"
        )
    # Adopt pre-M18 databases: v1 tables exist but nothing recorded.
    if current == 0 and _table_exists(conn, "projects"):
        v1 = MIGRATIONS[0]
        conn.execute(
            "INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
            (v1[0], v1[1] + " (adopted)", _migration_checksum(v1[2]), time.time()),
        )
        conn.commit()
        applied[v1[0]] = _migration_checksum(v1[2])
        current = 1
    for version, name, statements in MIGRATIONS:
        if version in applied:
            if applied[version] != _migration_checksum(statements):
                raise SchemaVersionError(
                    f"schema migration {version} checksum mismatch (recorded migration was altered)"
                )
            continue
        try:
            conn.execute("BEGIN")
            for stmt in statements:
                for part in stmt.split(";"):
                    if part.strip():
                        conn.execute(part)
            conn.execute(
                "INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
                (version, name, _migration_checksum(statements), time.time()),
            )
            conn.execute("COMMIT")
        except Exception as e:
            conn.execute("ROLLBACK")
            raise SchemaVersionError(f"schema migration {version} ({name}) failed and was rolled back: {e}") from e
        current = version
    return current


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.schema_version = run_schema_migrations(self.conn)

    def schema_info(self) -> dict:
        rows = self.conn.execute(
            "SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version"
        ).fetchall()
        return {
            "formatId": "aether.backend-db",
            "version": self.schema_version,
            "supportedVersion": SUPPORTED_SCHEMA_VERSION,
            "migrations": [dict(r) for r in rows],
        }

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

    def create_scene(self, scene_id: str, project_id: str, name: str, created_by: str = "owner") -> None:
        self.conn.execute(
            "INSERT INTO scenes(id, project_id, name, created_at, created_by) VALUES (?, ?, ?, ?, ?)",
            (scene_id, project_id, name, time.time(), created_by),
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
