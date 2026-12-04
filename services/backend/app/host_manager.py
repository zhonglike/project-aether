"""Core Host lifecycle: spawn or reconnect, never a second authority.

Reconnection path: read discovery file -> connect + handshake with the
recorded hostInstanceId/fencingEpoch. Spawn path: start the host process and
wait (bounded) for its discovery file + socket. If the spawn loses the
authority lock race (exit 3), fall back to reconnecting to the winner.
"""
import json
import os
import subprocess
import time
from pathlib import Path

from .ipc import IpcClient, IpcError

REPO_ROOT = Path(__file__).resolve().parents[3]


class HostManager:
    def __init__(self, data_dir: Path, token: str):
        self.data_dir = data_dir
        self.token = token
        self._procs: dict[str, subprocess.Popen] = {}
        self._clients: dict[tuple[str, str], IpcClient] = {}  # (scene_id, actor) -> client

    def scene_dir(self, project_id: str, scene_id: str) -> Path:
        return self.data_dir / "projects" / project_id / "scenes" / scene_id

    def _socket_path(self, scene_id: str) -> str:
        return str(self.data_dir / "run" / f"{scene_id}.sock")

    def _token_file(self) -> Path:
        p = self.data_dir / "run" / "host-token"
        p.parent.mkdir(parents=True, exist_ok=True)
        if not p.exists():
            p.write_text(self.token)
            os.chmod(p, 0o600)
        return p

    def _discovery(self, project_id: str, scene_id: str) -> dict | None:
        p = self.scene_dir(project_id, scene_id) / "core-host.json"
        try:
            return json.loads(p.read_text())
        except (OSError, json.JSONDecodeError):
            return None

    def _try_connect(self, project_id: str, scene_id: str, actor: str) -> IpcClient | None:
        disc = self._discovery(project_id, scene_id)
        if not disc:
            return None
        client = IpcClient(
            socket_path=disc.get("socketPath") or self._socket_path(scene_id),
            token=self.token,
            scene_id=scene_id,
            bound_actor=actor,
            host_instance_id=disc.get("hostInstanceId"),
            fencing_epoch=disc.get("fencingEpoch"),
        )
        try:
            client.connect(timeout=3.0)
            return client
        except (OSError, IpcError):
            client.close()
            return None

    def open_scene(self, project_id: str, scene_id: str, scene_name: str, actor: str = "owner") -> IpcClient:
        key = (scene_id, actor)
        existing = self._clients.get(key)
        if existing is not None:
            try:
                existing.call("status", timeout=3.0)
                return existing
            except Exception:
                existing.close()
                del self._clients[key]
        client = self._try_connect(project_id, scene_id, actor)
        if client is not None:
            self._clients[key] = client
            return client
        # Spawn.
        scene_dir = self.scene_dir(project_id, scene_id)
        scene_dir.mkdir(parents=True, exist_ok=True)
        socket_path = self._socket_path(scene_id)
        Path(socket_path).parent.mkdir(parents=True, exist_ok=True)
        cmd = [
            "npx", "tsx", str(REPO_ROOT / "services" / "core-host" / "src" / "main.ts"),
            "--scene-dir", str(scene_dir),
            "--socket", socket_path,
            "--token-file", str(self._token_file()),
            "--scene-id", scene_id,
            "--scene-name", scene_name,
        ]
        # Own session: the Core Host is the scene authority and must survive
        # backend death so a restarted backend reconnects to the same host
        # (L8) instead of spawning a competing authority.
        proc = subprocess.Popen(cmd, cwd=str(REPO_ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
        self._procs[scene_id] = proc
        deadline = time.time() + 20.0
        while time.time() < deadline:
            if proc.poll() is not None:
                if proc.returncode == 3:
                    # Lost the lock race: reconnect to the winner.
                    client = self._try_connect(project_id, scene_id, actor)
                    if client is not None:
                        self._clients[key] = client
                        return client
                out = proc.stdout.read() if proc.stdout else ""
                raise RuntimeError(f"core host exited ({proc.returncode}): {out[-2000:]}")
            client = self._try_connect(project_id, scene_id, actor)
            if client is not None:
                self._clients[key] = client
                return client
            time.sleep(0.1)
        proc.kill()
        raise RuntimeError("core host did not become ready within 20s")

    def client_for(self, project_id: str, scene_id: str, scene_name: str, actor: str) -> IpcClient:
        return self.open_scene(project_id, scene_id, scene_name, actor)

    def close_scene(self, scene_id: str) -> bool:
        for key in [k for k in self._clients if k[0] == scene_id]:
            self._clients[key].close()
            del self._clients[key]
        proc = self._procs.pop(scene_id, None)
        if proc is None:
            return False
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
        return True

    def shutdown(self) -> None:
        for scene_id in list(self._procs.keys()):
            self.close_scene(scene_id)
