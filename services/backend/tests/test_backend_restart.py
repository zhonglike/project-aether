"""L8 (RC-P1-01 supplement): backend restart must reconnect to the existing
Core Host authority or take over safely — never create a second authority.

Runs real backend + Core Host subprocesses against a temp data dir.
"""
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
BACKEND_DIR = os.path.join(REPO, "services", "backend")
PORT = 8971
BASE = f"http://127.0.0.1:{PORT}"
# signal.SIGKILL does not exist on win32; SIGTERM terminates there.
KILL_SIG = getattr(signal, "SIGKILL", signal.SIGTERM)


def venv_scripts_dir(backend_dir: str, platform: str | None = None) -> str:
    """venv scripts dir per platform: Scripts/ on win32, bin/ elsewhere."""
    platform = platform or sys.platform
    return os.path.join(backend_dir, ".venv", "Scripts" if platform == "win32" else "bin")


def venv_python(backend_dir: str, platform: str | None = None) -> str:
    platform = platform or sys.platform
    return os.path.join(venv_scripts_dir(backend_dir, platform), "python.exe" if platform == "win32" else "python")


def resolve_uvicorn_cmd(backend_dir: str, platform: str | None = None, exists=os.path.exists) -> list[str]:
    """uvicorn launcher per platform (WIN-FIX-7).

    win32: .venv/Scripts/uvicorn.exe; POSIX: .venv/bin/uvicorn.
    Falls back to `<venv python> -m uvicorn` when the console script
    is missing (e.g. partial venv), which works on both platforms.
    """
    platform = platform or sys.platform
    exe = os.path.join(venv_scripts_dir(backend_dir, platform), "uvicorn.exe" if platform == "win32" else "uvicorn")
    if exists(exe):
        return [exe]
    return [venv_python(backend_dir, platform), "-m", "uvicorn"]


def build_stop_cmd(pid: int, platform: str | None = None) -> list[str] | None:
    """win32 tree-stop command; None on POSIX (killpg instead)."""
    platform = platform or sys.platform
    if platform == "win32":
        return ["taskkill", "/PID", str(pid), "/T", "/F"]
    return None


def test_platform_path_resolution():
    # win32 layout
    assert venv_scripts_dir("B", "win32").endswith(os.path.join(".venv", "Scripts"))
    assert resolve_uvicorn_cmd("B", "win32", exists=lambda _p: True)[0].endswith("uvicorn.exe")
    fallback = resolve_uvicorn_cmd("B", "win32", exists=lambda _p: False)
    assert fallback[0].endswith("python.exe") and fallback[1:] == ["-m", "uvicorn"]
    # POSIX layout
    assert venv_scripts_dir("B", "linux").endswith(os.path.join(".venv", "bin"))
    assert resolve_uvicorn_cmd("B", "linux", exists=lambda _p: True)[0].endswith(os.path.join("bin", "uvicorn"))
    fallback = resolve_uvicorn_cmd("B", "linux", exists=lambda _p: False)
    assert fallback[0].endswith(os.path.join("bin", "python")) and fallback[1:] == ["-m", "uvicorn"]
    # stop command per platform
    assert build_stop_cmd(7, "win32") == ["taskkill", "/PID", "7", "/T", "/F"]
    assert build_stop_cmd(7, "linux") is None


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
    popen_kwargs = {}
    if sys.platform == "win32":
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    else:
        popen_kwargs["start_new_session"] = True
    proc = subprocess.Popen(
        resolve_uvicorn_cmd(BACKEND_DIR) + ["app.main:app", "--app-dir", BACKEND_DIR, "--host", "127.0.0.1", "--port", str(PORT)],
        env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **popen_kwargs,
    )
    for _ in range(100):
        try:
            _req("GET", "/api/health")
            return proc
        except Exception:
            time.sleep(0.2)
    raise RuntimeError("backend did not become healthy")


def _stop(proc):
    cmd = build_stop_cmd(proc.pid)
    if cmd is not None:
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    else:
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
        os.kill(disc2["pid"], KILL_SIG)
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
        os.kill(disc1["pid"], KILL_SIG)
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
