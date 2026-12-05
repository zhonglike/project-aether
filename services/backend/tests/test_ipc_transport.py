"""WIN-FIX-3/4 + review #22: IPC transport abstraction, TCP auth,
graceful close, and multi-scene process hygiene.

Integration tests spawn real Core Hosts with TCP forced on Linux
(AETHER_IPC_TRANSPORT equivalent) and assert:
- full IPC round-trip + M0 submit semantics unchanged over TCP
- wrong/missing token rejected; concurrent second client accepted
- stale token from a previous Host start rejected after restart
  (token is random per Host start; replaying it must fail)
- close_scene: IPC shutdown -> Host PID confirmed exited -> reopen
  advances the fencing epoch (no leaked second writer)
- multi-scene open/close cycles leave no processes behind
- close failure raises HostCloseError (explicit, never fake success)
"""
import os
import sys
import time

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.host_manager import (  # noqa: E402
    HostCloseError,
    HostManager,
    build_tree_kill_cmd,
    pid_alive,
    resolve_host_command,
    resolve_transport,
    terminate_pid_tree,
)
from app.ipc import IpcClient, IpcError, parse_endpoint  # noqa: E402


# ---- unit: endpoint parsing ---------------------------------------------

def test_parse_endpoint_unix_and_tcp():
    assert parse_endpoint("/tmp/aether/scene.sock") == ("unix", "/tmp/aether/scene.sock", None)
    assert parse_endpoint("tcp://127.0.0.1:51234") == ("tcp", "127.0.0.1", 51234)
    assert parse_endpoint("tcp://localhost:9") == ("tcp", "localhost", 9)


def test_parse_endpoint_rejects_non_loopback_and_malformed():
    for bad in ["tcp://192.168.1.5:51234", "tcp://example.com:80", "tcp://127.0.0.1:0",
                "tcp://127.0.0.1:99999", "tcp://127.0.0.1", "tcp://127.0.0.1:abc"]:
        with pytest.raises(IpcError):
            parse_endpoint(bad)


# ---- unit: spawn/transport/termination helpers ---------------------------

def test_resolve_transport_platform_and_env():
    assert resolve_transport("win32", {}) == "tcp"
    assert resolve_transport("linux", {}) == "unix"
    assert resolve_transport("linux", {"AETHER_IPC_TRANSPORT": "tcp"}) == "tcp"
    assert resolve_transport("win32", {"AETHER_IPC_TRANSPORT": "unix"}) == "unix"


def test_resolve_host_command_never_uses_npx():
    cmd = resolve_host_command(which=lambda _n: "/usr/bin/node", exists=lambda _p: True)
    assert cmd[0] == "/usr/bin/node"
    assert "npx" not in cmd
    assert cmd[1].endswith("cli.mjs")
    fallback = resolve_host_command(which=lambda _n: "/usr/bin/node", exists=lambda _p: False)
    assert fallback == ["/usr/bin/node", "--import", "tsx"]


def test_tree_kill_win32_uses_taskkill_tree():
    assert build_tree_kill_cmd(1234, "win32") == ["taskkill", "/PID", "1234", "/T", "/F"]
    assert build_tree_kill_cmd(1234, "linux") is None
    calls = []
    terminate_pid_tree(1234, platform="win32", run=lambda cmd, **kw: calls.append(cmd))
    assert calls == [["taskkill", "/PID", "1234", "/T", "/F"]]


def test_close_failure_is_explicit_error(monkeypatch, tmp_path):
    mgr = HostManager(tmp_path, "tok", transport="tcp")
    monkeypatch.setattr(mgr, "_find_discovery", lambda sid: ({"pid": 424242}, "p1"))
    monkeypatch.setattr(mgr, "_try_connect", lambda *a: None)
    monkeypatch.setattr(mgr, "_wait_pid_exit", lambda *a, **kw: False)
    monkeypatch.setattr("app.host_manager.terminate_pid_tree", lambda pid: None)
    monkeypatch.setattr("app.host_manager.pid_alive", lambda pid: True)
    with pytest.raises(HostCloseError):
        mgr.close_scene("s1")


# ---- integration: TCP forced on Linux ------------------------------------

@pytest.fixture()
def tcp_manager(tmp_path):
    mgr = HostManager(tmp_path, "backend-token-for-tests", transport="tcp")
    yield mgr
    try:
        mgr.shutdown()
    except HostCloseError:
        pass


def _discovery(mgr, project_id, scene_id):
    disc = mgr._discovery(project_id, scene_id)
    assert disc, "discovery file missing"
    return disc


def test_tcp_round_trip_auth_and_stale_token(tcp_manager):
    mgr = tcp_manager
    client = mgr.open_scene("p1", "s1", "Main")
    disc1 = _discovery(mgr, "p1", "s1")
    assert disc1["transport"] == "tcp"
    assert disc1["endpoint"].startswith("tcp://127.0.0.1:")
    token1 = disc1["ipcToken"]
    assert token1 and token1 != "backend-token-for-tests"
    pid1, epoch1 = disc1["pid"], disc1["fencingEpoch"]

    # M0 semantics over TCP: submit commits through the same pipeline.
    status = client.call("status")
    assert status["fencingEpoch"] == epoch1
    r = client.call("submit", {"command": {
        "commandId": "tcp-1", "actor": "owner", "baseRevision": 0,
        "type": "entity.create", "params": {"entityId": "e1", "name": "Hero"}}})
    assert r["status"] == "committed", r
    # Idempotency: resubmitting the same commandId dedupes.
    r2 = client.call("submit", {"command": {
        "commandId": "tcp-1", "actor": "owner", "baseRevision": 0,
        "type": "entity.create", "params": {"entityId": "e1", "name": "Hero"}}})
    assert r2["status"] == "committed", r2

    # Forged clients: wrong token and missing token are rejected.
    for bad_token in ["wrong-token", ""]:
        forged = IpcClient(endpoint=disc1["endpoint"], token=bad_token, scene_id="s1", bound_actor="owner")
        with pytest.raises(IpcError):
            forged.connect(timeout=3.0)
        forged.close()

    # Concurrent connection: a second authenticated client coexists.
    second = IpcClient(endpoint=disc1["endpoint"], token=token1, scene_id="s1", bound_actor="owner",
                       host_instance_id=disc1["hostInstanceId"], fencing_epoch=epoch1)
    second.connect(timeout=3.0)
    assert second.call("status")["revision"] == 1
    second.close()

    # Graceful close: Host PID must be confirmed exited.
    assert mgr.close_scene("s1") is True
    assert not pid_alive(pid1), "host leaked after close_scene"

    # Reopen: new Host, epoch advanced, state preserved, token rotated.
    client2 = mgr.open_scene("p1", "s1", "Main")
    disc2 = _discovery(mgr, "p1", "s1")
    assert disc2["fencingEpoch"] == epoch1 + 1
    assert disc2["hostInstanceId"] != disc1["hostInstanceId"]
    assert disc2["ipcToken"] != token1
    assert client2.call("status")["revision"] == 1

    # Replay/stale token: the previous Host's token must now fail.
    stale = IpcClient(endpoint=disc2["endpoint"], token=token1, scene_id="s1", bound_actor="owner")
    with pytest.raises(IpcError):
        stale.connect(timeout=3.0)
    stale.close()

    assert mgr.close_scene("s1") is True
    assert not pid_alive(disc2["pid"])


def test_multi_scene_cycles_no_process_accumulation(tcp_manager):
    mgr = tcp_manager
    scenes = [("p1", "sa"), ("p1", "sb"), ("p2", "sc")]
    for cycle in range(2):
        pids = []
        for project_id, scene_id in scenes:
            mgr.open_scene(project_id, scene_id, "Main")
            pids.append(_discovery(mgr, project_id, scene_id)["pid"])
        assert len(set(pids)) == 3, f"cycle {cycle}: expected 3 distinct hosts"
        for pid in pids:
            assert pid_alive(pid)
        for _project_id, scene_id in scenes:
            assert mgr.close_scene(scene_id) is True
        deadline = time.time() + 5
        while time.time() < deadline and any(pid_alive(p) for p in pids):
            time.sleep(0.05)
        assert not any(pid_alive(p) for p in pids), f"cycle {cycle}: orphan hosts remain"
        assert mgr._procs == {}, f"cycle {cycle}: proc bookkeeping not empty"
    # Closing an already-closed scene reports False (nothing running).
    assert mgr.close_scene("sa") is False
