import base64
import os
import tempfile

os.environ["AETHER_DATA_DIR"] = tempfile.mkdtemp(prefix="aether-backend-test-")

from fastapi.testclient import TestClient  # noqa: E402
from app.main import app, TOKEN  # noqa: E402

client = TestClient(app)
H = {"X-Aether-Token": TOKEN}


def test_health_and_auth():
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/projects").status_code == 401
    assert client.get("/api/projects", headers=H).status_code == 200


def test_full_scene_flow():
    p = client.post("/api/projects", json={"name": "Demo"}, headers=H).json()
    pid = p["id"]
    s = client.post(f"/api/projects/{pid}/scenes", json={"name": "Main"}, headers=H).json()
    sid = s["id"]
    opened = client.post(f"/api/scenes/{sid}/open", headers=H)
    assert opened.status_code == 200, opened.text
    assert opened.json()["revision"] == 0

    r = client.post(f"/api/scenes/{sid}/commands", headers=H, json={"command": {
        "commandId": "api-1", "actor": "owner", "baseRevision": 0,
        "type": "entity.create", "params": {"entityId": "e1", "name": "Hero"},
    }})
    assert r.json()["status"] == "committed", r.text

    state = client.get(f"/api/scenes/{sid}/state", headers=H).json()
    assert state["state"]["entities"]["e1"]["name"] == "Hero"

    # asset upload + place
    up = client.post(f"/api/scenes/{sid}/assets", headers=H, json={
        "name": "cube.glb", "base64": base64.b64encode(b"glb-bytes").decode(),
    }).json()
    assert up["assetId"]
    r2 = client.post(f"/api/scenes/{sid}/commands", headers=H, json={"command": {
        "commandId": "api-2", "actor": "owner", "baseRevision": 1,
        "type": "asset.place", "params": {"entityId": "e1", "assetId": up["assetId"], "contentHash": up["contentHash"]},
    }})
    assert r2.json()["status"] == "committed", r2.text

    # undo removes the placement
    u = client.post(f"/api/scenes/{sid}/undo", headers=H, json={})
    assert u.json()["status"] == "committed", u.text

    # permissions: grant alice, verify projection
    g = client.post(f"/api/scenes/{sid}/permissions/grant", headers=H, json={"actor": "alice", "capability": "scene.edit"})
    assert g.status_code == 200
    perms = client.get(f"/api/scenes/{sid}/permissions", headers=H).json()["permissions"]
    assert any(p["actor"] == "alice" and p["granted"] == 1 for p in perms)

    # audit contains events
    audit = client.get(f"/api/audit?scene_id={sid}", headers=H).json()["events"]
    assert any(e["event"] == "command.submit" for e in audit)

    # close + reopen recovers state (create -> save -> close -> reopen)
    client.post(f"/api/scenes/{sid}/checkpoint", headers=H)
    client.post(f"/api/scenes/{sid}/close", headers=H)
    reopened = client.post(f"/api/scenes/{sid}/open", headers=H).json()
    assert reopened["revision"] == 3  # create + place + undo
    state2 = client.get(f"/api/scenes/{sid}/state", headers=H).json()
    assert state2["state"]["entities"]["e1"]["name"] == "Hero"
    client.post(f"/api/scenes/{sid}/close", headers=H)
