"""M28 backend tests: disaster-recovery endpoints (backup/verify/restore/drill/prune)."""
import os
import tempfile

os.environ.setdefault("AETHER_DATA_DIR", tempfile.mkdtemp(prefix="aether-m28-backend-"))
os.environ.setdefault("AETHER_ACTOR_TOKENS", '{"alice": "alice-test-token"}')

from fastapi.testclient import TestClient  # noqa: E402
import app.main as _main  # noqa: E402
from app.main import TOKEN, app  # noqa: E402

# Deterministic regardless of test-module import order (another test
# module may import app.main before this file sets the env var).
_main.ACTOR_TOKENS["alice"] = "alice-test-token"

client = TestClient(app)
H = {"X-Aether-Token": TOKEN}
ALICE = {"X-Aether-Token": "alice-test-token", "X-Aether-Actor": "alice"}


def _make_project_with_scene(name: str):
    p = client.post("/api/projects", json={"name": name}, headers=H).json()
    pid = p["id"]
    s = client.post(f"/api/projects/{pid}/scenes", json={"name": "Main"}, headers=H).json()
    sid = s["id"]
    assert client.post(f"/api/scenes/{sid}/open", headers=H).status_code == 200
    return pid, sid


def _commit(sid: str, command_id: str, entity_id: str, actor_headers=H):
    state = client.get(f"/api/scenes/{sid}/state", headers=H).json()
    r = client.post(f"/api/scenes/{sid}/commands", headers=actor_headers, json={"command": {
        "commandId": command_id, "actor": "owner", "baseRevision": state["revision"],
        "type": "entity.create", "params": {"entityId": entity_id, "name": entity_id},
    }})
    assert r.json()["status"] == "committed", r.text
    return r.json()


def test_backup_restore_flow_with_permission_tombstone():
    pid, sid = _make_project_with_scene("M28Demo")
    _commit(sid, "m28-1", "hero")
    # Grant alice scene.edit (durable WAL permission record).
    g = client.post(f"/api/scenes/{sid}/permissions/grant", headers=H,
                    json={"actor": "alice", "capability": "scene.edit"})
    assert g.status_code == 200, g.text

    b = client.post(f"/api/projects/{pid}/backups", json={"label": "with-hero"}, headers=H)
    assert b.status_code == 200, b.text
    manifest = b.json()["manifest"]
    backup_id = manifest["backupId"]
    assert manifest["scenes"][0]["stateHash"]
    assert manifest["versionRef"] is not None  # anchored to an M18 snapshot

    # Post-backup: new entity + revoke alice.
    _commit(sid, "m28-2", "sidekick")
    rv = client.post(f"/api/scenes/{sid}/permissions/revoke", headers=H,
                     json={"actor": "alice", "capability": "scene.edit"})
    assert rv.status_code == 200, rv.text

    listing = client.get(f"/api/projects/{pid}/backups", headers=H).json()
    assert [x["backupId"] for x in listing["backups"]] == [backup_id]
    assert listing["journal"] is None

    v = client.post(f"/api/projects/{pid}/backups/{backup_id}/verify", headers=H)
    assert v.status_code == 200, v.text
    assert v.json()["ok"] is True, v.text

    d = client.post(f"/api/projects/{pid}/backups/{backup_id}/drill", headers=H)
    assert d.status_code == 200, d.text
    assert d.json()["ok"] is True, d.text
    assert d.json()["result"]["scenes"][0]["stateHash"] == manifest["scenes"][0]["stateHash"]

    # Alice (no scene.admin) cannot restore: default-deny gate.
    denied = client.post(f"/api/projects/{pid}/backups/{backup_id}/restore", headers=ALICE)
    assert denied.status_code == 403, denied.text

    r = client.post(f"/api/projects/{pid}/backups/{backup_id}/restore", headers=H)
    assert r.status_code == 200, r.text
    result = r.json()["result"]
    assert result["ok"] is True, result
    assert result["recoveryPointBackupId"]
    outcome = result["scenes"][0]
    assert outcome["status"] == "restored"
    assert {"actor": "alice", "capability": "scene.edit"} in [
        {"actor": t["actor"], "capability": t["capability"]} for t in outcome["tombstonesApplied"]
    ]

    state = client.get(f"/api/scenes/{sid}/state", headers=H).json()
    assert "hero" in state["state"]["entities"]
    assert "sidekick" not in state["state"]["entities"]
    assert state["stateHash"] == manifest["scenes"][0]["stateHash"]

    # Revoked permission did not resurrect.
    status = client.get(f"/api/scenes/{sid}/status", headers=H).json()
    assert "scene.edit" not in status["permissions"]["grants"].get("alice", [])

    # Recovery point is listed and restorable (pre-restore state kept).
    listing = client.get(f"/api/projects/{pid}/backups", headers=H).json()
    ids = [x["backupId"] for x in listing["backups"]]
    assert result["recoveryPointBackupId"] in ids

    back = client.post(f"/api/projects/{pid}/backups/{result['recoveryPointBackupId']}/restore", headers=H)
    assert back.status_code == 200, back.text
    assert back.json()["ok"] is True, back.text
    state = client.get(f"/api/scenes/{sid}/state", headers=H).json()
    assert "sidekick" in state["state"]["entities"]

    # Audit chain intact across restores.
    audit = client.get(f"/api/projects/{pid}/versions/audit", headers=H).json()
    assert audit["verify"]["ok"] is True
    actions = [r["action"] for r in audit["records"]]
    assert "backup.create" in actions
    assert "backup.restore" in actions
    assert "backup.drill" in actions


def test_backup_prune_keeps_newest_and_requires_admin():
    pid, sid = _make_project_with_scene("M28Prune")
    _commit(sid, "m28-p1", "one")
    b1 = client.post(f"/api/projects/{pid}/backups", json={"label": "one"}, headers=H).json()["manifest"]["backupId"]
    _commit(sid, "m28-p2", "two")
    b2 = client.post(f"/api/projects/{pid}/backups", json={"label": "two"}, headers=H).json()["manifest"]["backupId"]

    denied = client.post(f"/api/projects/{pid}/backups/prune", json={"keepLast": 1}, headers=ALICE)
    assert denied.status_code == 403, denied.text

    bad = client.post(f"/api/projects/{pid}/backups/prune", json={"keepLast": 0}, headers=H)
    assert bad.status_code == 422, bad.text

    pruned = client.post(f"/api/projects/{pid}/backups/prune", json={"keepLast": 1}, headers=H)
    assert pruned.status_code == 200, pruned.text
    result = pruned.json()["result"]
    assert result["ok"] is True, result
    assert result["deletedBackups"] == [b1]
    assert result["keptBackups"] == [b2]

    v = client.post(f"/api/projects/{pid}/backups/{b2}/verify", headers=H)
    assert v.json()["ok"] is True


def test_backup_endpoints_require_auth_and_project():
    assert client.get("/api/projects/nope/backups", headers=H).status_code == 404
    assert client.get("/api/projects/nope/backups").status_code == 401
    pid, _sid = _make_project_with_scene("M28Auth")
    # Unknown backup: verify reports failure as a result (200 + ok:false),
    # it does not silently succeed.
    r = client.post(f"/api/projects/{pid}/backups/b999-nope/verify", headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is False
    assert r.json()["verify"]["errors"]
