"""M18 backend tests: schema migrations + version endpoints."""
import os
import sqlite3
import tempfile
from pathlib import Path

os.environ.setdefault("AETHER_DATA_DIR", tempfile.mkdtemp(prefix="aether-m18-backend-"))

from fastapi.testclient import TestClient  # noqa: E402
from app.db import Database, SchemaVersionError, run_schema_migrations  # noqa: E402
from app.main import TOKEN, app  # noqa: E402

client = TestClient(app)
H = {"X-Aether-Token": TOKEN}


def _fresh_db(tmp_path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(tmp_path / "t.db"))
    conn.row_factory = sqlite3.Row
    return conn


def test_fresh_db_migrates_to_latest(tmp_path):
    conn = _fresh_db(tmp_path)
    version = run_schema_migrations(conn)
    assert version == 3
    cols = [r[1] for r in conn.execute("PRAGMA table_info(scenes)").fetchall()]
    assert "format_version" in cols
    rows = conn.execute("SELECT version, name FROM schema_migrations ORDER BY version").fetchall()
    assert [r[0] for r in rows] == [1, 2, 3]
    assert "created_by" in cols


def test_migrations_idempotent(tmp_path):
    conn = _fresh_db(tmp_path)
    assert run_schema_migrations(conn) == 3
    assert run_schema_migrations(conn) == 3
    count = conn.execute("SELECT COUNT(*) FROM schema_migrations").fetchone()[0]
    assert count == 3


def test_legacy_db_adopted_without_data_loss(tmp_path):
    conn = _fresh_db(tmp_path)
    conn.executescript(
        """
        CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at REAL NOT NULL);
        CREATE TABLE scenes (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, created_at REAL NOT NULL);
        CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL, actor TEXT NOT NULL, scene_id TEXT, event TEXT NOT NULL, detail TEXT NOT NULL);
        CREATE TABLE permission_projection (scene_id TEXT NOT NULL, actor TEXT NOT NULL, capability TEXT NOT NULL, granted INTEGER NOT NULL, epoch INTEGER NOT NULL, PRIMARY KEY (scene_id, actor, capability));
        INSERT INTO projects VALUES ('p1', 'Legacy', 1.0);
        INSERT INTO scenes VALUES ('s1', 'p1', 'Main', 1.0);
        """
    )
    conn.commit()
    assert run_schema_migrations(conn) == 3
    assert conn.execute("SELECT name FROM projects WHERE id='p1'").fetchone()[0] == "Legacy"
    row = conn.execute("SELECT format_version FROM scenes WHERE id='s1'").fetchone()
    assert row[0] == 2
    creator = conn.execute("SELECT created_by FROM scenes WHERE id='s1'").fetchone()
    assert creator[0] == "owner"
    adopted = conn.execute("SELECT name FROM schema_migrations WHERE version=1").fetchone()[0]
    assert "adopted" in adopted


def test_newer_db_refused(tmp_path):
    conn = _fresh_db(tmp_path)
    run_schema_migrations(conn)
    conn.execute(
        "INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (99, 'future', 'x', 0)"
    )
    conn.commit()
    try:
        run_schema_migrations(conn)
        raise AssertionError("expected SchemaVersionError")
    except SchemaVersionError as e:
        assert "newer than supported" in str(e)


def test_tampered_migration_checksum_detected(tmp_path):
    conn = _fresh_db(tmp_path)
    run_schema_migrations(conn)
    conn.execute("UPDATE schema_migrations SET checksum='tampered' WHERE version=1")
    conn.commit()
    try:
        run_schema_migrations(conn)
        raise AssertionError("expected SchemaVersionError")
    except SchemaVersionError as e:
        assert "checksum mismatch" in str(e)


def test_database_class_reports_schema(tmp_path):
    db = Database(tmp_path / "aether.db")
    info = db.schema_info()
    assert info["version"] == 3
    assert info["supportedVersion"] == 3
    assert len(info["migrations"]) == 3


def test_version_info_endpoint():
    r = client.get("/api/version-info", headers=H)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["engine"] == "2.2.0"
    assert body["sdk"] == "1.0.0"
    rule = body["versionRule"]
    assert rule["scheme"] == "X.Y.Z"
    assert rule["featureDigit"] == 2
    assert rule["patchDigit"] == 3
    assert rule["nextFeature"] == "2.3.0"
    assert rule["nextPatch"] == "2.2.1"
    assert rule["compatibility"] == {
        "sameFeatureLine": "COMPATIBLE",
        "olderFeatureLine": "MIGRATION_REQUIRED",
        "newerFeatureLine": "INCOMPATIBLE",
    }
    assert body["dbSchema"]["version"] == 3
    format_ids = {f["formatId"] for f in body["formats"]}
    assert "aether.scene" in format_ids
    assert client.get("/api/version-info").status_code == 401


def test_version_snapshot_and_rollback_flow():
    p = client.post("/api/projects", json={"name": "M18Demo"}, headers=H).json()
    pid = p["id"]
    s = client.post(f"/api/projects/{pid}/scenes", json={"name": "Main"}, headers=H).json()
    sid = s["id"]
    assert client.post(f"/api/scenes/{sid}/open", headers=H).status_code == 200

    r = client.post(f"/api/scenes/{sid}/commands", headers=H, json={"command": {
        "commandId": "m18-1", "actor": "owner", "baseRevision": 0,
        "type": "entity.create", "params": {"entityId": "e1", "name": "Hero"},
    }})
    assert r.json()["status"] == "committed", r.text

    snap = client.post(f"/api/projects/{pid}/versions/snapshot", json={"label": "with-hero"}, headers=H)
    assert snap.status_code == 200, snap.text
    v1 = snap.json()["manifest"]["version"]

    state = client.get(f"/api/scenes/{sid}/state", headers=H).json()
    rev = state["revision"]
    r = client.post(f"/api/scenes/{sid}/commands", headers=H, json={"command": {
        "commandId": "m18-2", "actor": "owner", "baseRevision": rev,
        "type": "entity.create", "params": {"entityId": "e2", "name": "Sidekick"},
    }})
    assert r.json()["status"] == "committed", r.text

    versions = client.get(f"/api/projects/{pid}/versions", headers=H).json()
    assert len(versions["versions"]) == 1
    assert versions["projectOpen"]["verdict"] == "COMPATIBLE"
    assert versions["projectOpen"]["engineLine"]["foundLine"] == "2.2.x"

    rb = client.post(f"/api/projects/{pid}/versions/rollback", json={"targetVersion": v1}, headers=H)
    assert rb.status_code == 200, rb.text
    result = rb.json()["result"]
    assert result["ok"] is True, result
    assert result["preservedVersion"] > v1

    state = client.get(f"/api/scenes/{sid}/state", headers=H).json()
    assert "e1" in state["state"]["entities"]
    assert "e2" not in state["state"]["entities"]

    # Newer data preserved: roll forward to the preserved version.
    rb2 = client.post(f"/api/projects/{pid}/versions/rollback", json={"targetVersion": result["preservedVersion"]}, headers=H)
    assert rb2.json()["result"]["ok"] is True
    state = client.get(f"/api/scenes/{sid}/state", headers=H).json()
    assert "e2" in state["state"]["entities"]

    audit = client.get(f"/api/projects/{pid}/versions/audit", headers=H).json()
    assert audit["verify"]["ok"] is True
    actions = [r["action"] for r in audit["records"]]
    assert "snapshot.create" in actions
    assert "snapshot.rollback" in actions

    diff = client.get(f"/api/projects/{pid}/versions/diff?fromVersion={v1}&toVersion={result['preservedVersion']}", headers=H)
    assert diff.status_code == 200, diff.text
    assert diff.json()["diff"]["scenesChanged"][0]["entitiesAdded"] == ["e2"]
