"""L8 (RC-P1-01 supplement): backend restart must reconnect to the existing
Core Host authority or take over safely — never create a second authority.

Runs real backend + Core Host subprocesses against a temp data dir.
"""
import json
import os
import signal
import subprocess
import tempfile
import time
import urllib.request

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
BACKEND_DIR = os.path.join(REPO, "services", "backend")
UVICORN = os.path.join(BACKEND_DIR, ".venv", "bin", "uvicorn")
PORT = 8971
BASE = f"http://127.0.0.1:{PORT}"


def _req(method, path, token=None, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    if token:
        r.add_header("X-Aether-Token", token)
    if data:
        r.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(r, timeout=20) as resp:
        return json.loads(resp.read().decode())


def _start_backend(data_dir):
    env = {**os.environ, "AETHER_DEV": "1", "AETHER_DATA_DIR": data_dir}
    proc = subprocess.Popen(
        [UVICORN, "app.main:app", "--app-dir", BACKEND_DIR, "--host", "127.0.0.1", "--port", str(PORT)],
        env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
    )
    for _ in range(100):
        try:
            _req("GET", "/api/health")
            return proc
        except Exception:
            time.sleep(0.2)
    raise RuntimeError("backend did not become healthy")


def _stop(proc):
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except Exception:
        pass
    proc.wait(timeout=10)


def _discovery(data_dir, scene_id):
    # scene dirs live under <data>/scenes/<scene_id>/ (see app.main layout);
    # fall back to a search if the layout differs.
    for root, _dirs, files in os.walk(data_dir):
        if "core-host.json" in files and scene_id in root:
            with open(os.path.join(root, "core-host.json")) as f:
                return json.load(f), root
    return None, None


def test_backend_restart_reconnects_same_authority():
    data_dir = tempfile.mkdtemp(prefix="aether-l8-")
    backend = _start_backend(data_dir)
    try:
        token = _req("GET", "/api/dev/session")["token"]
        pid = _req("POST", "/api/projects", token, {"name": "L8"})["id"]
        sid = _req("POST", f"/api/projects/{pid}/scenes", token, {"name": "Main"})["id"]
        _req("POST", f"/api/scenes/{sid}/open", token)
        r = _req("POST", f"/api/scenes/{sid}/commands", token, {"command": {
            "commandId": "l8-1", "actor": "owner", "baseRevision": 0,
            "type": "entity.create", "params": {"entityId": "e1", "name": "Hero"}}})
        assert r["status"] == "committed", r
        disc1, scene_dir = _discovery(data_dir, sid)
        assert disc1 is not None, "discovery file missing"
        host1, epoch1 = disc1["hostInstanceId"], disc1["fencingEpoch"]

        # Restart ONLY the backend process; the Core Host keeps running.
        backend.kill()
        backend.wait(timeout=10)
        backend = _start_backend(data_dir)
        token = _req("GET", "/api/dev/session")["token"]
        opened = _req("POST", f"/api/scenes/{sid}/open", token)
        assert opened["revision"] == 1, opened
        disc2, _ = _discovery(data_dir, sid)
        assert disc2["hostInstanceId"] == host1, "backend restart created a second authority"
        assert disc2["fencingEpoch"] == epoch1

        # Kill the host too: next open must take over safely (epoch+1, state kept).
        os.kill(disc2["pid"], signal.SIGKILL)
        time.sleep(0.6)
        _stop(backend)
        backend = _start_backend(data_dir)
        token = _req("GET", "/api/dev/session")["token"]
        opened2 = _req("POST", f"/api/scenes/{sid}/open", token)
        assert opened2["revision"] == 1, opened2
        disc3, _ = _discovery(data_dir, sid)
        assert disc3["hostInstanceId"] != host1
        assert disc3["fencingEpoch"] == epoch1 + 1
        state = _req("GET", f"/api/scenes/{sid}/state", token)
        assert state["state"]["entities"]["e1"]["name"] == "Hero"
    finally:
        _stop(backend)


def test_simultaneous_backend_and_host_restart_single_authority():
    """Backend + host die together; restart yields exactly one authority."""
    data_dir = tempfile.mkdtemp(prefix="aether-l8b-")
    backend = _start_backend(data_dir)
    try:
        token = _req("GET", "/api/dev/session")["token"]
        pid = _req("POST", "/api/projects", token, {"name": "L8B"})["id"]
        sid = _req("POST", f"/api/projects/{pid}/scenes", token, {"name": "Main"})["id"]
        _req("POST", f"/api/scenes/{sid}/open", token)
        r = _req("POST", f"/api/scenes/{sid}/commands", token, {"command": {
            "commandId": "l8b-1", "actor": "owner", "baseRevision": 0,
            "type": "entity.create", "params": {"entityId": "e1", "name": "Hero"}}})
        assert r["status"] == "committed", r
        disc1, _ = _discovery(data_dir, sid)
        # Kill BOTH backend and host at once.
        os.kill(disc1["pid"], signal.SIGKILL)
        backend.kill()
        backend.wait(timeout=10)
        time.sleep(0.5)
        backend = _start_backend(data_dir)
        token = _req("GET", "/api/dev/session")["token"]
        opened = _req("POST", f"/api/scenes/{sid}/open", token)
        assert opened["revision"] == 1, opened
        disc2, _ = _discovery(data_dir, sid)
        assert disc2["fencingEpoch"] == disc1["fencingEpoch"] + 1
        # A second open must reconnect to the same single authority.
        _req("POST", f"/api/scenes/{sid}/open", token)
        disc3, _ = _discovery(data_dir, sid)
        assert disc3["hostInstanceId"] == disc2["hostInstanceId"]
        assert disc3["fencingEpoch"] == disc2["fencingEpoch"]
        state = _req("GET", f"/api/scenes/{sid}/state", token)
        assert state["state"]["entities"]["e1"]["name"] == "Hero"
    finally:
        _stop(backend)
