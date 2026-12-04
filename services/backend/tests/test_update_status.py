"""GET /api/update-status: serves the last startup update-check result.

Uses the shared test data dir from test_api import order independence: this
module sets its own AETHER_DATA_DIR before importing the app, matching the
pattern in test_api.py. When both modules run in one process the app module
is already imported with test_api's dir; we therefore write through the
app's own DATA_DIR reference instead of assuming ours.
"""
import json
import os
import tempfile

os.environ.setdefault("AETHER_DATA_DIR", tempfile.mkdtemp(prefix="aether-backend-test-"))

from fastapi.testclient import TestClient  # noqa: E402
import app.main as main  # noqa: E402

client = TestClient(main.app)


def _status_file():
    return main.DATA_DIR / "update-status.json"


def test_update_status_missing_file_is_empty_safe():
    _status_file().unlink(missing_ok=True)
    r = client.get("/api/update-status")
    assert r.status_code == 200
    assert r.json() == {"available": False, "status": None}


def test_update_status_serves_written_result():
    payload = {
        "checkedAt": "2026-12-05T00:00:00.000Z",
        "current": "0.1.0",
        "latest": "0.2.0",
        "updateAvailable": True,
        "url": "https://github.com/zhonglike/project-aether/releases/tag/v0.2.0",
        "source": "release",
        "currentCommit": None,
        "latestCommit": None,
        "note": None,
    }
    _status_file().write_text(json.dumps(payload))
    r = client.get("/api/update-status")
    assert r.status_code == 200
    body = r.json()
    assert body["available"] is True
    assert body["status"]["latest"] == "0.2.0"


def test_update_status_corrupt_file_is_empty_safe():
    _status_file().write_text("{not json")
    r = client.get("/api/update-status")
    assert r.status_code == 200
    assert r.json() == {"available": False, "status": None}
