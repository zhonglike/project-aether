// M34 transports. The server is transport-agnostic: anything that can
// deliver string messages both ways can carry the protocol.
//
// - InProcessTransport: deterministic fault-injection shim (delay,
//   jitter, loss, duplication, reorder) for tests. SIMULATED network —
//   evidence from it is labeled simulated, never real-network proof.
// - TcpTransport (tcp-transport.ts): length-prefixed JSON over TCP for
//   native/headless clients and multi-process E2E.
// - WsTransport (ws-transport.ts): RFC6455 WebSocket for browser
//   clients (exported games join by address).
/** Server-side end of a transport connection (string messages both ways). */
export interface ServerConnection {
  id: string;
  send(data: string): void;
  close(): void;
  onMessage(cb: (data: string) => void): void;
  onClose(cb: () => void): void;
}

export interface TransportListener {
  onConnection(cb: (conn: ServerConnection) => void): void;
  close(): Promise<void>;
  /** Bound port (TCP/WS), when applicable. */
  port?: number;
}

export interface ClientSocket {
  send(data: string): void;
  close(): void;
  onMessage(cb: (data: string) => void): void;
  onClose(cb: () => void): void;
}

export interface FaultProfile {
  delayMs?: number;
  jitterMs?: number;
  /** 0..1 probability a message is dropped. */
  lossRate?: number;
  /** 0..1 probability a message is delivered twice. */
  dupRate?: number;
  /** Max extra delay applied randomly to reorder messages (ms). */
  reorderMs?: number;
  seed?: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let connSeq = 0;

/**
 * Create a connected client/server socket pair with fault injection.
 * The server end is a ServerConnection; the client end is a ClientSocket.
 */
export function createInProcessPair(faults: FaultProfile = {}): { server: ServerConnection; client: ClientSocket } {
  const rand = mulberry32(faults.seed ?? 1234);
  const serverMsgCbs: ((d: string) => void)[] = [];
  const serverCloseCbs: (() => void)[] = [];
  const clientMsgCbs: ((d: string) => void)[] = [];
  const clientCloseCbs: (() => void)[] = [];
  let closed = false;

  const deliver = (cbs: ((d: string) => void)[], data: string): void => {
    if (closed) return;
    if (faults.lossRate && rand() < faults.lossRate) return;
    const delay = (faults.delayMs ?? 0)
      + (faults.jitterMs ? rand() * faults.jitterMs : 0)
      + (faults.reorderMs ? rand() * faults.reorderMs : 0);
    const copies = faults.dupRate && rand() < faults.dupRate ? 2 : 1;
    for (let i = 0; i < copies; i++) {
      if (delay > 0) setTimeout(() => { if (!closed) for (const cb of cbs) cb(data); }, delay);
      else queueMicrotask(() => { if (!closed) for (const cb of cbs) cb(data); });
    }
  };
  const closeBoth = (): void => {
    if (closed) return;
    closed = true;
    for (const cb of serverCloseCbs) cb();
    for (const cb of clientCloseCbs) cb();
  };

  const server: ServerConnection = {
    id: `inproc-${++connSeq}`,
    send: (d) => deliver(clientMsgCbs, d),
    close: closeBoth,
    onMessage: (cb) => { serverMsgCbs.push(cb); },
    onClose: (cb) => { serverCloseCbs.push(cb); },
  };
  const client: ClientSocket = {
    send: (d) => deliver(serverMsgCbs, d),
    close: closeBoth,
    onMessage: (cb) => { clientMsgCbs.push(cb); },
    onClose: (cb) => { clientCloseCbs.push(cb); },
  };
  return { server, client };
}
