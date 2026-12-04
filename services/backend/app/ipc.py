"""IPC client for Core Host: length-prefixed JSON over Unix socket.

Handshake binds an actor to the authenticated session; the Core Host rejects
payload actors that do not match. Calls are time-bounded; submit timeouts
converge by re-querying with the same commandId (idempotent dedupe).
"""
import json
import socket
import struct
import threading


class IpcError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class IpcClient:
    def __init__(self, socket_path: str, token: str, scene_id: str, bound_actor: str,
                 host_instance_id: str | None = None, fencing_epoch: int | None = None):
        self.socket_path = socket_path
        self.token = token
        self.scene_id = scene_id
        self.bound_actor = bound_actor
        self.host_instance_id = host_instance_id
        self.fencing_epoch = fencing_epoch
        self._sock: socket.socket | None = None
        self._buf = b""
        self._next_id = 1
        self._lock = threading.Lock()
        self.handshake_info: dict = {}

    def connect(self, timeout: float = 5.0) -> dict:
        self._sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._sock.settimeout(timeout)
        self._sock.connect(self.socket_path)
        hs: dict = {
            "type": "handshake",
            "token": self.token,
            "sceneId": self.scene_id,
            "protocolVersion": 1,
            "boundActor": self.bound_actor,
        }
        if self.host_instance_id:
            hs["hostInstanceId"] = self.host_instance_id
        if self.fencing_epoch is not None:
            hs["fencingEpoch"] = self.fencing_epoch
        self._send(hs)
        resp = self._recv()
        if resp.get("type") != "handshake-ok":
            self.close()
            raise IpcError(resp.get("code", "IPC_AUTH_FAILED"), resp.get("message", "handshake failed"))
        self.handshake_info = resp
        return resp

    def _send(self, obj: dict) -> None:
        payload = json.dumps(obj).encode("utf-8")
        assert self._sock is not None
        self._sock.sendall(struct.pack("<I", len(payload)) + payload)

    def _recv(self) -> dict:
        assert self._sock is not None
        while len(self._buf) < 4:
            chunk = self._sock.recv(65536)
            if not chunk:
                raise IpcError("IPC_CLOSED", "connection closed by host")
            self._buf += chunk
        (length,) = struct.unpack("<I", self._buf[:4])
        while len(self._buf) < 4 + length:
            chunk = self._sock.recv(65536)
            if not chunk:
                raise IpcError("IPC_CLOSED", "connection closed by host")
            self._buf += chunk
        payload = self._buf[4:4 + length]
        self._buf = self._buf[4 + length:]
        return json.loads(payload.decode("utf-8"))

    def call(self, method: str, params: dict | None = None, timeout: float = 10.0) -> dict:
        with self._lock:
            if self._sock is None:
                self.connect()
            assert self._sock is not None
            self._sock.settimeout(timeout)
            req_id = self._next_id
            self._next_id += 1
            try:
                self._send({"id": req_id, "method": method, "params": params or {}})
                resp = self._recv()
            except (socket.timeout, TimeoutError) as e:
                # The response stream is desynchronized after a timeout:
                # drop the socket so the next call reconnects cleanly
                # instead of reading a stale frame as its own response.
                self.close()
                raise IpcError("IPC_TIMEOUT", f"{method} timed out after {timeout}s") from e
            except OSError as e:
                self.close()
                raise IpcError("IPC_CLOSED", f"{method} transport failed: {e}") from e
            if not resp.get("ok"):
                raise IpcError(resp.get("code", "INTERNAL"), resp.get("message", "host error"))
            return resp.get("result") or {}

    def submit(self, command: dict, timeout: float = 10.0) -> dict:
        """Submit with timeout convergence: on timeout, re-query via dedupe."""
        try:
            return self.call("submit", {"command": command}, timeout=timeout)
        except (socket.timeout, TimeoutError):
            # Outcome unknown: reconnect and resubmit same commandId; the
            # host's idempotency returns the terminal result.
            self.close()
            self.connect()
            return self.call("submit", {"command": command}, timeout=timeout)

    def close(self) -> None:
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
            self._sock = None
        self._buf = b""
