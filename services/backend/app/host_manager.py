"""Core Host lifecycle: spawn or reconnect, never a second authority.

Reconnection path: read discovery file -> connect + handshake with the
recorded hostInstanceId/fencingEpoch. Spawn path: start the host process and
wait (bounded) for its discovery file + endpoint. If the spawn loses the
authority lock race (exit 3), fall back to reconnecting to the winner.

Windows fixes (2026-12-05):
- WIN-FIX-3 transport: win32 (or AETHER_IPC_TRANSPORT=tcp) spawns the
  Host with --transport tcp; discovery records tcp://127.0.0.1:<port>
  plus a random per-host ipcToken used for the handshake.
- WIN-FIX-4 spawn/close: the Host is launched as `node <tsx cli>`
  directly (no npx wrapper to leak). close_scene first asks the Host
  to shut down over IPC (checkpoint/WAL flush, lock release, exit 0),
  then falls back to process-tree termination (POSIX process group /
  win32 taskkill /T /F), then confirms exit. A close that cannot
  confirm exit raises HostCloseError — never a fake success.
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

from .ipc import IpcClient, IpcError

REPO_ROOT = Path(__file__).resolve().parents[3]


class HostCloseError(RuntimeError):
    """close_scene could not confirm the Host process exited."""


def is_windows(platform: str | None = None) -> bool:
    return (platform or sys.platform) == "win32"


def resolve_transport(platform: str | None = None, env: dict | None = None) -> str:
    env = os.environ if env is None else env
    forced = env.get("AETHER_IPC_TRANSPORT")
    if forced in ("tcp", "unix"):
        return forced
    return "tcp" if is_windows(platform) else "unix"


def resolve_host_command(repo_root: Path = REPO_ROOT, which=shutil.which, exists=Path.exists) -> list[str]:
    """`node <tsx cli>` — no npx wrapper (WIN-FIX-4).

    The npx wrapper is what leaked on Windows: terminate() killed the
    wrapper while the real Host kept the authority. Resolving tsx from
    node_modules and exec'ing node directly makes the spawned PID the
    Host itself. Falls back to `node --import tsx` when the CLI entry
    is not found.
    """
    node = which("node") or "node"
    candidates = [
        repo_root / "node_modules" / "tsx" / "dist" / "cli.mjs",
        repo_root / "services" / "core-host" / "node_modules" / "tsx" / "dist" / "cli.mjs",
    ]
    for cli in candidates:
        if exists(cli):
            return [node, str(cli)]
    return [node, "--import", "tsx"]


def build_tree_kill_cmd(pid: int, platform: str | None = None) -> list[str] | None:
    """win32 process-tree kill command; None on POSIX (killpg instead)."""
    if is_windows(platform):
        return ["taskkill", "/PID", str(pid), "/T", "/F"]
    return None


def terminate_pid_tree(pid: int, platform: str | None = None, run=subprocess.run,
                       killpg=os.killpg if hasattr(os, "killpg") else None,
                       getpgid=os.getpgid if hasattr(os, "getpgid") else None) -> None:
    """Terminate a process tree: taskkill /T /F on win32, killpg on POSIX."""
    cmd = build_tree_kill_cmd(pid, platform)
    if cmd is not None:
        run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        return
    if killpg is None or getpgid is None:
        raise HostCloseError("no process-group kill available on this platform")
    try:
        killpg(getpgid(pid), signal.SIGTERM)
    except (ProcessLookupError, PermissionError, OSError):
        return
    time.sleep(0.3)
    try:
        killpg(getpgid(pid), signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError):
        pass


def pid_alive(pid: int, platform: str | None = None, run=subprocess.run) -> bool:
    if is_windows(platform):
        try:
            out = run(["tasklist", "/FI", f"PID eq {pid}", "/NH"],
                      capture_output=True, text=True, timeout=10)
            return str(pid) in (out.stdout or "")
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


class HostManager:
    def __init__(self, data_dir: Path, token: str, transport: str | None = None):
        self.data_dir = data_dir
        self.token = token
        self.transport = transport or resolve_transport()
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
            try:
                os.chmod(p, 0o600)
            except OSError:
                pass  # win32 ACLs: best effort
        return p

    def _discovery(self, project_id: str, scene_id: str) -> dict | None:
        p = self.scene_dir(project_id, scene_id) / "core-host.json"
        try:
            return json.loads(p.read_text())
        except (OSError, json.JSONDecodeError):
            return None

    def _find_discovery(self, scene_id: str) -> tuple[dict, str] | None:
        """Locate a scene's discovery file without knowing its project."""
        projects = self.data_dir / "projects"
        try:
            for proj in sorted(projects.iterdir()):
                disc = self._discovery(proj.name, scene_id)
                if disc:
                    return disc, proj.name
        except OSError:
            pass
        return None

    def _try_connect(self, project_id: str, scene_id: str, actor: str) -> IpcClient | None:
        disc = self._discovery(project_id, scene_id)
        if not disc:
            return None
        client = IpcClient(
            endpoint=disc.get("endpoint") or disc.get("socketPath") or self._socket_path(scene_id),
            # TCP hosts publish a random per-host token in discovery;
            # unix hosts use the token-file secret.
            token=disc.get("ipcToken") or self.token,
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
        # Spawn (WIN-FIX-4: node + tsx directly, no npx wrapper).
        scene_dir = self.scene_dir(project_id, scene_id)
        scene_dir.mkdir(parents=True, exist_ok=True)
        cmd = resolve_host_command() + [
            str(REPO_ROOT / "services" / "core-host" / "src" / "main.ts"),
            "--scene-dir", str(scene_dir),
            "--token-file", str(self._token_file()),
            "--transport", self.transport,
            "--scene-id", scene_id,
            "--scene-name", scene_name,
        ]
        if self.transport == "unix":
            socket_path = self._socket_path(scene_id)
            Path(socket_path).parent.mkdir(parents=True, exist_ok=True)
            cmd += ["--socket", socket_path]
        # Own session/process group: the Core Host is the scene authority
        # and must survive backend death so a restarted backend
        # reconnects to the same host (L8) instead of spawning a
        # competing authority. The group is also what tree-kill targets.
        popen_kwargs: dict = {}
        if is_windows():
            popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        else:
            popen_kwargs["start_new_session"] = True
        proc = subprocess.Popen(cmd, cwd=str(REPO_ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, **popen_kwargs)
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
        terminate_pid_tree(proc.pid)
        raise RuntimeError("core host did not become ready within 20s")

    def client_for(self, project_id: str, scene_id: str, scene_name: str, actor: str) -> IpcClient:
        return self.open_scene(project_id, scene_id, scene_name, actor)

    def _wait_pid_exit(self, pid: int, proc: subprocess.Popen | None, timeout: float) -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            if proc is not None:
                if proc.poll() is not None:
                    return True
            elif not pid_alive(pid):
                return True
            time.sleep(0.05)
        return (proc.poll() is not None) if proc is not None else (not pid_alive(pid))

    def close_scene(self, scene_id: str) -> bool:
        """Shut a scene's Host down and confirm it exited (WIN-FIX-4).

        Order: IPC `shutdown` (Host checkpoints/flushes WAL, releases
        the authority lock, exits 0) -> wait for exit -> process-tree
        termination -> wait again -> orphan check (discovery pid must
        be dead). Returns True when a Host was running and is now
        confirmed exited, False when no Host was running. Raises
        HostCloseError when exit cannot be confirmed — callers must
        surface that, never report a fake success.
        """
        proc = self._procs.get(scene_id)
        found = self._find_discovery(scene_id)
        disc = found[0] if found else None
        pid = (proc.pid if proc is not None else None) or (disc.get("pid") if disc else None)

        # 1) IPC shutdown first (existing client, else reconnect).
        client = None
        for key in [k for k in self._clients if k[0] == scene_id]:
            client = self._clients[key]
            break
        if client is None and found:
            client = self._try_connect(found[1], scene_id, "owner")
        if client is not None:
            try:
                client.call("shutdown", timeout=3.0)
            except (IpcError, OSError):
                # Host may have exited before the reply flushed; the
                # exit confirmation below decides success, not this.
                pass

        # 2) Confirm exit; escalate to process-tree termination.
        exited = True
        if pid is not None:
            exited = self._wait_pid_exit(pid, proc, timeout=5.0)
            if not exited:
                terminate_pid_tree(pid)
                exited = self._wait_pid_exit(pid, proc, timeout=5.0)

        # 3) Cleanup bookkeeping + orphan check.
        for key in [k for k in self._clients if k[0] == scene_id]:
            self._clients[key].close()
            del self._clients[key]
        self._procs.pop(scene_id, None)
        if pid is None:
            return False
        if not exited or pid_alive(pid):
            raise HostCloseError(
                f"core host for scene {scene_id} (pid {pid}) did not exit after IPC shutdown + tree kill")
        return True

    def shutdown(self) -> None:
        scene_ids = {k[0] for k in self._clients} | set(self._procs.keys())
        errors: list[str] = []
        for scene_id in sorted(scene_ids):
            try:
                self.close_scene(scene_id)
            except HostCloseError as e:
                errors.append(str(e))
        if errors:
            raise HostCloseError("; ".join(errors))
