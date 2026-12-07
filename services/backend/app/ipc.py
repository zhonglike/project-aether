"""IPC client for Core Host: length-prefixed JSON over Unix socket or TCP.

Transport (WIN-FIX-3): Linux/macOS default is a Unix domain socket;
Windows uses TCP on 127.0.0.1 (endpoint ``tcp://127.0.0.1:<port>`` in
the discovery file, plus a random per-host ``ipcToken``). The wire
protocol and message semantics are identical on both transports —
transport is only how bytes move; authorization, fencing, idempotency
and transactions all stay in the Host's M0 pipeline.

Handshake binds an actor to the authenticated session; the Core Host
rejects wrong/missing tokens and payload actors that do not match.
Calls are time-bounded; submit timeouts converge by re-querying with
the same commandId (idempotent dedupe).
"""
import json
import socket
import struct
import threading

_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}


class IpcError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def parse_endpoint(endpoint: str) -> tuple[str, str, int | None]:
    """Parse a discovery endpoint into (kind, host_or_path, port).

    ``tcp://127.0.0.1:51234`` -> ("tcp", "127.0.0.1", 51234);
    anything else is a Unix socket path -> ("unix", path, None).
    TCP endpoints must be loopback: the Core Host is a local authority
    and its token must never be sent to a non-local address.
    """
    if endpoint.startswith("tcp://"):
        rest = endpoint[len("tcp://"):]
        host, sep, port_s = rest.rpartition(":")
        if not sep or not host or not port_s.isdigit():
            raise IpcError("IPC_TRANSPORT", f"malformed tcp endpoint: {endpoint!r}")
        port = int(port_s)
        if not (1 <= port <= 65535):
            raise IpcError("IPC_TRANSPORT", f"tcp endpoint port out of range: {endpoint!r}")
        if host not in _LOOPBACK_HOSTS:
            raise IpcError("IPC_TRANSPORT", f"refusing non-loopback tcp endpoint: {endpoint!r}")
        return ("tcp", host, port)
    return ("unix", endpoint, None)


class IpcClient:
    def __init__(self, socket_path: str | None = None, token: str = "", scene_id: str = "",
                 bound_actor: str = "owner",
                 host_instance_id: str | None = None, fencing_epoch: int | None = None,
                 endpoint: str | None = None):
        # `endpoint` is the transport-neutral name; `socket_path` is the
        # legacy spelling kept for existing callers/tests.
        self.endpoint = endpoint or socket_path or ""
        self.socket_path = self.endpoint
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
        kind, host_or_path, port = parse_endpoint(self.endpoint)
        if kind == "tcp":
            family = socket.AF_INET6 if ":" in host_or_path and host_or_path.count(":") > 1 else socket.AF_INET
            self._sock = socket.socket(family, socket.SOCK_STREAM)
            self._sock.settimeout(timeout)
            self._sock.connect((host_or_path, port))
        else:
            if not hasattr(socket, "AF_UNIX"):
                raise IpcError("IPC_TRANSPORT", "AF_UNIX unavailable on this platform; host must use tcp transport")
            self._sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self._sock.settimeout(timeout)
            self._sock.connect(host_or_path)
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
        """Submit with timeout convergence: on timeout, re-query via dedupe.

        G14 finding: call() converts socket timeouts to
        IpcError("IPC_TIMEOUT"), so catching socket.timeout here never
        fired and a committed-but-slow submit surfaced as a transport
        failure. Converge on the IpcError instead: reconnect and
        resubmit the same commandId; the host's durable idempotency
        returns the terminal result exactly once.
        """
        try:
            return self.call("submit", {"command": command}, timeout=timeout)
        except IpcError as e:
            if e.code != "IPC_TIMEOUT":
                raise
            with self._lock:
                self.close()
            return self.call("submit", {"command": command}, timeout=timeout)

    def close(self) -> None:
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
            self._sock = None
        self._buf = b""
